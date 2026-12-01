import { describe, it, expect } from 'vitest';
import {
  dedupeIssues,
  isBlankHtml,
  issuesToFieldErrors,
  validateDetails,
  validateImageFile,
  validateInventory,
  validateMedia,
  validatePrice,
  validatePublish,
  validateVariants,
  type Issue,
} from '../src/shared/validation';
import { preflightImport, newSyncState, type ImportRecord } from '../src/shared/riya/sync';

const codes = (issues: Issue[]) => issues.map((i) => `${i.field}:${i.code}`);
const okDetails = () => ({
  name: { en: 'Shirt', ar: 'قميص' },
  description: { en: '<p>Nice</p>', ar: '<p>جميل</p>' },
  category_ids: [1],
  media: [{ file_path: 'product/a.webp' }],
});
const dims = { weight: 1, length: 2, width: 3, height: 4 };

describe('validation: details', () => {
  it('valid details have no issues', () => {
    expect(validateDetails(okDetails(), { create: true })).toEqual([]);
  });

  it('name.en / name.ar required and max 255', () => {
    const d = { ...okDetails(), name: { en: '  ', ar: 'x'.repeat(256) } };
    expect(codes(validateDetails(d, { create: false }))).toEqual(['name.en:required', 'name.ar:maxLength']);
    expect(validateDetails(d, { create: false })[1].params).toEqual({ max: 255 });
  });

  it('description required on create only; <p>&nbsp;</p> counts as empty', () => {
    const d = { ...okDetails(), description: { en: '<p>&nbsp;</p>', ar: '' } };
    expect(codes(validateDetails(d, { create: true }))).toEqual(['description.en:required', 'description.ar:required']);
    expect(validateDetails(d, { create: false })).toEqual([]);
    expect(isBlankHtml('<p>&nbsp;</p>')).toBe(true);
    expect(isBlankHtml('<p>a</p>')).toBe(false);
  });

  it('category_ids min 1', () => {
    const issues = validateDetails({ ...okDetails(), category_ids: [] }, { create: true });
    expect(issues).toEqual([{ section: 'details', field: 'category_ids', code: 'minItems', params: { min: 1 } }]);
  });

  it('media min 1 and the first item must be an image', () => {
    expect(codes(validateMedia([]))).toEqual(['media:minItems']);
    expect(codes(validateMedia([{ file_path: 'product/v.mp4' }, { file_path: 'product/a.png' }]))).toEqual(['media.0:fileType']);
    expect(validateMedia([{ file_path: 'product/a.png' }, { file_path: 'product/v.mp4' }])).toEqual([]);
  });
});

describe('validation: price', () => {
  it('price required, numeric, >= 0 (0 allowed)', () => {
    expect(codes(validatePrice({ price: null, compare_at_price: null }, { simple: true }))).toEqual(['price:required']);
    expect(codes(validatePrice({ price: NaN, compare_at_price: null }, { simple: true }))).toEqual(['price:number']);
    expect(codes(validatePrice({ price: -1, compare_at_price: null }, { simple: true }))).toEqual(['price:min0']);
    expect(validatePrice({ price: 0, compare_at_price: null }, { simple: true })).toEqual([]);
  });

  it('compare_at_price nullable, >= 0', () => {
    expect(codes(validatePrice({ price: 5, compare_at_price: -2 }, { simple: true }))).toEqual(['compare_at_price:min0']);
  });

  it('compare_at_price > price for simple products (gt)', () => {
    expect(codes(validatePrice({ price: 10, compare_at_price: 10 }, { simple: true }))).toEqual(['compare_at_price:compareAtGt']);
    expect(validatePrice({ price: 10, compare_at_price: 11 }, { simple: true })).toEqual([]);
  });

  it('compare_at_price >= price otherwise (gte)', () => {
    expect(validatePrice({ price: 10, compare_at_price: 10 }, { simple: false })).toEqual([]);
    expect(codes(validatePrice({ price: 10, compare_at_price: 9 }, { simple: false }))).toEqual(['compare_at_price:compareAtGte']);
  });
});

describe('validation: inventory', () => {
  it('total_stock and show_low_stock: integer >= 0', () => {
    expect(codes(validateInventory({ total_stock: 1.5, show_low_stock: -1 }))).toEqual(['total_stock:integer', 'show_low_stock:min0']);
    expect(validateInventory({ total_stock: 0, show_low_stock: null })).toEqual([]);
  });

  it('dimensions >= 0', () => {
    expect(codes(validateInventory({ weight: -0.1, length: 0, width: null, height: 2 }))).toEqual(['weight:min0']);
  });

  it('sku / barcode / manufacturer_code max 255', () => {
    const long = 'x'.repeat(256);
    expect(codes(validateInventory({ sku: long, barcode: long, manufacturer_code: long }))).toEqual([
      'sku:maxLength',
      'barcode:maxLength',
      'manufacturer_code:maxLength',
    ]);
  });
});

describe('validation: publish', () => {
  it('simple product needs a price (0 ok) and all four dimensions > 0', () => {
    expect(validatePublish({ price: 0, hasVariants: false, inventory: dims })).toEqual([]);
    expect(codes(validatePublish({ price: null, hasVariants: false, inventory: { ...dims, height: 0, width: null } }))).toEqual([
      'price:required',
      'width:required',
      'height:positive',
    ]);
  });

  it('products with variants are not blocked', () => {
    expect(validatePublish({ price: null, hasVariants: true, inventory: { weight: null, length: null, width: null, height: null } })).toEqual([]);
  });
});

