import { describe, it, expect } from 'vitest';
import { normalizeRiyaProduct } from '../src/shared/riya/parse';
import { variantRows, productKind, newSyncState } from '../src/shared/riya/sync';

const BLUE = 'أزرق'; // أزرق
const M18 = '18-24 شهر'; // 18-24 شهر
const M24 = '24-36 شهر'; // 24-36 شهر
const M4 = '4-8 شهور'; // 4-8 شهور (not offered on the page)

/** Riya product object as in __NUXT_DATA__ (kids product: one colour, two month sizes shown). */
const riya = {
  id: 1,
  sku: 'KID-1',
  slug: 'kid-1',
  name_en: 'Kids set',
  name_ar: 'Kids set',
  final_selling_price: 50,
  colors: [{ id: 5, name: { en: 'Blue', ar: BLUE }, color_code: '#7ab', status: 1, pivot: { inStock: 0 } }],
  sizes: [
    { id: 10, name: { en: M18, ar: M18 }, status: 1, pivot: { inStock: 4, barcode: 'B18' } },
    { id: 11, name: { en: M24, ar: M24 }, status: 1, pivot: { inStock: 6, barcode: 'B24' } },
    // Inactive on Riya: not shown on the page → must not become a variant.
    { id: 12, name: { en: M4, ar: M4 }, status: 0, pivot: { inStock: 9, barcode: 'B4' } },
    // Same size listed twice → one variant only.
    { id: 13, name: { en: M18, ar: M18 }, status: 1, pivot: { inStock: 4, barcode: 'B18' } },
  ],
};

describe('Riya options → exactly the variants the page shows', () => {
  const p = normalizeRiyaProduct(riya, 'https://uat-new.riya.com.sa', 'product');

  it('keeps only active, distinct sizes and colours', () => {
    expect(p.sizes!.map((s) => s.name.ar)).toEqual([M18, M24]);
    expect(p.colors!.map((c) => c.name.ar)).toEqual([BLUE]);
    // Stock counts only the sizes the page offers.
    expect(p.totalStock).toBe(10);
  });

  it('blue × (18-24, 24-36) = 2 variants, each with the colour and the size', () => {
    const rows = variantRows(p);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.name.ar)).toEqual([`${BLUE} - ${M18}`, `${BLUE} - ${M24}`]);
    expect(rows.every((r) => r.color?.ar === BLUE && r.size)).toBe(true);
    expect(rows.map((r) => r.stock)).toEqual([4, 6]);
    expect(productKind({ product: p, sync: newSyncState() })).toBe('alternative');
  });
});
