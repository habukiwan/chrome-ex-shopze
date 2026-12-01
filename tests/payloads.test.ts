import { describe, it, expect } from 'vitest';
import {
  buildCreatePayload,
  buildInventoryPayload,
  buildPricePayload,
  buildUpdatePayload,
  detailsFromProduct,
  inventoryFromProduct,
  emptyDetails,
  emptyInventory,
  hasVariants,
  publishBlockers,
  relativeFilePath,
  loadLookup,
  loadProduct,
  mergeLanguages,
  needsSecondLanguage,
} from '../src/shared/api/products';
import { fakeFetch, makeClient, ok } from './helpers';

const details = () => ({
  ...emptyDetails(),
  name: { en: 'Tee', ar: 'تيشيرت' },
  short_description: { en: 's', ar: 'ق' },
  description: { en: '<p>d</p>', ar: '<p>و</p>' },
  category_ids: [4],
  media: [
    { file_path: 'product/b.webp', is_default: false, sort_order: 5, url: 'https://x/b' },
    { file_path: 'product/a.webp', is_default: false, sort_order: 9 },
  ],
});

describe('create payload', () => {
  it('matches the documented body and normalizes media', () => {
    expect(buildCreatePayload(details())).toEqual({
      name: { en: 'Tee', ar: 'تيشيرت' },
      short_description: { en: 's', ar: 'ق' },
      description: { en: '<p>d</p>', ar: '<p>و</p>' },
      category_ids: [4],
      collection_ids: [],
      media: [
        { file_path: 'product/b.webp', is_default: true, sort_order: 0 },
        { file_path: 'product/a.webp', is_default: false, sort_order: 1 },
      ],
      brand_id: null,
      harmonized_system_code_id: null,
      shipping_service_types: null,
      is_charity: false,
      status: 'draft',
    });
  });

  it('includes sku when given and empty shipping list becomes null', () => {
    const b = buildCreatePayload({ ...details(), sku: 'BY-1', shipping_service_types: [] });
    expect(b.sku).toBe('BY-1');
    expect(b.shipping_service_types).toBeNull();
  });
});

describe('update payload', () => {
  it('adds product_type and omits fields the API never returned', () => {
    const b = buildUpdatePayload({ ...details(), brand_id: undefined, shipping_service_types: undefined, harmonized_system_code_id: 9 });
    expect(b.product_type).toBe('physical');
    expect('brand_id' in b).toBe(false);
    expect('shipping_service_types' in b).toBe(false);
    expect(b.harmonized_system_code_id).toBe(9);
  });
});

describe('price + inventory payloads', () => {
  it('price always sends compare_at_price (null clears it, like the dashboard)', () => {
    expect(buildPricePayload({ price: 10, compare_at_price: null })).toEqual({ price: 10, compare_at_price: null });
    expect(buildPricePayload({ price: 10, compare_at_price: 12 })).toEqual({ price: 10, compare_at_price: 12 });
  });

  it('inventory sends empty numbers as null (never 0)', () => {
    const b = buildInventoryPayload({ ...emptyInventory(), sku: 'S', total_stock: '' as any, weight: null }, { hasVariants: false });
    expect(b).toMatchObject({ sku: 'S', weight: null, length: null, width: null, height: null, total_stock: null, show_low_stock: null });
    // Dashboard default: include in stock reports unless explicitly false.
    expect(b.out_of_stock_reallocate).toBe(true);
  });

  it('publish needs a price and all four dimensions > 0 (unless variants)', () => {
    const dims = { weight: 1, length: 10, width: 10, height: 2 };
    expect(publishBlockers({ price: 10, hasVariants: false, inventory: dims })).toEqual([]);
    expect(publishBlockers({ price: null, hasVariants: false, inventory: { ...dims, height: 0 } })).toEqual(['price', 'dimensions']);
    expect(publishBlockers({ price: null, hasVariants: true, inventory: { weight: null, length: null, width: null, height: null } })).toEqual([]);
  });

  it('relativeFilePath turns storage URLs into API paths', () => {
    expect(relativeFilePath('https://x.oraclecloud.com/n/ns/b/bucket-shopszev2dev/o/product/a b.webp')).toBe('o/product/a b.webp');
    expect(relativeFilePath('https://cdn.example.com/bucket-shopszev2dev/product/a.webp')).toBe('product/a.webp');
    expect(relativeFilePath('/product/a.webp')).toBe('product/a.webp');
    expect(relativeFilePath('blob:abc')).toBe('');
  });

  it('inventory drops product-level-only fields when product has variants', () => {
    const b = buildInventoryPayload({ ...emptyInventory(), out_of_stock_reallocate: true, show_low_stock: 3 }, { hasVariants: true });
    expect('out_of_stock_reallocate' in b).toBe(false);
    expect('show_low_stock' in b).toBe(false);
  });
});

