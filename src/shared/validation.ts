/**
 * Client-side validation that mirrors the Shopsze backend rules (MerchantProductStoreRequest,
 * UpdateProductPriceRequest, UpdateProductInventoryRequest, FileUploadRequest) and the dashboard's
 * publish rule. Pure: no Vue / i18n. `field` uses API keys (`name.en`, `variants.0.price`) so client
 * issues land on the same inputs as server 422 errors.
 */
import type { I18n, InventoryForm, MediaItem, PriceForm, ProductDetailsForm } from './api/products';

export type IssueSection = 'images' | 'details' | 'price' | 'inventory' | 'variants' | 'publish';
export type IssueCode =
  | 'required'
  | 'maxLength'
  | 'number'
  | 'min0'
  | 'positive'
  | 'integer'
  | 'compareAtGt'
  | 'compareAtGte'
  | 'minItems'
  | 'fileType'
  | 'fileSize'
  | 'imageDims'
  | 'duplicate';

export interface Issue {
  section: IssueSection;
  field: string;
  code: IssueCode;
  params?: Record<string, string | number>;
}

export const MAX_STRING = 255;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const IMAGE_MAX_MB = 5;
export const IMAGE_MIN_PX = 200;
export const IMAGE_MAX_PX = 2048;
export const DIMENSION_KEYS = ['weight', 'length', 'width', 'height'] as const;
const LANGS = ['en', 'ar'] as const;

/** Empty after removing tags, `&nbsp;` and whitespace (rich-text editors leave `<p>&nbsp;</p>`). */
export function isBlankHtml(s: string | null | undefined): boolean {
  if (!s) return true;
  return (
    s
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;|&#160;| /gi, '')
      .trim() === ''
  );
}

const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** null/undefined/'' → no issue (nullable); otherwise must be a finite number. */
function numberIssues(
  section: IssueSection,
  field: string,
  v: unknown,
  opts: { required?: boolean; integer?: boolean; positive?: boolean } = {},
): Issue[] {
  if (isBlank(v)) return opts.required ? [{ section, field, code: 'required' }] : [];
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return [{ section, field, code: 'number' }];
  if (opts.integer && !Number.isInteger(n)) return [{ section, field, code: 'integer' }];
  if (n < 0) return [{ section, field, code: 'min0' }];
  if (opts.positive && n <= 0) return [{ section, field, code: 'positive' }];
  return [];
}

function maxLen(section: IssueSection, field: string, v: string | null | undefined, max = MAX_STRING): Issue[] {
  return v && v.length > max ? [{ section, field, code: 'maxLength', params: { max } }] : [];
}

function i18nIssues(section: IssueSection, base: string, v: I18n | undefined, opts: { required: boolean; html?: boolean; max?: number }): Issue[] {
  const out: Issue[] = [];
  for (const l of LANGS) {
    const s = v?.[l] ?? '';
    const blank = opts.html ? isBlankHtml(s) : s.trim() === '';
    if (opts.required && blank) out.push({ section, field: `${base}.${l}`, code: 'required' });
    else if (opts.max) out.push(...maxLen(section, `${base}.${l}`, s, opts.max));
  }
  return out;
}

/** Product details (name, description, categories, media). `create`: description is required on create. */
export function validateDetails(
  d: Pick<ProductDetailsForm, 'name' | 'description' | 'category_ids'> & { media: Pick<MediaItem, 'file_path'>[] },
  opts: { create: boolean },
): Issue[] {
  return [
    ...i18nIssues('details', 'name', d.name, { required: true, max: MAX_STRING }),
    ...i18nIssues('details', 'description', d.description, { required: opts.create, html: true }),
    ...(d.category_ids.length < 1 ? [{ section: 'details' as const, field: 'category_ids', code: 'minItems' as const, params: { min: 1 } }] : []),
    ...validateMedia(d.media),
  ];
}

const VIDEO_EXT = /\.(mp4|webm|mov|m4v|avi)(\?|$)/i;

/** At least one media item; the first one must be an image. */
export function validateMedia(media: Pick<MediaItem, 'file_path'>[]): Issue[] {
  if (media.length < 1) return [{ section: 'details', field: 'media', code: 'minItems', params: { min: 1 } }];
  if (VIDEO_EXT.test(media[0].file_path)) return [{ section: 'details', field: 'media.0', code: 'fileType', params: { types: 'JPG, PNG, WEBP' } }];
  return [];
}

/**
 * PUT /price: price required numeric >= 0; compare_at_price nullable >= 0 and
 * > price for simple products (gt), >= price otherwise (gte).
 */
export function validatePrice(p: PriceForm, opts: { simple: boolean }): Issue[] {
  const out = numberIssues('price', 'price', p.price, { required: true });
  const cmp = numberIssues('price', 'compare_at_price', p.compare_at_price);
  out.push(...cmp);
  if (!out.length && !isBlank(p.compare_at_price) && p.price !== null) {
    const c = Number(p.compare_at_price);
    if (opts.simple ? c <= p.price : c < p.price) {
      out.push({ section: 'price', field: 'compare_at_price', code: opts.simple ? 'compareAtGt' : 'compareAtGte', params: { price: p.price } });
    }
  }
  return out;
}

