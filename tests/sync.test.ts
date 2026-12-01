import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeFetch, ok } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { scrapeHtml } from '../src/shared/riya/parse';
import { riyaTexts } from '../src/shared/riya/sync';

const product = scrapeHtml(readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8'), 'https://uat-new.riya.com.sa').product!;
const SKU = product.sku;
/** Same product without sizes → simple product flow. */
const simple = { ...product, sizes: [] };

function setup(opts: { failPriceTimes?: number; existingVariants?: any[] } = {}) {
  let priceFails = opts.failPriceTimes ?? 0;
  let uploads = 0;
  const kv = memoryKV({ session: { token: 'T', user: {}, type: null, storeId: 1, hashedStoreId: null, savedAt: '' } });
  const { fetch, calls } = fakeFetch([
    {
      method: 'GET',
      match: '/api/merchant/attributes',
      respond: () =>
        ok({
          items: [
            { id: 3, key: 'color', name: 'Color', type: 'color', is_color: true },
            { id: 4, key: 'size', name: 'Size', type: 'select' },
          ],
          meta: { lastPage: 1 },
        }),
    },
    {
      method: 'GET',
      match: '/api/merchant/attribute-options',
      respond: (c) =>
        ok({
          items: new URL(c.url).searchParams.get('attribute_id') === '4' ? [{ id: 41, name: c.headers['Accept-Language'] === 'ar' ? 'S' : 'S' }] : [],
          meta: { lastPage: 1 },
        }),
    },
    { method: 'GET', match: '/api/merchant/warehouses', respond: () => ok({ items: [{ id: 9, name: 'Main' }], meta: { lastPage: 1 } }) },
    {
      method: 'POST',
      match: '/api/merchant/products/321/variants',
      respond: (c) => ok((c.body as any[]).map((v, i) => ({ id: 500 + i, sku: v.sku }))),
    },
    { method: 'GET', match: /oraclecloud\.com/, respond: () => ({ body: new Blob(['img'], { type: 'image/webp' }) }) },
    { method: 'POST', match: '/api/files/upload', respond: () => ok({ path: `product/img${++uploads}.webp`, url: `https://cdn/img${uploads}.webp` }) },
    { method: 'POST', match: '/api/merchant/products/physical', respond: () => ({ status: 201, json: { success: true, payload: { data: { id: 321 } } } }) },
    {
      method: 'PUT',
      match: '/api/merchant/products/321/price',
      respond: () => (priceFails-- > 0 ? { status: 422, json: { message: 'Invalid', errors: { compare_at_price: ['must be greater'] } } } : ok({})),
    },
    { method: 'PUT', match: '/api/merchant/products/321/inventory', respond: () => ok({}) },
    {
      method: 'GET',
      match: '/api/merchant/products/321',
      respond: () =>
        ok({
          id: 321,
          product_type: 'physical',
          name: { en: 'old', ar: 'قديم' },
          short_description: { en: '', ar: '' },
          description: { en: '', ar: '' },
          status: 'draft',
          categories: [{ id: 77 }],
          collections: [{ id: 5 }],
          media: [{ file_path: 'product/img1.webp', is_default: true, sort_order: 0 }],
          variants: opts.existingVariants ?? [],
          variant_combinations: [],
          sku: SKU,
          weight: 0.4,
        }),
    },
    { method: 'PUT', match: '/api/merchant/products/321', respond: () => ok({}) },
  ]);
  const bg = createBackground({ store: new Store(kv), fetch });
  const call = async (type: string, req: unknown = {}) => ((await bg.handle({ type, req })) as any);
  return { kv, calls, call };
}

describe('Riya → Shopsze sync', () => {
  it('uses Riya title/description as name/description in both languages', () => {
    const t = riyaTexts(product);
    expect(t.name).toEqual(product.name);
    expect(t.description).toEqual(product.description);
    expect(t.short_description.en).not.toContain('<');
    expect(t.short_description.ar.length).toBeGreaterThan(0);
  });

  it('alternative: images first, then create → price → inventory → variants, one call at a time', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    const rec = r.data[SKU];
    expect(rec.sync.status).toBe('synced');

    const order = calls
      .filter((c) => c.method !== 'GET')
      .map((c) => `${c.method} ${new URL(c.url).pathname}`);
    const uploads = product.images.length;
    expect(order.slice(0, uploads).every((x) => x === 'POST /api/files/upload')).toBe(true);
    expect(order.slice(uploads)).toEqual([
      'POST /api/merchant/products/physical',
      'PUT /api/merchant/products/321/price',
      'PUT /api/merchant/products/321/inventory',
      'POST /api/merchant/products/321/variants',
    ]);

    const create = calls.find((c) => c.url.endsWith('/physical'))!;
    expect(create.body.inner_product_type).toBe('alternative');
    expect(create.body.status).toBe('draft');

    const inv = calls.find((c) => c.url.endsWith('/321/inventory'))!;
    expect('out_of_stock_reallocate' in inv.body).toBe(false); // variants own it
    expect(inv.body.total_stock).toBe(product.sizes!.reduce((n, s) => n + (s.stock ?? 0), 0));

    const variants = calls.find((c) => c.url.endsWith('/321/variants'))!.body as any[];
    expect(variants).toHaveLength(product.sizes!.length);
    const first = variants[0];
    expect(first).toMatchObject({
      sku: `${SKU}-S`,
      price: 80.31,
      sale_price: 60.23,
      warehouse_id: 9,
      quantity: product.sizes![0].stock,
      barcode: product.sizes![0].barcode,
      is_default: 1,
      sort_order: 0,
      out_of_stock_reallocate: true,
    });
    // Colour: no existing option → created by name; Size "S" matched to option 41.
    expect(first.attributes).toEqual([
      { attribute_id: 3, option_id: null, option: product.color!.name.en },
      { attribute_id: 4, option_id: 41 },
    ]);
    expect(variants.slice(1).every((v) => v.is_default === 0)).toBe(true);
    expect(rec.sync.variantIds[`${SKU}-S`]).toBe(500);
  });

  it('alternative re-send updates existing variants by id instead of duplicating', async () => {
    const { call, calls } = setup({ existingVariants: [{ id: 700, sku: `${SKU}-S`, is_default: true, values: [{ id: 1 }] }] });
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    const before = calls.length;
    await call('imports/sync', { skus: [SKU] });
    const body = calls.slice(before).find((c) => c.url.endsWith('/321/variants'))!.body as any[];
    expect(body.every((v) => typeof v.id === 'number')).toBe(true);
    expect(calls.filter((c) => c.url.endsWith('/physical'))).toHaveLength(1);
  });

  it('one size or no sizes → simple (no variants call)', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [{ ...product, sizes: product.sizes!.slice(0, 1) }] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    expect(calls.find((c) => c.url.endsWith('/physical'))!.body.inner_product_type).toBe('simple');
    expect(calls.some((c) => c.url.includes('/variants'))).toBe(false);
  });

  it('requires a category before creating', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.failedStep).toBe('details');
    expect(calls.some((c) => c.url.endsWith('/physical'))).toBe(false);
  });

  it('uploads images, creates once, then sets price and inventory', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    const rec = r.data[SKU];
    expect(rec.sync.status).toBe('synced');
    expect(rec.sync.shopszeId).toBe(321);

    const create = calls.find((c) => c.url.endsWith('/api/merchant/products/physical'))!;
    expect(create.body.name).toEqual(product.name);
    expect(create.body.description).toEqual(product.description);
    expect(create.body.category_ids).toEqual([77]);
    expect(create.body.sku).toBe(SKU);
    expect(create.body.media[0]).toEqual({ file_path: 'product/img1.webp', is_default: true, sort_order: 0 });
    expect(create.body.media).toHaveLength(product.images.length);

    const price = calls.find((c) => c.url.endsWith('/321/price'))!;
    expect(price.body).toEqual({ price: 60.23, compare_at_price: 80.31 });
    const inv = calls.find((c) => c.url.endsWith('/321/inventory'))!;
    expect(inv.body).toMatchObject({ sku: SKU, barcode: '8682958621166', total_stock: product.totalStock, weight: null, track_inventory: true });
  });

  it('a failed step keeps the ID; retry resumes without creating twice or re-uploading', async () => {
    const { call, calls } = setup({ failPriceTimes: 1 });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r1 = await call('imports/sync', { skus: [SKU] });
    expect(r1.data[SKU].sync.status).toBe('partial');
    expect(r1.data[SKU].sync.failedStep).toBe('price');
    expect(r1.data[SKU].sync.shopszeId).toBe(321);
    expect(r1.data[SKU].sync.error.fieldErrors.compare_at_price).toEqual(['must be greater']);

    const uploadsBefore = calls.filter((c) => c.url.endsWith('/api/files/upload')).length;
    const r2 = await call('imports/sync', { skus: [SKU] });
    expect(r2.data[SKU].sync.status).toBe('synced');
    expect(calls.filter((c) => c.url.endsWith('/physical'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith('/api/files/upload'))).toHaveLength(uploadsBefore);
  });

  it('sending an already-synced product updates it and keeps existing Shopsze values', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'published' } });
    await call('imports/sync', { skus: [SKU] });
    const before = calls.length;
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    const after = calls.slice(before);
    expect(after.some((c) => c.url.endsWith('/physical'))).toBe(false);
    const put = after.find((c) => c.method === 'PUT' && c.url.endsWith('/api/merchant/products/321'))!;
    expect(put.body.product_type).toBe('physical');
    expect(put.body.name).toEqual(product.name);
    expect(put.body.collection_ids).toEqual([5]);
    expect(put.body.category_ids).toEqual([77]);
    expect(put.body.media).toEqual([{ file_path: 'product/img1.webp', is_default: true, sort_order: 0 }]);
    // Target is published but the product has no dimensions: details keep the current status (draft).
    expect(put.body.status).toBe('draft');
    const inv = after.find((c) => c.url.endsWith('/321/inventory'))!;
    expect(inv.body.weight).toBe(0.4); // existing value kept
  });

  it('bulk-assigned categories, collections, brand and status override the defaults on create', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    // No default category: the per-product assignment is enough.
    await call('imports/assign', { skus: [SKU], set: { categoryIds: [12, 13], collectionIds: [5], brandId: 8, status: 'published' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    const create = calls.find((c) => c.url.endsWith('/physical'))!;
    // Created as draft like the dashboard; no dimensions yet → stays draft with a warning.
    expect(create.body).toMatchObject({ category_ids: [12, 13], collection_ids: [5], brand_id: 8, status: 'draft' });
    expect(r.data[SKU].sync.error.message).toMatch(/Saved as draft/);
    expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/merchant/products/321'))).toBe(false);
  });

  it('publishes after price and inventory when dimensions are set (PUT status=published last)', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/assign', {
      skus: [SKU],
      set: { categoryIds: [12], status: 'published', dimensions: { weight: 0.3, length: 30, width: 20, height: 3 } },
    });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.error).toBeNull();
    const order = calls.filter((c) => c.url.includes('/api/merchant/products')).map((c) => `${c.method} ${new URL(c.url).pathname}`);
    expect(order).toEqual([
      'POST /api/merchant/products/physical',
      'PUT /api/merchant/products/321/price',
      'PUT /api/merchant/products/321/inventory',
      'PUT /api/merchant/products/321',
    ]);
    expect(calls.find((c) => c.url.endsWith('/321/inventory'))!.body).toMatchObject({ weight: 0.3, length: 30, width: 20, height: 3 });
    const publish = calls.at(-1)!;
    expect(publish.body).toMatchObject({ status: 'published', product_type: 'physical', category_ids: [12] });
  });

  it('bulk dimensions: empty fields keep the previous value', async () => {
    const { call } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/assign', { skus: [SKU], set: { dimensions: { weight: 1, length: 2, width: 3, height: 4 } } });
    const r = await call('imports/assign', { skus: [SKU], set: { dimensions: { weight: 5, length: null, width: null, height: null } } });
    expect(r.data[SKU].assign.dimensions).toEqual({ weight: 5, length: 2, width: 3, height: 4 });
  });

  it('clearing an assignment returns to the default', async () => {
    const { call } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/assign', { skus: [SKU], set: { brandId: 8, categoryIds: [1] } });
    const r = await call('imports/assign', { skus: [SKU], set: {}, clear: ['brandId'] });
    expect(r.data[SKU].assign).toEqual({ categoryIds: [1] });
  });

  it('manual edits are sent instead of Riya data and survive re-grabbing', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/edit', {
      sku: SKU,
      edits: { name: { en: 'My name', ar: 'اسمي' }, price: 99, totalStock: 3 },
      assign: { categoryIds: [77] },
    });
    await call('imports/save', { products: [simple] }); // grab again from Riya
    const list = await call('imports/list');
    expect(list.data[SKU].edits.price).toBe(99);
    await call('imports/sync', { skus: [SKU] });
    const create = calls.find((c) => c.url.endsWith('/physical'))!;
    expect(create.body.name).toEqual({ en: 'My name', ar: 'اسمي' });
    expect(create.body.description).toEqual(product.description);
    expect(calls.find((c) => c.url.endsWith('/321/price'))!.body.price).toBe(99);
    expect(calls.find((c) => c.url.endsWith('/321/inventory'))!.body.total_stock).toBe(3);
  });

  it('update keeps Shopsze collections unless they were assigned', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    await call('imports/assign', { skus: [SKU], set: { collectionIds: [40, 41] } });
    const before = calls.length;
    await call('imports/sync', { skus: [SKU] });
    const put = calls.slice(before).find((c) => c.method === 'PUT' && c.url.endsWith('/api/merchant/products/321'))!;
    expect(put.body.collection_ids).toEqual([40, 41]);
    expect(put.body.category_ids).toEqual([77]);
  });

  it('saving the same SKU twice keeps one record and marks changes after sync', async () => {
    const { call } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    const r = await call('imports/save', { products: [{ ...simple, price: 55 }] });
    expect(r.data.total).toBe(1);
    const list = await call('imports/list');
    expect(list.data[SKU].sync.dirty).toBe(true);
    expect(list.data[SKU].product.price).toBe(55);
  });
});
