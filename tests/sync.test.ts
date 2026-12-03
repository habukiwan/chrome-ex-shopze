import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeFetch, ok } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { scrapeHtml } from '../src/shared/riya/parse';
import { riyaTexts, variantRows } from '../src/shared/riya/sync';
import { forgetHashedIds } from '../src/shared/api/products';

const product = scrapeHtml(readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8'), 'https://uat-new.riya.com.sa').product!;
const SKU = product.sku;
/** Same product without sizes → simple product flow. */
const simple = { ...product, sizes: [] };

function setup(
  opts: {
    failPriceTimes?: number;
    existingVariants?: any[];
    /** Product search results; an array of arrays = pages. */
    remote?: any[] | any[][];
    remoteVariants?: any[];
    createSkuTaken?: boolean;
    missing?: number[];
  } = {},
) {
  forgetHashedIds();
  let priceFails = opts.failPriceTimes ?? 0;
  let uploads = 0;
  /** Variants the fake server has, so a re-send sees what the first send created. */
  const serverVariants: any[] = [...(opts.existingVariants ?? [])];
  const kv = memoryKV({ session: { token: 'T', user: {}, type: null, storeId: 1, hashedStoreId: null, savedAt: '' } });
  const { fetch, calls } = fakeFetch([
    // Product list search (SKU lookup before create).
    {
      method: 'GET',
      match: /\/api\/merchant\/products\?/,
      respond: (c) => {
        const r = opts.remote ?? [];
        const pages: any[][] = Array.isArray(r[0]) ? (r as any[][]) : [r as any[]];
        const page = Number(new URL(c.url).searchParams.get('page') ?? 1);
        return ok({ items: pages[page - 1] ?? [], meta: { lastPage: pages.length } });
      },
    },
    { method: 'GET', match: /\/api\/merchant\/variants\?/, respond: () => ok({ items: opts.remoteVariants ?? [], meta: { lastPage: 1 } }) },
    ...(opts.missing ?? []).map((id) => ({
      method: 'GET',
      match: `/api/merchant/products/${id}`,
      respond: () => ({ status: 404, json: { message: 'Not found' } }),
    })),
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
      match: '/api/merchant/attribute-options',
      respond: (c) => ({ status: 201, json: { success: true, payload: { data: { id: 90, attribute_id: c.body.attribute_id, name: c.body.name } } } }),
    },
    {
      method: 'POST',
      match: '/api/merchant/products/321/variants',
      respond: (c) => {
        const made = (c.body as any[]).map((v, i) => ({ id: 500 + serverVariants.length + i, sku: v.sku }));
        serverVariants.push(...made.map((m) => ({ ...m, values: [{ id: 1 }] })));
        return ok(made);
      },
    },
    { method: 'GET', match: /oraclecloud\.com/, respond: () => ({ body: new Blob(['img'], { type: 'image/webp' }) }) },
    { method: 'POST', match: '/api/files/upload', respond: () => ok({ path: `product/img${++uploads}.webp`, url: `https://cdn/img${uploads}.webp` }) },
    {
      method: 'POST',
      match: '/api/merchant/products/physical',
      respond: () => {
        if (opts.createSkuTaken) {
          // Another browser created it meanwhile: the next lookup finds it.
          opts.remote = [{ id: 321, sku: SKU, product_type: 'physical' }];
          return { status: 422, json: { message: 'api.product.sku_unique', errors: { sku: ['taken'] } } };
        }
        return { status: 201, json: { success: true, payload: { data: { id: 321 } } } };
      },
    },
    {
      method: 'PUT',
      match: '/api/merchant/products/321/price',
      respond: () => (priceFails-- > 0 ? { status: 422, json: { message: 'Invalid', errors: { compare_at_price: ['must be greater'] } } } : ok({})),
    },
    { method: 'PUT', match: '/api/merchant/products/321/inventory', respond: () => ok({}) },
    { method: 'PUT', match: /\/api\/merchant\/product-variants\/\d+$/, respond: () => ok({}) },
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
          variants: serverVariants,
          variant_combinations: [],
          sku: SKU,
          weight: 0.4,
        }),
    },
    { method: 'PUT', match: '/api/merchant/products/321', respond: () => ok({}) },
  ]);
  const bg = createBackground({ store: new Store(kv), fetch });
  const call = async (type: string, req: unknown = {}) => ((await bg.handle({ type, req })) as any);
  return { kv, calls, call, bg };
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
      // Options missing on Shopsze (the colour, sizes other than "S") are created once each before the variants.
      ...Array(product.sizes!.length).fill('POST /api/merchant/attribute-options'),
      'POST /api/merchant/products/321/variants',
    ]);
    const optCreate = calls.find((c) => c.method === 'POST' && c.url.endsWith('/attribute-options'))!;
    expect(optCreate.body).toEqual({
      attribute_id: 3,
      name: { en: product.color!.name.en, ar: product.color!.name.ar || product.color!.name.en },
      ...(product.color!.hex ? { hex_code: product.color!.hex } : {}),
    });

    const create = calls.find((c) => c.url.endsWith('/physical'))!;
    // Like the dashboard: no inner_product_type (backend default simple, variants step makes it alternative).
    expect('inner_product_type' in create.body).toBe(false);
    expect(create.body.status).toBe('draft');
    expect(create.body.media.map((m: any) => m.file_path)).toEqual(r.data[SKU].sync.uploaded.map((u: any) => u.path));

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
    // Colour: created option 90; Size "S" matched to option 41. Always attribute_id + option_id.
    expect(first.attributes).toEqual([
      { attribute_id: 3, option_id: 90, is_default: false },
      { attribute_id: 4, option_id: 41, is_default: false },
    ]);
    expect(variants.every((v) => v.attributes.every((a: any) => Number.isInteger(a.option_id) && !('option' in a)))).toBe(true);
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
    const second = calls.slice(before);
    // Existing variants are updated with PUT /product-variants/{id}; no bulk POST, no ids in a POST body.
    const puts = second.filter((c) => c.method === 'PUT' && c.url.includes('/api/merchant/product-variants/'));
    expect(puts.length).toBe(product.sizes!.length);
    expect(puts.every((c) => c.body.id === undefined)).toBe(true);
    expect(second.some((c) => c.method === 'POST' && c.url.endsWith('/321/variants'))).toBe(false);
    expect(calls.filter((c) => c.url.endsWith('/physical'))).toHaveLength(1);
  });

  it('one size or no sizes → simple (no variants call)', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [{ ...product, sizes: product.sizes!.slice(0, 1) }] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    expect('inner_product_type' in calls.find((c) => c.url.endsWith('/physical'))!.body).toBe(false);
    expect(calls.some((c) => c.url.includes('/321/variants') || c.url.includes('/product-variants/'))).toBe(false);
  });

  it('requires a category before creating', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.failedStep).toBe('details');
    expect(calls.some((c) => c.url.endsWith('/physical'))).toBe(false);
  });

  it('preflight failure: no upload or POST, only the SKU lookup is called', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/edit', { sku: SKU, edits: { name: { en: '', ar: '' }, price: -5 }, assign: { categoryIds: [77] } });
    const r = await call('imports/sync', { skus: [SKU] });
    const rec = r.data[SKU];
    expect(rec.sync.status).toBe('error');
    expect(rec.sync.failedStep).toBe('details');
    expect(rec.sync.error.kind).toBe('validation');
    expect(Object.keys(rec.sync.error.fieldErrors)).toEqual(['name.en', 'name.ar', 'price']);
    expect(rec.sync.error.message).toMatch(/name\.en is required/);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['GET /api/merchant/products', 'GET /api/merchant/variants']);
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
    // SKU was already set by the create: not sent again (no unique check on an unchanged SKU). Barcode is new → sent.
    expect('sku' in inv.body).toBe(false);
    expect(inv.body).toMatchObject({ barcode: '8682958621166', total_stock: product.totalStock, weight: null, track_inventory: true });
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
      'GET /api/merchant/products',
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

  it('SKU already on Shopsze (no local link) → updates that product, never creates a duplicate', async () => {
    const { call, calls } = setup({ remote: [{ id: 999, sku: 'OTHER' }, { id: 321, sku: SKU.toLowerCase() }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [12], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.shopszeId).toBe(321);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/products/physical'))).toBe(false);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/files/upload'))).toBe(false);
    const lookup = calls.find((c) => c.method === 'GET' && /\/api\/merchant\/products\?/.test(c.url))!;
    expect(new URL(lookup.url).searchParams.get('search')).toBe(SKU);
    const put = calls.find((c) => c.method === 'PUT' && new URL(c.url).pathname === '/api/merchant/products/321')!;
    // Existing category 77 is kept and 12 is appended.
    expect(put.body.category_ids).toEqual([77, 12]);
  });

  it('SKU used as a variant SKU of another product -> conflict error, that product is not touched', async () => {
    const { call, calls } = setup({ remote: [{ id: 321, sku: 'PARENT', variants: [{ sku: SKU }] }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.error.message).toMatch(/variant SKU/);
    expect(calls.some((c) => c.method === 'PUT' || (c.method === 'POST' && c.url.endsWith('/physical')))).toBe(false);
  });

  it('lookup pages through partial search hits (per_page=100)', async () => {
    const partial = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, sku: `${SKU}${i}` }));
    const { call, calls } = setup({ remote: [partial, [{ id: 321, sku: SKU }]] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.shopszeId).toBe(321);
    expect(calls.some((c) => c.url.endsWith('/physical'))).toBe(false);
    expect(new URL(calls.find((c) => /products\?/.test(c.url))!.url).searchParams.get('per_page')).toBe('100');
  });

  it('SKU found only as a variant SKU (variants endpoint) -> conflict, the other product is never adopted', async () => {
    const { call, calls } = setup({ remoteVariants: [{ sku: SKU, product_id: 321, product: { id: 321, sku: '', product_type: 'physical' } }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.error.message).toMatch(/variant SKU/);
    expect(calls.some((c) => c.method === 'PUT' || c.url.endsWith('/physical'))).toBe(false);
  });


  it('SKU belongs to a soft-deleted product -> clear error, nothing created or changed', async () => {
    const { call, calls } = setup({ remote: [{ id: 321, sku: SKU, deleted_at: '2026-01-01' }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.error.message).toMatch(/deleted/);
    expect(calls.some((c) => c.method === 'PUT' || c.url.endsWith('/physical'))).toBe(false);
  });

  it('SKU belongs to a non-physical product -> error, not changed', async () => {
    const { call, calls } = setup({ remote: [{ id: 321, sku: SKU, product_type: 'digital' }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('create returns 422 sku taken -> links to the owner and updates it (one POST only)', async () => {
    const { call, calls } = setup({ createSkuTaken: true });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.shopszeId).toBe(321);
    expect(calls.filter((c) => c.url.endsWith('/physical'))).toHaveLength(1);
    expect(calls.some((c) => c.method === 'PUT' && new URL(c.url).pathname === '/api/merchant/products/321')).toBe(true);
  });

  it('linked product deleted on Shopsze (404) -> re-resolves by SKU instead of failing forever', async () => {
    const { call, calls, kv } = setup({ missing: [555], remote: [{ id: 321, sku: SKU }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const all: any = await kv.get('riyaImports');
    all[SKU].sync.shopszeId = 555;
    all[SKU].sync.status = 'synced';
    await kv.set('riyaImports', all);
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.shopszeId).toBe(321);
    expect(calls.some((c) => c.url.endsWith('/physical'))).toBe(false);
  });

  it('Arabic-only and look-alike sizes get distinct variant SKUs', () => {
    const rows = variantRows({
      ...product,
      sizes: [
        { name: { en: '', ar: '\u0635\u063a\u064a\u0631' }, stock: 1, barcode: null },
        { name: { en: '', ar: '\u0643\u0628\u064a\u0631' }, stock: 1, barcode: null },
        { name: { en: 'S/M', ar: '' }, stock: 1, barcode: null },
        { name: { en: 'SM', ar: '' }, stock: 1, barcode: null },
      ] as any,
    });
    const skus = rows.map((r) => r.sku.toUpperCase());
    expect(new Set(skus).size).toBe(skus.length);
  });

  it('search hit with a different SKU (partial match) still creates', async () => {
    const { call, calls } = setup({ remote: [{ id: 999, sku: `${SKU}-X` }] });
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/products/physical'))).toBe(true);
  });

  it('update appends assigned categories to the current ones without duplicates', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    await call('imports/assign', { skus: [SKU], set: { categoryIds: [77, 15] } });
    const before = calls.length;
    await call('imports/sync', { skus: [SKU] });
    const put = calls.slice(before).find((c) => c.method === 'PUT' && new URL(c.url).pathname === '/api/merchant/products/321')!;
    expect(put.body.category_ids).toEqual([77, 15]);
  });

  it('startup releases products left on "syncing" by a killed worker', async () => {
    const { call, bg, kv } = setup();
    await call('imports/save', { products: [simple] });
    const all: any = await kv.get('riyaImports');
    all[SKU].sync.status = 'syncing';
    all[SKU].sync.shopszeId = 321;
    await kv.set('riyaImports', all);
    expect(await bg.recoverInterrupted()).toBe(1);
    const list = await call('imports/list');
    expect(list.data[SKU].sync.status).toBe('partial');
    expect(list.data[SKU].sync.error.message).toMatch(/interrupted/);
  });

  it('data re-grabbed from Riya during a send is kept and marked dirty', async () => {
    const { call, calls } = setup();
    await call('imports/save', { products: [simple] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    // Re-grab with a new price right when the create call happens.
    const sending = call('imports/sync', { skus: [SKU] });
    await new Promise((r) => setTimeout(r, 0));
    while (!calls.some((c) => c.url.endsWith('/physical'))) await new Promise((r) => setTimeout(r, 0));
    await call('imports/save', { products: [{ ...simple, price: 999 }] });
    await sending;
    const list = await call('imports/list');
    expect(list.data[SKU].product.price).toBe(999);
    expect(list.data[SKU].sync.status).toBe('synced');
    expect(list.data[SKU].sync.dirty).toBe(true);
  });

  it('variants created with the old SKU scheme ("S/M" -> "SM") are updated, not duplicated', async () => {
    const sized = { ...product, sizes: [{ name: { en: 'S/M', ar: '' }, stock: 2, barcode: null }, { name: { en: 'L', ar: '' }, stock: 1, barcode: null }] };
    const { call, calls, kv } = setup({
      existingVariants: [
        { id: 700, sku: `${SKU}-SM`, values: [{ id: 1 }] },
        { id: 701, sku: `${SKU}-L`, values: [{ id: 1 }] },
      ],
    });
    await call('imports/save', { products: [sized] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const all: any = await kv.get('riyaImports');
    all[SKU].sync.shopszeId = 321;
    all[SKU].sync.status = 'synced';
    await kv.set('riyaImports', all);
    await call('imports/sync', { skus: [SKU] });
    const puts = calls.filter((c) => c.method === 'PUT' && c.url.includes('/product-variants/')).map((c) => c.url.split('/').pop());
    expect(puts.sort()).toEqual(['700', '701']);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/321/variants'))).toBe(false);
  });

  it('bulk popup: one assign call sets categories, collections, brand, status and dimensions together (and resets others)', async () => {
    const { call } = setup();
    const other = { ...simple, sku: `${SKU}-B` };
    await call('imports/save', { products: [simple, other] });
    await call('imports/assign', { skus: [SKU, other.sku], set: { brandId: 3 } });
    const r = await call('imports/assign', {
      skus: [SKU, other.sku],
      set: { categoryIds: [12, 13], collectionIds: [5], status: 'published', dimensions: { weight: 1, length: 2, width: 3, height: 4 } },
      clear: ['brandId'],
    });
    for (const sku of [SKU, other.sku]) {
      expect(r.data[sku].assign).toEqual({
        categoryIds: [12, 13],
        collectionIds: [5],
        status: 'published',
        dimensions: { weight: 1, length: 2, width: 3, height: 4 },
      });
    }
  });

  it('new product with variants: placeholder default variant is left to the backend for 2+ sizes (POST new, no PUT)', async () => {
    // Backend creates a simple product with an attribute-less default variant.
    const { call, calls } = setup({ existingVariants: [{ id: 699, sku: SKU, is_default: true, values: [] }] });
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/321/variants'))!;
    expect(post.body).toHaveLength(product.sizes!.length);
    expect(post.body.filter((v: any) => v.is_default === 1)).toHaveLength(1);
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes('/product-variants/699'))).toBe(false);
  });

  it('a single new size reuses the placeholder default variant (PUT) instead of leaving it empty', async () => {
    const one = { ...product, sizes: product.sizes!.slice(0, 1) };
    const { call, calls } = setup({ existingVariants: [{ id: 699, sku: SKU, is_default: true, values: [] }] });
    await call('imports/save', { products: [one] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/edit', { sku: SKU, edits: null, assign: { productKind: 'alternative' } });
    await call('imports/sync', { skus: [SKU] });
    const put = calls.find((c) => c.method === 'PUT' && c.url.includes('/product-variants/699'));
    expect(put).toBeTruthy();
    expect(put!.body.attributes.length).toBeGreaterThan(0);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/321/variants'))).toBe(false);
  });

  it('variants POST (new) runs before the PUTs of existing variants, like the dashboard', async () => {
    const sized = { ...product, sizes: [{ name: { en: 'S', ar: '' }, stock: 1, barcode: null }, { name: { en: 'M', ar: '' }, stock: 1, barcode: null }, { name: { en: 'L', ar: '' }, stock: 1, barcode: null }] };
    const { call, calls, kv } = setup({ existingVariants: [{ id: 700, sku: `${SKU}-S`, values: [{ id: 1 }] }] });
    await call('imports/save', { products: [sized] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const all: any = await kv.get('riyaImports');
    all[SKU].sync.shopszeId = 321;
    all[SKU].sync.status = 'synced';
    await kv.set('riyaImports', all);
    await call('imports/sync', { skus: [SKU] });
    const seq = calls.filter((c) => c.url.includes('/variants') && c.method !== 'GET' || c.url.includes('/product-variants/')).map((c) => c.method);
    expect(seq).toEqual(['POST', 'PUT']);
  });
});