describe('lookups', () => {
  it('collections are loaded with collection_type=manual and automated ones are skipped', async () => {
    const { fetch, calls } = fakeFetch([
      {
        method: 'GET',
        match: '/api/merchant/collections',
        respond: () =>
          ok({
            items: [
              { id: 1, name: { en: 'Summer', ar: 'صيف' }, collection_type: 'manual' },
              { id: 2, name: { en: 'Auto', ar: 'تلقائي' }, collection_type: 'automated' },
              { id: 3, name: { en: 'Off', ar: 'موقوف' }, collection_type: 'manual', status: false },
              { id: 4, name: { en: 'Gone', ar: 'محذوف' }, collection_type: 'manual', deleted_at: '2026-01-01' },
              { id: 5, name: { en: 'No type', ar: 'بدون' }, conditions: [] },
              { id: 6, name: { en: 'Rules, no type', ar: 'قواعد' }, conditions: [{ id: 1, field: 'product_title', operator: 'contains', value: 'x' }] },
            ],
            meta: { total: 6, count: 6, perPage: 200, page: 1, lastPage: 1 },
          }),
      },
    ]);
    const items = await loadLookup(makeClient(fetch), 'collections');
    const q = new URL(calls[0].url).searchParams;
    expect(q.get('collection_type')).toBe('manual');
    expect(q.get('status')).toBe('true');
    expect(q.get('per_page')).toBe('200');
    // Missing collection_type (not in the documented list item): no conditions = manual, conditions = automated.
    expect(items.map((i) => i.id)).toEqual([1, 5]);
  });

  it('categories load all (no status filter) but hide disabled/deleted; HS codes use "code - description"', async () => {
    const { fetch, calls } = fakeFetch([
      {
        method: 'GET',
        match: '/api/merchant/categories',
        respond: () => ok({ items: [{ id: 1, name: { en: 'A', ar: 'أ' } }, { id: 2, name: { en: 'B', ar: 'ب' }, status: false }], meta: { lastPage: 1 } }),
      },
      {
        method: 'GET',
        match: '/api/merchant/harmonized-system-codes',
        respond: () => ok({ items: [{ id: 9, code: '6109', description: { en: 'T-shirts', ar: 'قمصان' } }], meta: { lastPage: 1 } }),
      },
    ]);
    const cats = await loadLookup(makeClient(fetch), 'categories');
    expect(new URL(calls[0].url).searchParams.get('status')).toBeNull();
    expect(cats.map((c) => c.id)).toEqual([1]);
    const hs = await loadLookup(makeClient(fetch), 'hs-codes');
    expect(new URL(calls[1].url).searchParams.get('status')).toBe('true');
    expect(hs[0].label).toEqual({ en: '6109 - T-shirts', ar: '6109 - قمصان' });
  });
});

