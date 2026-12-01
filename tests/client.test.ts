import { describe, it, expect, vi } from 'vitest';
import { fakeFetch, makeClient, ok } from './helpers';
import { ApiError, errorsFor, extractFieldErrors } from '../src/shared/api/errors';
import { listOf, dataOf } from '../src/shared/api/client';

describe('ApiClient', () => {
  it('sends Accept, Accept-Language, Authorization and JSON body', async () => {
    const { fetch, calls } = fakeFetch([{ method: 'POST', match: '/api/x', respond: () => ok({ id: 1 }) }]);
    const env = await makeClient(fetch).post('/api/x', { a: 1 });
    expect(dataOf(env)).toEqual({ id: 1 });
    expect(calls[0].url).toBe('https://app.dev-v2.shopsze.com/api/x');
    expect(calls[0].headers).toMatchObject({
      Accept: 'application/json',
      'Accept-Language': 'en',
      Authorization: 'Bearer TKN',
      'Content-Type': 'application/json',
    });
    expect(calls[0].body).toEqual({ a: 1 });
  });

  it('does not send Authorization when auth is false and drops empty query params', async () => {
    const { fetch, calls } = fakeFetch([{ method: 'GET', match: '/api/y', respond: () => ok([]) }]);
    await makeClient(fetch).get('/api/y', { auth: false, query: { search: '', page: 2, status: null } });
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(calls[0].url).toBe('https://app.dev-v2.shopsze.com/api/y?page=2');
  });

  it('does not set Content-Type for FormData uploads', async () => {
    const { fetch, calls } = fakeFetch([{ method: 'POST', match: '/api/files/upload', respond: () => ok({ path: 'p', url: 'u' }) }]);
    const fd = new FormData();
    fd.append('file', new Blob(['x']), 'a.png');
    await makeClient(fetch).upload('/api/files/upload', fd);
    expect(calls[0].headers['Content-Type']).toBeUndefined();
    expect(calls[0].body).toBeInstanceOf(FormData);
  });

  it('401 calls onUnauthorized and throws unauthorized', async () => {
    const onUnauth = vi.fn(async () => {});
    const { fetch } = fakeFetch([{ method: 'GET', match: '/api/z', respond: () => ({ status: 401, json: { message: 'Unauthenticated.' } }) }]);
    const err = await makeClient(fetch, 'T', onUnauth).get('/api/z').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.kind).toBe('unauthorized');
    expect(onUnauth).toHaveBeenCalledOnce();
  });

  it('missing token is unauthorized without calling the network', async () => {
    const { fetch, calls } = fakeFetch([]);
    const err = await makeClient(fetch, null).get('/api/z').catch((e) => e);
    expect(err.kind).toBe('unauthorized');
    expect(calls).toHaveLength(0);
  });

  it('403 → forbidden, 500 → server, network failure → network', async () => {
    const { fetch } = fakeFetch([
      { method: 'GET', match: '/api/f', respond: () => ({ status: 403, json: { message: 'nope' } }) },
      { method: 'GET', match: '/api/s', respond: () => ({ status: 503, json: {} }) },
    ]);
    const c = makeClient(fetch);
    expect((await c.get('/api/f').catch((e) => e)).kind).toBe('forbidden');
    expect((await c.get('/api/s').catch((e) => e)).kind).toBe('server');
    const broken = makeClient(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect((await broken.get('/api/s').catch((e) => e)).kind).toBe('network');
  });

  it('422 collects errors from errors, payload.errors and payload.data.errors', async () => {
    const { fetch } = fakeFetch([
      {
        method: 'POST',
        match: '/api/v',
        respond: () => ({
          status: 422,
          json: {
            message: 'The given data was invalid.',
            errors: { 'name.en': ['English name required'] },
            payload: { errors: { price: 'Price must be > 0' }, data: { errors: { category_ids: ['Pick one'] } } },
          },
        }),
      },
    ]);
    const err = await makeClient(fetch).post('/api/v', {}).catch((e) => e);
    expect(err.kind).toBe('validation');
    expect(err.fieldErrors).toEqual({
      'name.en': ['English name required'],
      price: ['Price must be > 0'],
      category_ids: ['Pick one'],
    });
    expect(errorsFor(err.fieldErrors, 'name')).toEqual(['English name required']);
  });

  it('rejects non-HTTPS base URLs', () => {
    const c = makeClient(fakeFetch([]).fetch);
    expect(() => c.buildUrl('http://evil.example/api')).toThrow();
  });
});

describe('listOf', () => {
  it('reads payload.data.items with meta', () => {
    const r = listOf({ payload: { data: { items: [{ id: 1 }], meta: { total: 30, count: 1, perPage: 15, page: 2, lastPage: 2 } } } });
    expect(r.items).toEqual([{ id: 1 }]);
    expect(r.meta).toEqual({ total: 30, count: 1, perPage: 15, page: 2, lastPage: 2 });
  });
  it('accepts snake_case meta and plain arrays', () => {
    const r = listOf({ payload: { data: [{ id: 1 }, { id: 2 }], meta: { total: 40, per_page: 20, current_page: 1, total_pages: 2 } } });
    expect(r.items).toHaveLength(2);
    expect(r.meta.lastPage).toBe(2);
    expect(r.meta.perPage).toBe(20);
  });
});

describe('extractFieldErrors', () => {
  it('ignores non-object bags', () => {
    expect(extractFieldErrors({ errors: ['x'] })).toEqual({});
    expect(extractFieldErrors(null)).toEqual({});
  });
});
