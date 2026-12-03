import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeFetch, ok, makeClient } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { scrapeHtml } from '../src/shared/riya/parse';
import { forgetHashedIds } from '../src/shared/api/products';
import { loadAttributeOptions } from '../src/shared/api/variants';
import { variantRows, cartesian, optionKey } from '../src/shared/riya/sync';

const product = scrapeHtml(readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8'), 'https://uat-new.riya.com.sa').product!;
const SKU = product.sku;
const COLOR = 3;
const SIZE = 4;
const NAVY_AR = 'أزرق كحلي'; // أزرق كحلي

function server(opts: { colorOptions?: any[]; sizeOptions?: any[]; attributes?: any[]; shopszeVariants?: any[] } = {}) {
  forgetHashedIds();
  const kv = memoryKV({ session: { token: 'T', user: {}, type: null, storeId: 1, hashedStoreId: null, savedAt: '' } });
  const created: { id: number; attribute_id: number; name: { en: string; ar: string }; hex_code?: string }[] = [];
  const { fetch, calls } = fakeFetch([
    {
      method: 'GET',
      match: /\/api\/merchant\/products\/(HASH-1|321)$/,
      respond: () => ok({ id: 'HASH-1', product_id: 321, product_type: 'physical', sku: SKU, variants: opts.shopszeVariants ?? [] }),
    },
    { method: 'POST', match: /\/api\/merchant\/attributes$/, respond: (c) => ({ status: 201, json: { success: true, payload: { data: { id: 70, ...c.body } } } }) },
    { method: 'DELETE', match: /\/product-variants\/\d+$/, respond: () => ok({}) },
    { method: 'GET', match: /\/api\/merchant\/products\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'GET', match: /\/api\/merchant\/variants\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'GET', match: /oraclecloud\.com/, respond: () => ({ body: new Blob(['img'], { type: 'image/webp' }) }) },
    { method: 'POST', match: '/api/files/upload', respond: () => ok({ path: 'product/a.webp', url: 'https://cdn/a.webp' }) },
    {
      method: 'POST',
      match: '/api/merchant/products/physical',
      respond: () => ({ status: 201, json: { success: true, payload: { data: { id: 'HASH-1', product_id: 321, sku: SKU, variants: [{ id: 1968, sku: SKU, is_default: true, attributes: [] }] } } } }),
    },
    {
      method: 'GET',
      match: /\/api\/merchant\/attributes/,
      respond: () =>
        ok({ items: opts.attributes ?? [{ id: COLOR, key: 'color', name: 'Color', is_color: true }, { id: SIZE, key: 'size', name: 'Size' }], meta: { lastPage: 1 } }),
    },
    {
      method: 'GET',
      match: /\/api\/merchant\/attribute-options/,
      respond: (c) => {
        const attr = Number(new URL(c.url).searchParams.get('attribute_id'));
        return ok({ items: attr === COLOR ? opts.colorOptions ?? [] : opts.sizeOptions ?? [], meta: { lastPage: 1 } });
      },
    },
    { method: 'GET', match: /\/api\/merchant\/warehouses/, respond: () => ok({ items: [{ id: 9, name: 'Main' }], meta: { lastPage: 1 } }) },
    {
      method: 'POST',
      match: /\/attribute-options$/,
      respond: (c) => {
        const made = { id: 1000 + created.length, attribute_id: c.body.attribute_id, name: c.body.name, hex_code: c.body.hex_code };
        created.push(made);
        return { status: 201, json: { success: true, payload: { data: made } } };
      },
    },
    { method: 'POST', match: /\/variants$/, respond: (c) => ok((c.body as any[]).map((v, i) => ({ id: 500 + i, sku: v.sku }))) },
    { method: 'PUT', match: /./, respond: () => ok({}) },
  ]);
  const bg = createBackground({ store: new Store(kv), fetch });
  const call = async (type: string, req: unknown = {}) => ((await bg.handle({ type, req })) as any);
  return { call, calls, created };
}

const variantsBody = (calls: { method: string; url: string; body: any }[]) => calls.find((c) => c.method === 'POST' && c.url.endsWith('/variants'))!.body as any[];

describe('variants = colour × size, like the dashboard Generate', () => {
  it('cartesian like the dashboard', () => {
    expect(cartesian([['Navy'], ['S', 'M']])).toEqual([['Navy', 'S'], ['Navy', 'M']]);
    expect(cartesian([['A', 'B'], ['1', '2']])).toHaveLength(4);
  });

  it('one colour (Grey) × S/M/L/XL: names "Grey - S"…, colour + size attributes, SKUs unchanged', async () => {
    const { call, calls, created } = server();
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    const body = variantsBody(calls);
    expect(body.map((v) => v.name.en)).toEqual(['Grey - S', 'Grey - M', 'Grey - L', 'Grey - XL']);
    expect(body.map((v) => v.sku)).toEqual(['S', 'M', 'L', 'XL'].map((s) => `${SKU}-${s}`));
    // Missing options are created once each, under the right attribute.
    expect(created.map((o) => [o.attribute_id, o.name.en])).toEqual([[COLOR, 'Grey'], [SIZE, 'S'], [SIZE, 'M'], [SIZE, 'L'], [SIZE, 'XL']]);
    const idOf = (attr: number, en: string) => created.find((o) => o.attribute_id === attr && o.name.en === en)!.id;
    for (const v of body) {
      // One entry per attribute: colour (3) then size (4) — never the colour under the size attribute.
      expect(v.attributes.map((a: any) => a.attribute_id)).toEqual([COLOR, SIZE]);
      expect(v.attributes[0].option_id).toBe(idOf(COLOR, 'Grey'));
    }
    expect(body.map((v) => v.attributes[1].option_id)).toEqual(['S', 'M', 'L', 'XL'].map((s) => idOf(SIZE, s)));
  });

  it('jeans: Navy Blue × 28/29 with options chosen in Edit → exact attribute_id + option_id, nothing created', async () => {
    const jeans = {
      ...product,
      color: null,
      colors: [{ name: { en: 'Navy Blue', ar: NAVY_AR }, hex: '#000080', stock: null, barcode: null }],
      sizes: [
        { name: { en: '28', ar: '28' }, stock: 1, barcode: null },
        { name: { en: '29', ar: '29' }, stock: 1, barcode: null },
      ],
    };
    const { call, calls, created } = server({
      colorOptions: [{ id: 51, attribute_id: COLOR, name: 'Dark blue' }],
      sizeOptions: [{ id: 61, attribute_id: SIZE, name: '28' }, { id: 62, attribute_id: SIZE, name: '29' }],
    });
    await call('imports/save', { products: [jeans] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/edit', {
      sku: SKU,
      edits: null,
      assign: { variantAttrs: { colorAttributeId: COLOR, sizeAttributeId: SIZE, options: { [optionKey(COLOR, jeans.colors[0].name)]: 51 } } },
    });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(created).toEqual([]);
    expect(variantsBody(calls).map((v) => v.attributes)).toEqual([
      [{ attribute_id: COLOR, option_id: 51, is_default: false }, { attribute_id: SIZE, option_id: 61, is_default: false }],
      [{ attribute_id: COLOR, option_id: 51, is_default: false }, { attribute_id: SIZE, option_id: 62, is_default: false }],
    ]);
  });

  it('a chosen option that is not an option of the attribute → clear error, no variants sent', async () => {
    const { call, calls } = server({ sizeOptions: [{ id: 61, attribute_id: SIZE, name: 'S' }] });
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const size = product.sizes![0].name;
    await call('imports/edit', { sku: SKU, edits: null, assign: { variantAttrs: { sizeAttributeId: SIZE, options: { [optionKey(SIZE, size)]: 999 } } } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.failedStep).toBe('variants');
    expect(r.data[SKU].sync.error.message).toMatch(/does not belong/);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/variants'))).toBe(false);
  });

  it('several colours: every colour × size combination with both attributes and unique SKUs', async () => {
    const multi = {
      ...product,
      color: null,
      colors: [
        { name: { en: 'Navy Blue', ar: NAVY_AR }, hex: '#000080', stock: 10, barcode: null },
        { name: { en: 'Black', ar: 'Black' }, hex: '#000', stock: 3, barcode: null },
      ],
      sizes: [
        { name: { en: 'S', ar: 'S' }, stock: 5, barcode: 'B-S' },
        { name: { en: 'L', ar: 'L' }, stock: 7, barcode: 'B-L' },
      ],
    };
    const rows = variantRows(multi as any);
    expect(rows.map((r) => r.name.en)).toEqual(['Navy Blue - S', 'Navy Blue - L', 'Black - S', 'Black - L']);
    expect(rows.map((r) => r.name.ar)).toEqual([`${NAVY_AR} - S`, `${NAVY_AR} - L`, 'Black - S', 'Black - L']);
    expect(new Set(rows.map((r) => r.sku.toUpperCase())).size).toBe(4);
    expect(rows.every((r) => r.barcode === '')).toBe(true); // a size barcode cannot belong to two colours
    expect(rows.map((r) => r.stock)).toEqual([5, 7, 3, 3]);

    const { call, calls } = server();
    await call('imports/save', { products: [multi] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    const body = variantsBody(calls);
    expect(body).toHaveLength(4);
    expect(body.every((v) => v.attributes.length === 2 && v.attributes[0].attribute_id === COLOR && v.attributes[1].attribute_id === SIZE)).toBe(true);
  });

  it('colour attribute = size attribute (wrong send setting) → the real colour attribute is used, no error', async () => {
    const { call, calls } = server();
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft', colorAttributeId: SIZE } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(variantsBody(calls).every((v) => v.attributes[0].attribute_id === COLOR && v.attributes[1].attribute_id === SIZE)).toBe(true);
  });

  it('store whose "size" attribute is flagged is_color / type=color and no colour attribute → "Color" created, size stays size', async () => {
    const { call, calls, created } = server({ attributes: [{ id: SIZE, key: 'size', name: 'size', is_color: true, type: 'color' }] });
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/merchant/attributes'))).toHaveLength(1);
    expect(variantsBody(calls).map((v) => v.attributes.map((a: any) => a.attribute_id))).toEqual(Array(4).fill([70, SIZE]));
    expect(created.filter((o) => o.attribute_id === SIZE).map((o) => o.name.en)).toEqual(['S', 'M', 'L', 'XL']);
  });

  it('same attribute chosen for colour and size in Edit → still sent as two attributes', async () => {
    const { call, calls } = server();
    await call('imports/save', { products: [product] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/edit', { sku: SKU, edits: null, assign: { variantAttrs: { colorAttributeId: SIZE, sizeAttributeId: SIZE } } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    expect(variantsBody(calls).every((v) => v.attributes[0].attribute_id === COLOR && v.attributes[1].attribute_id === SIZE)).toBe(true);
  });

  it('existing colour option is matched by its Arabic name (no duplicate "Navy Blue" option)', async () => {
    const navy = { ...product, color: { name: { en: 'Navy Blue', ar: NAVY_AR }, hex: null }, colors: undefined };
    const { call, calls } = server({ colorOptions: [{ id: 51, attribute_id: COLOR, name: NAVY_AR }] });
    await call('imports/save', { products: [navy] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] });
    const body = variantsBody(calls);
    expect(body.every((v) => v.attributes[0].attribute_id === COLOR && v.attributes[0].option_id === 51)).toBe(true);
  });

  // https://uat-new.riya.com.sa/ar/product/fitilli-bowling-yaka-uzun-kollu-gomlek-bej — Beige × S/M/L/XL.
  const beige = {
    ...product,
    color: { name: { en: 'Beige', ar: 'بيج' }, hex: '#e1cbbd' },
    colors: [{ name: { en: 'Beige', ar: 'بيج' }, hex: '#e1cbbd', stock: 0, barcode: null }],
    sizes: ['S', 'M', 'L', 'XL'].map((s) => ({ name: { en: s, ar: s }, stock: s === 'XL' ? 2 : 0, barcode: null })),
  };

  it('Beige shirt, store without a colour attribute → "Color" attribute created, Beige under it (first), sizes under Size', async () => {
    const { call, calls, created } = server({ attributes: [{ id: SIZE, key: 'size', name: 'size' }] });
    await call('imports/save', { products: [beige] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error).toBeNull();
    const attrPost = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/merchant/attributes'));
    expect(attrPost).toHaveLength(1);
    expect(attrPost[0].body).toMatchObject({ key: 'color', is_color: true, name: { en: 'Color', ar: 'اللون' } });
    // Beige is an option of the new colour attribute (70) with Riya's colour code — never of the size attribute.
    expect(created.find((o) => o.name.en === 'Beige')).toMatchObject({ attribute_id: 70, name: { en: 'Beige', ar: 'بيج' }, hex_code: '#e1cbbd' });
    expect(created.filter((o) => o.attribute_id === SIZE).map((o) => o.name.en)).toEqual(['S', 'M', 'L', 'XL']);
    const body = variantsBody(calls);
    expect(body.map((v) => v.attributes.map((a: any) => a.attribute_id))).toEqual(Array(4).fill([70, SIZE]));
  });

  it('re-send removes left-over variants of an earlier wrong send (only ones this extension made)', async () => {
    const withAttr = (id: number, sku: string) => ({ id, sku, is_default: false, attributes: [{ attribute_id: SIZE, option_id: 1 }] });
    const { call, calls } = server({
      shopszeVariants: [
        ...['S', 'M', 'L', 'XL'].map((s, i) => withAttr(500 + i, `${SKU}-${s}`)),
        withAttr(777, `${SKU}-BEIGE`), // the colour saved as one more "size"
        withAttr(888, 'MERCHANT-OWN'), // made by the merchant in Shopsze → kept
        { ...withAttr(999, `${SKU}-OLD`), deleted_at: '2026-01-01' }, // already deleted → DELETE would restore it
      ],
    });
    await call('imports/save', { products: [beige] });
    await call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    await call('imports/sync', { skus: [SKU] }); // first send creates the product
    calls.length = 0;
    const r = await call('imports/sync', { skus: [SKU] }); // send again
    expect(r.data[SKU].sync.error).toBeNull();
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => new URL(c.url).pathname)).toEqual(['/api/merchant/product-variants/777']);
    expect(calls.filter((c) => c.method === 'PUT' && /product-variants\/50\d$/.test(c.url))).toHaveLength(4);
    expect(Object.values(r.data[SKU].sync.variantIds)).not.toContain(777);
  });

  it('option list: deleted options and options of another attribute are ignored', async () => {
    const { fetch } = fakeFetch([
      {
        method: 'GET',
        match: /attribute-options/,
        respond: () =>
          ok({
            items: [
              { id: 1, attribute_id: SIZE, name: 'S' },
              { id: 2, attribute_id: SIZE, name: 'Old', deleted_at: '2026-01-01' },
              { id: 3, attribute_id: COLOR, name: 'Navy Blue' },
            ],
            meta: { lastPage: 1 },
          }),
      },
    ]);
    const opts = await loadAttributeOptions(makeClient(fetch), SIZE);
    expect(opts.map((o) => o.id)).toEqual([1]);
  });
});
