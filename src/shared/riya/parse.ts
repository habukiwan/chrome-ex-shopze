import { unflatten } from './devalue';
import type { I18n } from '../api/products';

/** A product grabbed from Riya. `sku` is the unique key. */
export interface ScrapedProduct {
  sku: string;
  riyaId: number | null;
  slug: string;
  url: string;
  name: I18n;
  /** HTML from Riya, both languages. Empty when only grabbed from a listing card. */
  description: I18n;
  price: number | null;
  compareAtPrice: number | null;
  currency: string;
  images: string[];
  barcode: string | null;
  totalStock: number | null;
  brand: I18n | null;
  categoryPath: I18n[];
  /** Riya colour of this product page (Riya shows each colour as its own product). */
  color?: { name: I18n; hex: string | null } | null;
  /** Every Riya colour of the page (usually one). Variants = colours × sizes, like the dashboard's Generate. */
  colors?: { name: I18n; hex: string | null; stock: number | null; barcode: string | null }[];
  /** Riya sizes with their own stock and barcode → Shopsze variants (alternative product). */
  sizes?: { name: I18n; stock: number | null; barcode: string | null }[];
  /** 'product' = full data from a product page; 'listing' = card only (no description/barcode/stock). */
  completeness: 'product' | 'listing';
  scrapedAt: string;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
}

function i18nFromNamePair(o: any, base: string): I18n {
  const obj = o?.[base];
  const en = str(o?.[`${base}_en`] ?? (obj && typeof obj === 'object' ? obj.en : ''));
  const ar = str(o?.[`${base}_ar`] ?? (obj && typeof obj === 'object' ? obj.ar : ''));
  return { en, ar };
}

