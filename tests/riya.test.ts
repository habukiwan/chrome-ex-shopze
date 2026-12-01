import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scrapeHtml, originalImageUrl, htmlToText, mergeScraped } from '../src/shared/riya/parse';
import { unflatten } from '../src/shared/riya/devalue';

const ORIGIN = 'https://uat-new.riya.com.sa';
const productHtml = readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8');
const listingHtml = readFileSync(resolve(__dirname, 'fixtures/riya-listing.html'), 'utf8');

describe('devalue unflatten', () => {
  it('resolves references, wrappers and specials', () => {
    const payload = [['Reactive', 1], { a: 2, b: 3, c: -1 }, 'x', [4, 4], ['Date', '2020-01-01T00:00:00.000Z']];
    const v: any = unflatten(payload);
    expect(v.a).toBe('x');
    expect(v.b).toHaveLength(2);
    expect(v.b[0]).toBeInstanceOf(Date);
    expect(v.c).toBeUndefined();
  });
});

describe('Riya product page', () => {
  const page = scrapeHtml(productHtml, ORIGIN);

  it('finds the main product keyed by SKU', () => {
    expect(page.kind).toBe('product');
    const p = page.product!;
    expect(p.sku).toBe('BY-88449154');
    expect(p.completeness).toBe('product');
    expect(p.url).toBe(`${ORIGIN}/ar/product/fume-genis-yaka-fittili-basic-kadin-t-shirt-mg2293`);
  });

  it('reads both languages of title and description', () => {
    const p = page.product!;
    expect(p.name.en).toBe("Women's Wide Neck Fitted Basic Cotton Polyester T-shirt");
    expect(p.name.ar).toBe('تيشيرت نسائي أساسي بياقة واسعة محدد القصة قطن بوليستر');
    expect(p.description.en).toContain("Women's wide neck fitted basic tee");
    expect(p.description.ar).toContain('راحة وأناقة للعيد والصيف');
  });

  it('reads price, compare-at price, images, barcode and stock', () => {
    const p = page.product!;
    expect(p.price).toBe(60.23);
    expect(p.compareAtPrice).toBe(80.31);
    expect(p.images.length).toBeGreaterThanOrEqual(1);
    expect(p.images[0]).toMatch(/^https:\/\/.+\.webp$/);
    expect(new Set(p.images).size).toBe(p.images.length);
    expect(p.barcode).toBe('8682958621166');
    expect(p.totalStock).toBeGreaterThan(0);
    expect(p.brand?.ar).toBeTruthy();
  });
});

describe('Riya listing page', () => {
  const page = scrapeHtml(listingHtml, ORIGIN);
  it('returns cards with SKU, names, prices and images', () => {
    expect(page.kind).toBe('listing');
    expect(page.cards.length).toBeGreaterThan(10);
    for (const c of page.cards) {
      expect(c.sku).toMatch(/^BY-/);
      expect(c.completeness).toBe('listing');
      expect(c.url).toMatch(/\/ar\/product\//);
    }
    const first = page.cards[0];
    expect(first.name.en && first.name.ar).toBeTruthy();
    expect(first.price).not.toBeNull();
    expect(page.pagination?.lastPage).toBeGreaterThan(1);
  });
});

describe('helpers', () => {
  it('strips the _ipx optimizer prefix', () => {
    expect(originalImageUrl('/_ipx/f_webp/https://cdn.example/a.webp')).toBe('https://cdn.example/a.webp');
    expect(originalImageUrl('https://cdn.example/a.webp')).toBe('https://cdn.example/a.webp');
  });
  it('htmlToText', () => {
    expect(htmlToText('<p><strong>A &amp; B</strong></p><p>C</p>')).toBe('A & B\nC');
  });
  it('a listing card never overwrites full product-page data', () => {
    const full = scrapeHtml(productHtml, ORIGIN).product!;
    const card = { ...full, completeness: 'listing' as const, description: { en: '', ar: '' }, price: 50, barcode: null };
    const merged = mergeScraped(full, card);
    expect(merged.completeness).toBe('product');
    expect(merged.description.en).toBe(full.description.en);
    expect(merged.barcode).toBe(full.barcode);
    expect(merged.price).toBe(50);
  });
});