/** PUT /inventory: strings max 255; stock / low-stock integers >= 0; dimensions >= 0. */
export function validateInventory(
  inv: Partial<Pick<InventoryForm, 'sku' | 'barcode' | 'manufacturer_code' | 'total_stock' | 'show_low_stock' | 'weight' | 'length' | 'width' | 'height'>>,
): Issue[] {
  return [
    ...maxLen('inventory', 'sku', inv.sku),
    ...maxLen('inventory', 'barcode', inv.barcode),
    ...maxLen('inventory', 'manufacturer_code', inv.manufacturer_code),
    ...numberIssues('inventory', 'total_stock', inv.total_stock, { integer: true }),
    ...numberIssues('inventory', 'show_low_stock', inv.show_low_stock, { integer: true }),
    ...DIMENSION_KEYS.flatMap((k) => numberIssues('inventory', k, inv[k])),
  ];
}

/**
 * Dashboard isPublishReady: a price (0 is allowed) and — for simple products — weight, length,
 * width and height all > 0. Products with variants carry prices per variant.
 */
export function validatePublish(p: {
  price: number | null;
  hasVariants: boolean;
  inventory: Pick<InventoryForm, 'weight' | 'length' | 'width' | 'height'>;
}): Issue[] {
  if (p.hasVariants) return [];
  const out: Issue[] = isBlank(p.price) ? [{ section: 'publish', field: 'price', code: 'required' }] : [];
  for (const k of DIMENSION_KEYS) {
    const v = p.inventory[k];
    const n = isBlank(v) ? NaN : Number(v);
    if (!(n > 0)) out.push({ section: 'publish', field: k, code: isBlank(v) ? 'required' : 'positive' });
  }
  return out;
}

export interface VariantCheck {
  name: I18n;
  sku: string;
  /** undefined = resolved later (e.g. first warehouse); null = missing. */
  warehouseId?: number | null;
  price: number | null;
  salePrice: number | null;
  quantity: number | null;
  attributeCount: number;
}

/** Variant rows: name, unique SKU (case-insensitive), warehouse, prices, quantity, attributes. */
export function validateVariants(rows: VariantCheck[]): Issue[] {
  const out: Issue[] = [];
  const seen = new Map<string, number>();
  rows.forEach((r, i) => {
    const f = (k: string) => `variants.${i}.${k}`;
    out.push(...i18nIssues('variants', f('name'), r.name, { required: true, max: MAX_STRING }));
    out.push(...maxLen('variants', f('sku'), r.sku));
    const key = (r.sku ?? '').trim().toUpperCase();
    if (key) {
      const prev = seen.get(key);
      if (prev !== undefined) out.push({ section: 'variants', field: f('sku'), code: 'duplicate', params: { other: `variants.${prev}.sku` } });
      else seen.set(key, i);
    }
    if (r.warehouseId === null) out.push({ section: 'variants', field: f('warehouse_id'), code: 'required' });
    out.push(...numberIssues('variants', f('price'), r.price, { required: true }));
    out.push(...numberIssues('variants', f('sale_price'), r.salePrice));
    out.push(...numberIssues('variants', f('quantity'), r.quantity, { integer: true }));
    if (r.attributeCount < 1) out.push({ section: 'variants', field: f('attributes'), code: 'minItems', params: { min: 1 } });
  });
  return out;
}

/** FileUploadRequest (context product): jpeg/png/webp, <= 5 MB, 200–2048 px per side when known. */
export function validateImageFile(f: { type: string; size: number; width?: number | null; height?: number | null }, field = 'file'): Issue[] {
  const out: Issue[] = [];
  if (!(IMAGE_TYPES as readonly string[]).includes(f.type)) out.push({ section: 'images', field, code: 'fileType', params: { types: 'JPG, PNG, WEBP' } });
  if (f.size > IMAGE_MAX_MB * 1024 * 1024) out.push({ section: 'images', field, code: 'fileSize', params: { mb: IMAGE_MAX_MB } });
  const dims = [f.width, f.height].filter((v): v is number => typeof v === 'number');
  if (dims.some((v) => v < IMAGE_MIN_PX || v > IMAGE_MAX_PX)) {
    out.push({ section: 'images', field, code: 'imageDims', params: { min: IMAGE_MIN_PX, max: IMAGE_MAX_PX } });
  }
  return out;
}

/** Drops repeated field+code pairs (e.g. price required by both the price and publish rules). */
export function dedupeIssues(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = `${i.field}|${i.code}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Issues for one field (exact key or nested, e.g. `name` matches `name.en`). */
export function issuesFor(issues: Issue[], field: string): Issue[] {
  return issues.filter((i) => i.field === field || i.field.startsWith(field + '.'));
}

/** Plain English text for non-UI contexts (background sync error messages). */
export function issueText(i: Issue): string {
  const p = i.params ?? {};
  const msg: Record<IssueCode, string> = {
    required: 'is required',
    maxLength: `must be at most ${p.max} characters`,
    number: 'must be a number',
    min0: 'must be 0 or more',
    positive: 'must be greater than 0',
    integer: 'must be a whole number',
    compareAtGt: 'must be greater than the price',
    compareAtGte: 'must be greater than or equal to the price',
    minItems: `needs at least ${p.min}`,
    fileType: `must be ${p.types}`,
    fileSize: `must be ${p.mb} MB or smaller`,
    imageDims: `must be ${p.min}–${p.max} px on each side`,
    duplicate: `is the same as ${p.other}`,
  };
  return msg[i.code];
}

/** `{field: [message]}`, the same shape as server 422 field errors. */
export function issuesToFieldErrors(issues: Issue[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const i of issues) (out[i.field] ??= []).push(issueText(i));
  return out;
}