describe('loading existing products', () => {
  const raw = {
    id: 5,
    product_type: 'physical',
    name: { en: 'A', ar: 'أ' },
    short_description: null,
    description: { en: 'D', ar: 'د' },
    status: 'published',
    categories: [{ id: 1 }, { id: 2 }],
    collections: [{ id: 9 }],
    media: [
      { id: 1, file_path: 'p/2.webp', is_default: false, sort_order: 1 },
      { id: 2, file_path: 'p/1.webp', is_default: true, sort_order: 0 },
    ],
    harmonized_system_code: { id: 44 },
    is_charity: false,
    variants: [{ id: 1, values: [] }],
    variant_combinations: [],
  };

  it('keeps every existing value', () => {
    const d = detailsFromProduct(raw, mergeLanguages(raw, raw));
    expect(d.category_ids).toEqual([1, 2]);
    expect(d.collection_ids).toEqual([9]);
    expect(d.media.map((m) => m.file_path)).toEqual(['p/1.webp', 'p/2.webp']);
    expect(d.harmonized_system_code_id).toBe(44);
    expect(d.brand_id).toBeUndefined();
    expect(d.status).toBe('published');
    expect(d.short_description).toEqual({ en: '', ar: '' });
    const body = buildUpdatePayload(d);
    expect(body.category_ids).toEqual([1, 2]);
    expect(body.collection_ids).toEqual([9]);
    expect('brand_id' in body).toBe(false);
  });

  it('edit load: full media URLs become relative paths; deleted brand/categories are dropped; defaults from default variant', () => {
    const r = {
      ...raw,
      media: [{ file_path: 'https://cdn.x/bucket-shopszev2dev/product/z.webp', is_default: true, sort_order: 0 }],
      brand: { id: 3, deleted_at: '2026-01-01' },
      brand_id: 3,
      categories: [{ id: 1 }, { id: 2, deleted_at: '2026-01-01' }, { id: 6, status: false }],
      shipping_service_types: ['express', 'bogus'],
      track_inventory: 0,
      variants: [{ id: 1, is_default: true, values: [], out_of_stock_reallocate: false, show_low_stock: 4 }],
    };
    const d = detailsFromProduct(r, mergeLanguages(r, r));
    expect(d.media[0]).toMatchObject({ file_path: 'product/z.webp', url: 'https://cdn.x/bucket-shopszev2dev/product/z.webp' });
    expect(d.brand_id).toBeNull();
    expect(d.category_ids).toEqual([1]);
    expect(d.shipping_service_types).toEqual(['express']);
    const inv = inventoryFromProduct(r);
    expect(inv.track_inventory).toBe(false);
    expect(inv.out_of_stock_reallocate).toBe(false);
    expect(inv.show_low_stock).toBe(4);
  });

  it('simple products (default variant without values) are not treated as having variants', () => {
    expect(hasVariants(raw)).toBe(false);
    expect(hasVariants({ variant_combinations: [{ id: 1 }] })).toBe(true);
    expect(hasVariants({ variants: [{ values: [{ id: 3 }] }] })).toBe(true);
  });

  it('string names trigger a second load in the other language and are merged', async () => {
    const enRaw = { ...raw, name: 'Shirt', description: 'Desc' };
    const arRaw = { ...raw, name: 'قميص', description: 'وصف' };
    expect(needsSecondLanguage(enRaw)).toBe(true);
    const { fetch, calls } = fakeFetch([
      { method: 'GET', match: '/api/merchant/products/5', respond: (c) => ok(c.headers['Accept-Language'] === 'ar' ? arRaw : enRaw) },
    ]);
    const p = await loadProduct(makeClient(fetch), 5, 'en');
    expect(calls.map((c) => c.headers['Accept-Language'])).toEqual(['en', 'ar']);
    expect(p.details.name).toEqual({ en: 'Shirt', ar: 'قميص' });
    expect(p.details.description).toEqual({ en: 'Desc', ar: 'وصف' });
    expect(p.editable).toBe(true);
  });

  it('product in payload (not payload.data) and non-physical types are read-only', async () => {
    const { fetch } = fakeFetch([
      { method: 'GET', match: '/api/merchant/products/8', respond: () => ({ json: { success: true, payload: { ...raw, id: 8, product_type: 'digital' } } }) },
    ]);
    const p = await loadProduct(makeClient(fetch), 8, 'en');
    expect(p.id).toBe(8);
    expect(p.editable).toBe(false);
  });
});