/** Reads the Nuxt payload array out of a full HTML document string. */
export function nuxtPayloadFromHtml(html: string): unknown[] | null {
  const m = html.match(/<script[^>]*id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    const arr = JSON.parse(m[1]);
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}

function looksLikeProduct(o: any): boolean {
  return !!o && typeof o === 'object' && typeof o.sku === 'string' && o.sku.length > 0 && typeof o.slug === 'string';
}

function imageUrl(v: any): string | null {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return str(v.url ?? v.image ?? v.src) || null;
  return null;
}

/** Strips Riya's /_ipx/<modifiers>/ optimizer prefix to get the original image URL. */
export function originalImageUrl(url: string): string {
  const m = url.match(/\/_ipx\/[^/]*\/(https?:\/\/.+)$/);
  return m ? m[1] : url;
}

function stockAndBarcode(p: any): { totalStock: number | null; barcode: string | null } {
  // Same rule as the variants: inactive sizes / colours are not on the page, so not in the stock either.
  const active = (o: any) => o && o.status !== 0 && o.status !== false && o.status !== '0';
  const sizes: any[] = Array.isArray(p.sizes) ? p.sizes.filter(active) : [];
  const colors: any[] = Array.isArray(p.colors) ? p.colors.filter(active) : [];
  let barcode: string | null = null;
  const sum = (list: any[]) => {
    let total = 0;
    let found = false;
    for (const s of list) {
      const n = num(s?.pivot?.inStock);
      if (n !== null) {
        total += n;
        found = true;
      }
      if (!barcode && s?.pivot?.barcode) barcode = str(s.pivot.barcode);
    }
    return found ? total : null;
  };
  const sizeStock = sum(sizes);
  const colorStock = sum(colors);
  let totalStock: number | null = null;
  if (sizeStock !== null && sizeStock > 0) totalStock = sizeStock;
  else if (colorStock !== null && colorStock > 0) totalStock = colorStock;
  else totalStock = sizeStock ?? colorStock ?? num(p.stock) ?? num(p.quantity);
  if (!barcode && p.barcode) barcode = str(p.barcode);
  return { totalStock, barcode };
}

/** Normalizes a Riya product object (product page or listing card) into a ScrapedProduct. */
export function normalizeRiyaProduct(p: any, origin: string, completeness: 'product' | 'listing', now = new Date()): ScrapedProduct {
  const price = num(p.final_selling_price) ?? num(p.price?.current);
  const oldRaw = num(p.old_price) ?? num(p.price?.old);
  const compareAtPrice = price !== null && oldRaw !== null && round2(oldRaw) > round2(price) ? round2(oldRaw) : null;

  const images: string[] = [];
  const push = (u: string | null) => {
    if (!u) return;
    const o = originalImageUrl(u);
    if (/^https:\/\//.test(o) && !images.includes(o)) images.push(o);
  };
  push(imageUrl(p.image));
  if (Array.isArray(p.files)) for (const f of p.files) push(imageUrl(f));
  if (Array.isArray(p.images)) for (const f of p.images) push(imageUrl(f));

  const brand = p.brand && typeof p.brand === 'object' ? i18nFromNamePair(p.brand, 'name') : null;
  if (brand && !brand.en && !brand.ar && p.brand.translated_name) {
    brand.ar = str(p.brand.translated_name);
  }
  const categoryPath: I18n[] = Array.isArray(p.category_breadcrumbs)
    ? p.category_breadcrumbs.map((c: any) => i18nFromNamePair(c, 'name'))
    : p.category
      ? [{ en: str(p.category.name_en ?? p.category.name), ar: str(p.category.name_ar ?? p.category.name) }]
      : [];

  const { totalStock, barcode } = completeness === 'product' ? stockAndBarcode(p) : { totalStock: null, barcode: null };
  const slug = str(p.slug);
  const optionName = (o: any): I18n => {
    const n = o?.name && typeof o.name === 'object' ? o.name : null;
    const fb = str(o?.translated_name ?? o?.name_tr ?? (typeof o?.name === 'string' ? o.name : ''));
    return { en: str(n?.en ?? n?.or) || fb, ar: str(n?.ar) || fb };
  };
  // Only what the Riya page shows: inactive sizes / colours (status 0 / false) are not offered there.
  const shown = (o: any) => o && o.status !== 0 && o.status !== false && o.status !== '0';
  /** One entry per name (a size listed twice must not become two variants). */
  const uniqueByName = <T extends { name: I18n }>(list: T[]): T[] => {
    const seen = new Set<string>();
    return list.filter((x) => {
      const k = `${x.name.en}|${x.name.ar}`.trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const colors: any[] = completeness === 'product' && Array.isArray(p.colors) ? p.colors.filter(shown) : [];
  type Opt = { name: I18n; stock: number | null; barcode: string | null };
  const sizes: Opt[] =
    completeness === 'product' && Array.isArray(p.sizes)
      ? uniqueByName<Opt>(
          (p.sizes as any[])
            .filter(shown)
            .map((s: any): Opt => ({ name: optionName(s), stock: num(s?.pivot?.inStock), barcode: s?.pivot?.barcode ? str(s.pivot.barcode) : null }))
            .filter((s) => s.name.en || s.name.ar),
        )
      : [];
  const sizeStocks = sizes.map((x) => x.stock).filter((n): n is number => n !== null);
  const sizeTotal = sizeStocks.length ? sizeStocks.reduce((a, b) => a + b, 0) : null;
  return {
    sku: str(p.sku).trim(),
    riyaId: num(p.id),
    slug,
    url: `${origin}/ar/product/${slug}`,
    name: i18nFromNamePair(p, 'name'),
    description: completeness === 'product' ? i18nFromNamePair(p, 'desc') : { en: '', ar: '' },
    price: price === null ? null : round2(price),
    compareAtPrice,
    currency: str(p.price?.currency) || 'SAR',
    images,
    barcode,
    // Sum of the sizes the page offers (deduplicated); otherwise the product-level number.
    totalStock: sizeTotal !== null && sizeTotal > 0 ? sizeTotal : totalStock,
    brand: brand && (brand.en || brand.ar) ? brand : null,
    categoryPath,
    color: colors.length === 1 ? { name: optionName(colors[0]), hex: colors[0]?.color_code ? str(colors[0].color_code) : null } : null,
    colors: uniqueByName(
      colors.map((c: any) => ({
        name: optionName(c),
        hex: c?.color_code ? str(c.color_code) : null,
        stock: num(c?.pivot?.inStock),
        barcode: c?.pivot?.barcode ? str(c.pivot.barcode) : null,
      })),
    ).filter((c) => c.name.en || c.name.ar),
    sizes,
    completeness,
    scrapedAt: now.toISOString(),
  };
}

export interface PageScrape {
  kind: 'product' | 'listing' | 'none';
  /** Main product on a product page. */
  product: ScrapedProduct | null;
  /** Product cards on a listing page. */
  cards: ScrapedProduct[];
  pagination: { page: number; lastPage: number } | null;
}

/** Scrapes a Riya page from its decoded Nuxt payload. */
export function scrapeNuxtPayload(payload: unknown[], origin: string, now = new Date()): PageScrape {
  const root: any = unflatten(payload);
  const data: Record<string, any> = root?.data && typeof root.data === 'object' ? root.data : {};
  const entries = Object.values(data).filter((v) => v && typeof v === 'object');

  for (const e of entries) {
    if (looksLikeProduct(e.product)) {
      return { kind: 'product', product: normalizeRiyaProduct(e.product, origin, 'product', now), cards: [], pagination: null };
    }
  }
  for (const e of entries) {
    if (Array.isArray(e.products) && e.products.some(looksLikeProduct)) {
      const cards = e.products.filter(looksLikeProduct).map((p: any) => normalizeRiyaProduct(p, origin, 'listing', now));
      const pg = e.pagination;
      const pagination = pg ? { page: Number(pg.current_page ?? 1), lastPage: Number(pg.last_page ?? 1) } : null;
      return { kind: 'listing', product: null, cards, pagination };
    }
  }
  return { kind: 'none', product: null, cards: [], pagination: null };
}

export function scrapeHtml(html: string, origin: string, now = new Date()): PageScrape {
  const payload = nuxtPayloadFromHtml(html);
  if (!payload) return { kind: 'none', product: null, cards: [], pagination: null };
  return scrapeNuxtPayload(payload, origin, now);
}

/** Merges a fresh scrape into a previously stored one, never downgrading product-page data with card data. */
export function mergeScraped(prev: ScrapedProduct | undefined, next: ScrapedProduct): ScrapedProduct {
  if (!prev) return next;
  if (next.completeness === 'listing' && prev.completeness === 'product') {
    return { ...prev, sizes: prev.sizes, color: prev.color, colors: prev.colors, name: next.name.en || next.name.ar ? next.name : prev.name, price: next.price ?? prev.price, compareAtPrice: next.compareAtPrice, scrapedAt: next.scrapedAt };
  }
  return next;
}

/** Plain text from HTML (for short descriptions). Works without a DOM. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
