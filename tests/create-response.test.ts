import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeFetch, ok } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { scrapeHtml } from '../src/shared/riya/parse';
import { forgetHashedIds } from '../src/shared/api/products';

/** The real response of POST /api/merchant/products/physical (dev-v2). */
const CREATE = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/create-physical-response.json'), 'utf8'));
const HASH: string = CREATE.payload.data.id;
const ENC = encodeURIComponent(HASH);
const PID = 1342;
const PLACEHOLDER = 1968;

const product = scrapeHtml(readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8'), 'https://uat-new.riya.com.sa').product!;
const SKU = product.sku;

function server() {
  forgetHashedIds();
  const kv = memoryKV({ session: { token: 'T', user: {}, type: null, storeId: 151, hashedStoreId: null, savedAt: '' } });
  const { fetch, calls } = fakeFetch([
    { method: 'GET', match: /\/api\/merchant\/products\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'GET', match: /\/api\/merchant\/variants\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'GET', match: /oraclecloud\.com/, respond: () => ({ body: new Blob(['img'], { type: 'image/jpeg' }) }) },
    { method: 'POST', match: '/api/files/upload', respond: () => ok({ path: 'product/product/1796203323_JSQc8cZe.jpg', url: 'https://cdn/x.jpg' }) },
    { method: 'POST', match: '/api/merchant/products/physical', respond: () => ({ status: 201, json: CREATE }) },
    {
      method: 'GET',
      match: /\/api\/merchant\/attributes/,
      respond: () => ok({ items: [{ id: 3, key: 'color', name: 'Color', is_color: true }, { id: 4, key: 'size', name: 'Size' }], meta: { lastPage: 1 } }),
    },
    { method: 'GET', match: /\/api\/merchant\/attribute-options/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'POST', match: /\/api\/merchant\/attribute-options$/, respond: (c) => ({ status: 201, json: { success: true, payload: { data: { id: 90, attribute_id: c.body.attribute_id } } } }) },
    { method: 'GET', match: /\/api\/merchant\/warehouses/, respond: () => ok({ items: [{ id: 9, name: 'Main' }], meta: { lastPage: 1 } }) },
    // Real backend: a numeric id on /inventory makes the product's own SKU "already in use".
    {
      method: 'PUT',
      match: /\/api\/merchant\/products\/[^/]+\/inventory$/,
      respond: (c) =>
        c.url.includes(`/products/${PID}/`)
          ? { status: 422, json: { success: false, message: 'The given data was invalid.', payload: { errors: { sku: ['This SKU is already in use.'] }, meta: [] } } }
          : ok({}),
    },
    { method: 'PUT', match: /\/api\/merchant\/products\/[^/]+\/price$/, respond: () => ok({}) },
    { method: 'POST', match: /\/api\/merchant\/products\/[^/]+\/variants$/, respond: (c) => ok((c.body as any[]).map((v, i) => ({ id: 3000 + i, sku: v.sku }))) },
    { method: 'PUT', match: /\/api\/merchant\/product-variants\/\d+$/, respond: () => ok({}) },
    { method: 'PUT', match: /\/api\/merchant\/products\/[^/]+$/, respond: () => ok({}) },
  ]);
  const bg = createBackground({ store: new Store(kv), fetch });
  const call = async (type: string, req: unknown = {}) => ((await bg.handle({ type, req })) as any);
  return { call, calls };
}

const writes = (calls: { method: string; url: string }[]) =>
  calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${new URL(c.url).pathname}`);
const productGets = (calls: { method: string; url: string }[]) =>
  calls.filter((c) => c.method === 'GET' && /^\/api\/merchant\/products\/[^/]+$/.test(new URL(c.url).pathname));

describe('real create response -> ids saved -> every update uses the hashed id', () => {
  it('simple product: upload -> create -> price -> inventory -> publish, all on /products/{hashed id}', async () => {
    const { call, calls } = server();
    await call('imports/save', { products: [{ ...product, sizes: [] }] });
    await call('imports/assign', { skus: [SKU], set: { categoryIds: [179], status: 'published', dimensions: { weight: 1, length: 1, width: 1, height: 1 } } });
    const r = await call('imports/sync', { skus: [SKU] });
    const rec = r.data[SKU];
    expect(rec.sync.error).toBeNull();
    expect(rec.sync.status).toBe('synced');
    // Both ids from the response are saved with the import.
    expect(rec.sync.shopszeId).toBe(PID);
    expect(rec.sync.shopszeHash).toBe(HASH);

    expect(writes(calls).filter((x) => !x.endsWith('/api/files/upload'))).toEqual([
      'POST /api/merchant/products/physical',
      `PUT /api/merchant/products/${ENC}/price`,
      `PUT /api/merchant/products/${ENC}/inventory`,
      `PUT /api/merchant/products/${ENC}`,
    ]);
    // No GET needed after create: everything came from the create response.
    expect(productGets(calls)).toHaveLength(0);
  });

  it('product with sizes: new variants POSTed to /products/{hashed id}/variants; the backend drops the placeholder', async () => {
    const { call, calls } = server();
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [179], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(writes(calls).filter((x) => !x.endsWith('/api/files/upload') && !x.endsWith('/attribute-options'))).toEqual([
      'POST /api/merchant/products/physical',
      `PUT /api/merchant/products/${ENC}/price`,
      `PUT /api/merchant/products/${ENC}/inventory`,
      `POST /api/merchant/products/${ENC}/variants`,
    ]);
    expect(calls.some((c) => c.url.includes(`/product-variants/${PLACEHOLDER}`))).toBe(false);
    expect(productGets(calls)).toHaveLength(0);
  });

  it('one size: the placeholder variant from the create response (1968) becomes that size', async () => {
    const { call, calls } = server();
    await call('imports/save', { products: [{ ...product, sizes: product.sizes!.slice(0, 1) }] });
    await call('imports/settings/set', { settings: { categoryIds: [179], status: 'draft' } });
    await call('imports/edit', { sku: SKU, edits: null, assign: { productKind: 'alternative' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(writes(calls)).toContain(`PUT /api/merchant/product-variants/${PLACEHOLDER}`);
    expect(writes(calls).some((x) => x.endsWith('/variants'))).toBe(false);
  });
});
