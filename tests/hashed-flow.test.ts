import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeFetch, ok } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { scrapeHtml } from '../src/shared/riya/parse';
import { forgetHashedIds } from '../src/shared/api/products';

const product = scrapeHtml(readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8'), 'https://uat-new.riya.com.sa').product!;
const SKU = product.sku;
const simple = { ...product, sizes: [] };
const PID = 1341;
const HASH = 'eyJpdiI6IlRlc3QiLCJ2YWx1ZSI6IjEzNDEifQ==';
const ENC = encodeURIComponent(HASH);

/** Fake Shopsze that behaves like the real backend for hashed ids. */
function realisticServer(opts: { failPriceOnce?: boolean; showNoHash?: boolean } = {}) {
  forgetHashedIds();
  let priceFail = !!opts.failPriceOnce;
  const resource = () => ({ id: HASH, product_id: PID, product_type: 'physical', sku: SKU, name: { en: 'x', ar: 'x' }, categories: [{ id: 77 }], media: [], variants: [] });
  const kv = memoryKV({ session: { token: 'T', user: {}, type: null, storeId: 1, hashedStoreId: null, savedAt: '' } });
  const { fetch, calls } = fakeFetch([
    { method: 'GET', match: /\/api\/merchant\/products\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'GET', match: /\/api\/merchant\/variants\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'GET', match: /oraclecloud\.com/, respond: () => ({ body: new Blob(['img'], { type: 'image/webp' }) }) },
    { method: 'POST', match: '/api/files/upload', respond: () => ok({ path: 'product/a.webp', url: 'https://cdn/a.webp' }) },
    { method: 'POST', match: '/api/merchant/products/physical', respond: () => ({ status: 201, json: { success: true, payload: { data: resource(), meta: [] } } }) },
    { method: 'GET', match: new RegExp(`/api/merchant/products/(${PID}|${ENC.replace(/[%]/g, '%')})$`), respond: () => ok(opts.showNoHash ? { ...resource(), id: PID } : resource()) },
    {
      method: 'PUT',
      match: /\/api\/merchant\/products\/[^/]+\/price$/,
      respond: () => (priceFail ? ((priceFail = false), { status: 500, json: { message: 'boom' } }) : ok({})),
    },
    {
      method: 'PUT',
      match: /\/api\/merchant\/products\/[^/]+\/inventory$/,
      // Real backend: a numeric route id makes the unique-SKU rule clash with the product itself.
      respond: (c) =>
        c.url.includes(`/products/${PID}/`)
          ? { status: 422, json: { success: false, message: 'The given data was invalid.', payload: { errors: { sku: ['This SKU is already in use.'] }, meta: [] } } }
          : ok({}),
    },
    { method: 'PUT', match: /\/api\/merchant\/products\/[^/]+$/, respond: () => ok({}) },
  ]);
  const bg = createBackground({ store: new Store(kv), fetch });
  const call = async (type: string, req: unknown = {}) => ((await bg.handle({ type, req })) as any);
  return { calls, call, kv };
}

describe('create → update flow with hashed product ids (like the real backend)', () => {
  it('after create every update — incl. inventory — uses the hashed id, never 1341', async () => {
    const { call, calls } = realisticServer();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.shopszeId).toBe(PID);
    expect(r.data[SKU].sync.shopszeHash).toBe(HASH);
    const writes = calls.filter((c) => c.method === 'PUT').map((c) => new URL(c.url).pathname);
    expect(writes).toEqual([`/api/merchant/products/${ENC}/price`, `/api/merchant/products/${ENC}/inventory`]);
  });

  it('worker restart between create and inventory: the saved hashed id is reused (no 422, no numeric URL)', async () => {
    const { call, calls } = realisticServer({ failPriceOnce: true });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const first = await call('imports/sync', { skus: [SKU] });
    expect(first.data[SKU].sync.status).toBe('partial');
    expect(first.data[SKU].sync.shopszeHash).toBe(HASH);
    forgetHashedIds(); // service worker restarted: in-memory cache gone
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(calls.filter((c) => c.url.endsWith('/physical'))).toHaveLength(1);
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes(`/products/${PID}`))).toBe(false);
  });

  it('restart + a response without the hashed id: the hashed id saved with the import is still used', async () => {
    const opts = { failPriceOnce: true, showNoHash: false };
    const { call, calls } = realisticServer(opts);
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    forgetHashedIds(); // worker restart
    opts.showNoHash = true; // from now on GET /products/{id} answers without the hashed id
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(r.data[SKU].sync.status).toBe('synced');
    const inv = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/inventory'));
    expect(inv).toHaveLength(1);
    expect(inv[0].url).toContain(`/products/${ENC}/inventory`);
  });

  it('server uses hashed ids but this one cannot be found → clear error, no numeric /inventory call', async () => {
    const opts = { failPriceOnce: true, showNoHash: false };
    const { call, calls, kv } = realisticServer(opts);
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    // Lose the saved hashed id and the cache; the server stops sending it.
    const all: any = await kv.get('riyaImports');
    all[SKU].sync.shopszeHash = null;
    await kv.set('riyaImports', all);
    forgetHashedIds();
    const { seedHashedId } = await import('../src/shared/api/products');
    seedHashedId(999999, HASH); // this server is known to use hashed ids
    opts.showNoHash = true;
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('partial');
    expect(r.data[SKU].sync.failedStep).toBe('inventory');
    expect(r.data[SKU].sync.error.message).toMatch(/hashed id/);
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes(`/products/${PID}/inventory`))).toBe(false);
  });
});