describe('validation: variants', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    name: { en: 'S', ar: 'ص' },
    sku: 'A-S',
    warehouseId: 1,
    price: 10,
    salePrice: 8,
    quantity: 2,
    attributeCount: 1,
    ...over,
  });

  it('valid rows pass', () => {
    expect(validateVariants([row(), row({ sku: 'A-M' })])).toEqual([]);
  });

  it('name required per language and max 255', () => {
    expect(codes(validateVariants([row({ name: { en: '', ar: 'x'.repeat(256) } })]))).toEqual(['variants.0.name.en:required', 'variants.0.name.ar:maxLength']);
  });

  it('sku max 255 and unique within the product (case-insensitive)', () => {
    const issues = validateVariants([row({ sku: 'a-s' }), row({ sku: 'A-S' }), row({ sku: 'x'.repeat(256) })]);
    expect(codes(issues)).toEqual(['variants.1.sku:duplicate', 'variants.2.sku:maxLength']);
    expect(issues[0].params).toEqual({ other: 'variants.0.sku' });
  });

  it('warehouse required, price required >= 0, sale_price >= 0, quantity integer >= 0, one attribute', () => {
    const issues = validateVariants([row({ warehouseId: null, price: null, salePrice: -1, quantity: 1.5, attributeCount: 0 })]);
    expect(codes(issues)).toEqual([
      'variants.0.warehouse_id:required',
      'variants.0.price:required',
      'variants.0.sale_price:min0',
      'variants.0.quantity:integer',
      'variants.0.attributes:minItems',
    ]);
    expect(codes(validateVariants([row({ price: -1 })]))).toEqual(['variants.0.price:min0']);
  });
});

describe('validation: images', () => {
  it('jpeg/png/webp only', () => {
    expect(validateImageFile({ type: 'image/png', size: 1000 })).toEqual([]);
    expect(codes(validateImageFile({ type: 'image/gif', size: 1000 }))).toEqual(['file:fileType']);
  });

  it('max 5 MB', () => {
    expect(codes(validateImageFile({ type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }))).toEqual(['file:fileSize']);
    expect(validateImageFile({ type: 'image/jpeg', size: 5 * 1024 * 1024 })).toEqual([]);
  });

  it('200–2048 px per side when dimensions are known', () => {
    expect(codes(validateImageFile({ type: 'image/webp', size: 1, width: 199, height: 500 }))).toEqual(['file:imageDims']);
    expect(codes(validateImageFile({ type: 'image/webp', size: 1, width: 500, height: 2049 }))).toEqual(['file:imageDims']);
    expect(validateImageFile({ type: 'image/webp', size: 1, width: 200, height: 2048 })).toEqual([]);
    expect(validateImageFile({ type: 'image/webp', size: 1, width: null, height: null })).toEqual([]);
  });
});

describe('validation: helpers', () => {
  it('dedupes field+code and builds 422-shaped field errors', () => {
    const issues = dedupeIssues([
      { section: 'price', field: 'price', code: 'required' },
      { section: 'publish', field: 'price', code: 'required' },
    ]);
    expect(issues).toHaveLength(1);
    expect(issuesToFieldErrors(issues)).toEqual({ price: ['is required'] });
  });
});

describe('preflightImport', () => {
  const rec = (over: Partial<ImportRecord['product']> = {}, extra: Partial<ImportRecord> = {}): ImportRecord => ({
    product: {
      sku: 'SKU1',
      url: 'https://riya/p',
      name: { en: 'Shirt', ar: 'قميص' },
      description: { en: '<p>d</p>', ar: '<p>و</p>' },
      price: 10,
      compareAtPrice: 10, // repeated price: dropped by the price step, never an error
      currency: 'SAR',
      totalStock: 3,
      images: ['https://img/a.webp'],
      barcode: null,
      sizes: [],
      scrapedAt: '2026-01-01',
      completeness: 'full',
      ...over,
    } as any,
    sync: newSyncState(),
    ...extra,
  });
  const settings = { categoryIds: [1], status: 'draft' as const };

  it('passes a complete product (compare-at <= price is not flagged)', () => {
    expect(preflightImport(rec(), settings)).toEqual([]);
  });

  it('flags missing category, images and price on create', () => {
    const issues = preflightImport(rec({ images: [], price: null }), { ...settings, categoryIds: [] });
    expect(codes(issues)).toEqual(['category_ids:minItems', 'media:minItems', 'price:required']);
  });

  it('update does not need categories or images', () => {
    const r = rec({ images: [] }, { sync: { ...newSyncState(), shopszeId: 5 } });
    expect(preflightImport(r, { ...settings, categoryIds: [] })).toEqual([]);
  });

  it('flags negative edited stock and dimensions', () => {
    const r = rec({}, { edits: { totalStock: -2 }, assign: { dimensions: { weight: -1, length: null, width: null, height: null } } });
    expect(codes(preflightImport(r, settings))).toEqual(['total_stock:min0', 'weight:min0']);
  });
});
