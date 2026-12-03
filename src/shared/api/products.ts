import type { ApiClient } from './client';
import { dataOf, listOf } from './client';
import type { Lang } from '../config';

export type I18n = { en: string; ar: string };
export type ProductStatus = 'draft' | 'published' | 'pending';
export const SHIPPING_SERVICE_TYPES = [
  'express',
  'sameDay',
  'fastDelivery',
  'coldDelivery',
  'heavyAndBulky',
  'electronicAndHeavy',
] as const;
export type ShippingServiceType = (typeof SHIPPING_SERVICE_TYPES)[number];

export interface MediaItem {
  file_path: string;
  is_default: boolean;
  sort_order: number;
  /** Preview only; never sent. */
  url?: string | null;
}

/** Everything the product form edits. Fields the API did not return are `undefined` and are never sent. */
export interface ProductDetailsForm {
  name: I18n;
  short_description: I18n;
  description: I18n;
  category_ids: number[];
  collection_ids: number[];
  media: MediaItem[];
  brand_id: number | null | undefined;
  harmonized_system_code_id: number | null | undefined;
  shipping_service_types: ShippingServiceType[] | null | undefined;
  is_charity: boolean;
  status: ProductStatus;
  sku?: string | null;
  /** Create only: simple auto-creates 1 variant; alternative = customer picks one of the variants. */
  inner_product_type?: 'simple' | 'alternative';
}

export interface PriceForm {
  price: number | null;
  compare_at_price: number | null;
}

export interface InventoryForm {
  sku: string;
  barcode: string;
  manufacturer_code: string;
  weight: number | null;
  length: number | null;
  width: number | null;
  height: number | null;
  total_stock: number | null;
  track_inventory: boolean;
  allow_out_of_stock_purchases: boolean;
  is_featured: boolean;
  is_new: boolean;
  out_of_stock_reallocate: boolean | null;
  show_low_stock: number | null;
}

export function emptyI18n(): I18n {
  return { en: '', ar: '' };
}

export function emptyDetails(): ProductDetailsForm {
  return {
    name: emptyI18n(),
    short_description: emptyI18n(),
    description: emptyI18n(),
    category_ids: [],
    collection_ids: [],
    media: [],
    brand_id: null,
    harmonized_system_code_id: null,
    shipping_service_types: null,
    is_charity: false,
    status: 'draft',
  };
}

export function emptyInventory(): InventoryForm {
  return {
    sku: '',
    barcode: '',
    manufacturer_code: '',
    weight: null,
    length: null,
    width: null,
    height: null,
    total_stock: null,
    track_inventory: true,
    allow_out_of_stock_purchases: false,
    is_featured: false,
    is_new: false,
    out_of_stock_reallocate: true,
    show_low_stock: null,
  };
}

/** Empty strings / NaN become null (never 0). */
export function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

function normalizeMedia(media: MediaItem[]): MediaItem[] {
  const list = media.filter((m) => m.file_path);
  // Exactly one default: the first flagged item, else the first item (dashboard: index 0).
  const flagged = list.findIndex((m) => m.is_default);
  const def = flagged < 0 ? 0 : flagged;
  return list.map((m, i) => ({
    file_path: m.file_path,
    is_default: i === def,
    sort_order: i,
  }));
}

/** Body for POST /api/merchant/products/physical. */
export function buildCreatePayload(f: ProductDetailsForm): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: { en: f.name.en, ar: f.name.ar },
    short_description: { en: f.short_description.en, ar: f.short_description.ar },
    description: { en: f.description.en, ar: f.description.ar },
    category_ids: [...f.category_ids],
    collection_ids: [...f.collection_ids],
    media: normalizeMedia(f.media),
    brand_id: f.brand_id ?? null,
    harmonized_system_code_id: f.harmonized_system_code_id ?? null,
    shipping_service_types: f.shipping_service_types && f.shipping_service_types.length ? [...f.shipping_service_types] : null,
    // Physical products are never charity (dashboard hard-codes false).
    is_charity: false,
    status: f.status,
  };
  if (f.sku) body.sku = f.sku;
  if (f.inner_product_type) body.inner_product_type = f.inner_product_type;
  return body;
}

/**
 * Body for PUT /api/merchant/products/{id}. Same as create plus product_type.
 * Fields the loaded product did not expose (undefined) are omitted so the server keeps them.
 */
export function buildUpdatePayload(f: ProductDetailsForm): Record<string, unknown> {
  const body = buildCreatePayload(f);
  body.product_type = 'physical';
  // Create is always non-charity (dashboard); an update keeps the product's current value.
  body.is_charity = !!f.is_charity;
  // The dashboard's update body has no sku / inner_product_type (set at create time, inventory owns sku).
  delete body.inner_product_type;
  delete body.sku;
  if (f.brand_id === undefined) delete body.brand_id;
  if (f.harmonized_system_code_id === undefined) delete body.harmonized_system_code_id;
  if (f.shipping_service_types === undefined) delete body.shipping_service_types;
  return body;
}

export function buildPricePayload(p: PriceForm): Record<string, unknown> {
  // Dashboard always sends compare_at_price (null clears an old discount).
  return { price: numOrNull(p.price), compare_at_price: numOrNull(p.compare_at_price) };
}

export function buildInventoryPayload(inv: InventoryForm, opts: { hasVariants: boolean }): Record<string, unknown> {
  const body: Record<string, unknown> = {
    sku: String(inv.sku ?? '').trim(),
    barcode: String(inv.barcode ?? '').trim(),
    manufacturer_code: String(inv.manufacturer_code ?? '').trim(),
    weight: numOrNull(inv.weight),
    length: numOrNull(inv.length),
    width: numOrNull(inv.width),
    height: numOrNull(inv.height),
    total_stock: numOrNull(inv.total_stock),
    track_inventory: inv.track_inventory,
    allow_out_of_stock_purchases: inv.allow_out_of_stock_purchases,
    is_featured: inv.is_featured,
    is_new: inv.is_new,
  };
  // Saved on the default variant; with variants they are edited per variant (same as merchant dashboard).
  if (!opts.hasVariants) {
    body.out_of_stock_reallocate = inv.out_of_stock_reallocate !== false;
    body.show_low_stock = numOrNull(inv.show_low_stock);
  }
  return body;
}

/** Weight, length, width and height must all be positive numbers (dashboard publish rule). */
export function hasRequiredDimensions(inv: Pick<InventoryForm, 'weight' | 'length' | 'width' | 'height'>): boolean {
  return [inv.weight, inv.length, inv.width, inv.height].every((v) => {
    const n = numOrNull(v);
    return n !== null && n > 0;
  });
}

/**
 * A physical product can be published once it has a price (or variants) and,
 * for simple products, positive weight/length/width/height.
 */
export function publishBlockers(p: { price: number | null; hasVariants: boolean; inventory: Pick<InventoryForm, 'weight' | 'length' | 'width' | 'height'> }): ('price' | 'dimensions')[] {
  const out: ('price' | 'dimensions')[] = [];
  if (!p.hasVariants && (p.price === null || p.price <= 0)) out.push('price');
  if (!p.hasVariants && !hasRequiredDimensions(p.inventory)) out.push('dimensions');
  return out;
}

/**
 * Converts a full storage URL to the relative path the API expects in media[].file_path
 * (e.g. https://…/bucket-shopszev2dev/product/a.webp → product/a.webp).
 */
export function relativeFilePath(input: unknown): string {
  const value = String(input ?? '').trim();
  if (!value || value.startsWith('blob:')) return '';
  if (/^https?:\/\//i.test(value)) {
    try {
      const path = decodeURIComponent(new URL(value).pathname);
      const m = path.match(/\/bucket-[^/]+\/(.+)$/);
      return m ? m[1] : path.replace(/^\/+/, '');
    } catch {
      return '';
    }
  }
  return value.replace(/^\/+/, '');
}

/** Soft-deleted (deleted_at set) or disabled (status === false) lookup items are not usable. */
export function isActiveItem(item: any): boolean {
  return !!item && item.status !== false && item.deleted_at == null;
}

// ---------- Loading an existing product ----------

const TRANSLATABLE = ['name', 'short_description', 'description'] as const;

function i18nFrom(v: unknown, fallbackLang: Lang): I18n | null {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    return { en: typeof o.en === 'string' ? o.en : '', ar: typeof o.ar === 'string' ? o.ar : '' };
  }
  if (typeof v === 'string') return fallbackLang === 'en' ? { en: v, ar: '' } : { en: '', ar: v };
  if (v === null || v === undefined) return emptyI18n();
  return null;
}

/** True when any translatable field came back as a plain string (needs a second load in the other language). */
export function needsSecondLanguage(raw: any): boolean {
  return TRANSLATABLE.some((k) => typeof raw?.[k] === 'string');
}

/** Merges an EN load and an AR load of the same product into bilingual fields. */
export function mergeLanguages(enRaw: any, arRaw: any): Record<(typeof TRANSLATABLE)[number], I18n> {
  const out = {} as Record<(typeof TRANSLATABLE)[number], I18n>;
  for (const k of TRANSLATABLE) {
    const a = enRaw?.[k];
    const b = arRaw?.[k];
    if (a && typeof a === 'object') out[k] = i18nFrom(a, 'en')!;
    else if (b && typeof b === 'object') out[k] = i18nFrom(b, 'ar')!;
    else out[k] = { en: typeof a === 'string' ? a : '', ar: typeof b === 'string' ? b : '' };
  }
  return out;
}

export function hasVariants(raw: any): boolean {
  const combos = Array.isArray(raw?.variant_combinations) ? raw.variant_combinations.length : 0;
  const withValues = Array.isArray(raw?.variants)
    ? raw.variants.filter((v: any) => Array.isArray(v?.values) && v.values.length > 0).length
    : 0;
  return combos > 0 || withValues > 0;
}

export function productType(raw: any): string {
  return String(raw?.product_type ?? raw?.type ?? 'physical');
}

function positiveId(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** IDs from the relation objects (active ones only), falling back to the plain id array. */
function relationIds(list: unknown, idsKey: unknown): number[] {
  const fromRelations = Array.isArray(list)
    ? list.filter(isActiveItem).map((x: any) => positiveId(x?.id)).filter((n): n is number => n !== null)
    : [];
  const fromIds = Array.isArray(idsKey) ? idsKey.map(positiveId).filter((n): n is number => n !== null) : [];
  return [...new Set(fromRelations.length ? fromRelations : fromIds)];
}

/** brand / HS code: relation object is preferred; a deleted relation means "none". undefined = not returned. */
function relationId(relation: unknown, id: unknown): number | null | undefined {
  if (relation && typeof relation === 'object') {
    if ((relation as any).deleted_at != null) return null;
    return positiveId((relation as any).id ?? id);
  }
  if (id !== undefined) return positiveId(id);
  if (relation === null) return null;
  return undefined;
}

/** Converts a loaded product (already language-merged) into form state. Keeps every existing value. */
export function detailsFromProduct(raw: any, i18n: Record<(typeof TRANSLATABLE)[number], I18n>): ProductDetailsForm {
  const hsRelation =
    raw.harmonized_system_code_data ??
    raw.harmonized_system_code_relation ??
    (raw.harmonized_system_code && typeof raw.harmonized_system_code === 'object' ? raw.harmonized_system_code : undefined);
  const hsScalar = raw.harmonized_system_code_id ?? (typeof raw.harmonized_system_code !== 'object' ? raw.harmonized_system_code : undefined);
  const media: MediaItem[] = (Array.isArray(raw.media) ? raw.media : [])
    .map((m: any, i: number) => {
      const rawPath = String(m?.file_path || m?.path || '').trim();
      const rawUrl = String(m?.url || m?.full_url || '').trim();
      return {
        file_path: relativeFilePath(rawPath || rawUrl),
        is_default: !!m?.is_default,
        sort_order: Number(m?.sort_order ?? i),
        url: rawUrl || (/^https?:\/\//.test(rawPath) ? rawPath : null),
      };
    })
    .filter((m: MediaItem) => m.file_path)
    .sort((a: MediaItem, b: MediaItem) => a.sort_order - b.sort_order);
  const status: ProductStatus = ['draft', 'published', 'pending'].includes(raw.status) ? raw.status : 'draft';
  return {
    name: i18n.name,
    short_description: i18n.short_description,
    description: i18n.description,
    category_ids: relationIds(raw.categories, raw.category_ids),
    collection_ids: relationIds(raw.collections, raw.collection_ids),
    media,
    brand_id: relationId(raw.brand, raw.brand_id),
    harmonized_system_code_id: hsRelation === undefined && hsScalar === undefined ? undefined : relationId(hsRelation ?? null, hsScalar),
    shipping_service_types:
      raw.shipping_service_types === undefined
        ? undefined
        : Array.isArray(raw.shipping_service_types)
          ? raw.shipping_service_types.filter((s: any) => (SHIPPING_SERVICE_TYPES as readonly string[]).includes(s))
          : null,
    is_charity: !!raw.is_charity,
    status,
  };
}

export function priceFromProduct(raw: any): PriceForm {
  return { price: numOrNull(raw?.price), compare_at_price: numOrNull(raw?.compare_at_price) };
}

export function inventoryFromProduct(raw: any): InventoryForm {
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  return {
    sku: s(raw?.sku),
    barcode: s(raw?.barcode),
    manufacturer_code: s(raw?.manufacturer_code),
    weight: numOrNull(raw?.weight),
    length: numOrNull(raw?.length),
    width: numOrNull(raw?.width),
    height: numOrNull(raw?.height),
    total_stock: numOrNull(raw?.total_stock),
    track_inventory: !!raw?.track_inventory,
    allow_out_of_stock_purchases: !!raw?.allow_out_of_stock_purchases,
    is_featured: !!raw?.is_featured,
    is_new: !!raw?.is_new,
    ...simpleInventorySettings(raw),
  };
}

/** out_of_stock_reallocate / show_low_stock live on the default variant; product-level values win when present. */
function simpleInventorySettings(raw: any): Pick<InventoryForm, 'out_of_stock_reallocate' | 'show_low_stock'> {
  const variant =
    raw?.default_variant ?? (Array.isArray(raw?.variants) ? raw.variants.find((v: any) => v?.is_default === true || v?.is_default === 1) : undefined);
  // Explicit null threshold means "use the store's threshold", so only fall back when absent.
  const threshold = raw?.show_low_stock !== undefined ? raw.show_low_stock : variant?.show_low_stock;
  return {
    out_of_stock_reallocate: (raw?.out_of_stock_reallocate ?? variant?.out_of_stock_reallocate) ?? true,
    show_low_stock: numOrNull(threshold),
  };
}

export interface LoadedProduct {
  id: number;
  productType: string;
  editable: boolean;
  hasVariants: boolean;
  details: ProductDetailsForm;
  price: PriceForm;
  inventory: InventoryForm;
  /** Raw variants array from the product response (ids/skus are needed to update variants). */
  rawVariants: any[];
}

/** The product may be in payload or payload.data. */
export function productFromEnvelope(env: any): any {
  const p = env?.payload;
  if (p?.data && typeof p.data === 'object' && !Array.isArray(p.data)) return p.data;
  return p ?? env;
}

// ---------- API calls ----------

export interface ProductListQuery {
  search?: string;
  status?: ProductStatus | '';
  page?: number;
  per_page?: number;
  sort_by?: 'newest' | 'oldest' | 'price_low_to_high' | 'price_high_to_low' | '';
  stock_status?: 'all' | 'in_stock' | 'out_of_stock' | 'low_stock' | '';
  min_price?: number | null;
  max_price?: number | null;
  category_id?: number | null;
}

export async function listProducts(client: ApiClient, q: ProductListQuery) {
  const env = await client.get('/api/merchant/products', { query: q as Record<string, any> });
  const out = listOf(env);
  for (const it of out.items) rememberProduct(it);
  return out;
}

// ---------- hashed product ids ----------
// The backend exposes `id` as an encrypted hashed id and `product_id` as the number. Some product requests only
// understand the hashed one: UpdateProductInventoryRequest decodes the route id with decodeHashedId() and,
// given a number, ignores nothing in its unique(sku) rule — so the product's own SKU is reported as
// "already used". Like the dashboard, every /products/{id}/... call therefore uses the hashed id.

/** numeric id → hashed id (only real hashed ids, never a number). */
const hashedIds = new Map<number, string>();
/** Products a server returned without a hashed id (servers that take numeric ids): no extra GETs for them. */
const numericOnly = new Set<number>();
/** Set once any response carried a hashed id: from then on a numeric id is never sent to /inventory. */
let serverUsesHashedIds = false;
/** Current SKU / barcode of products seen in responses (null = empty on Shopsze). */
const currentCodes = new Map<number, { sku: string | null; barcode: string | null }>();

const normCode = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s ? s.toUpperCase() : null;
};

function hashedOf(item: any): string | null {
  for (const v of [item?.id, item?.hashed_id]) {
    if (typeof v === 'string' && v.trim() && !/^\d+$/.test(v.trim())) return v.trim();
  }
  return null;
}

/** Remembers numeric id → hashed id for a ProductResource seen in any response. */
export function rememberProduct(item: any): void {
  const id = productIdOf(item);
  if (id === null) return;
  if (item && typeof item === 'object' && 'sku' in item) {
    currentCodes.set(id, { sku: normCode(item.sku), barcode: normCode(item.barcode) });
  }
  const hash = hashedOf(item);
  if (hash) {
    hashedIds.set(id, hash);
    numericOnly.delete(id);
    serverUsesHashedIds = true;
  } else if (!hashedIds.has(id)) numericOnly.add(id);
}

/** Hashed id of a product, if one is known (saved with the import so it survives worker restarts). */
export function knownHashedId(id: number | null | undefined): string | null {
  return id ? hashedIds.get(id) ?? null : null;
}

/** Restores a hashed id saved earlier (e.g. in the import's sync state). */
export function seedHashedId(id: number | null | undefined, hash: string | null | undefined): void {
  if (!id || !hash || /^\d+$/.test(hash)) return;
  hashedIds.set(id, hash);
  numericOnly.delete(id);
  serverUsesHashedIds = true;
}

/**
 * URL segment for a product: its hashed id (fetched with one GET when not known yet), else the number.
 * `strict`: the endpoint only works with the hashed id (inventory: its unique-SKU rule decodes the route id
 * as a hashed id, so a number makes the product's own SKU look "already used") → never send a number
 * to a server that uses hashed ids; fail with a clear message instead.
 */
export async function productRef(client: ApiClient, id: number, opts: { strict?: boolean } = {}): Promise<string> {
  let hash = hashedIds.get(id);
  if (!hash && !(numericOnly.has(id) && !(opts.strict && serverUsesHashedIds))) {
    rememberProduct(productFromEnvelope(await client.get(`/api/merchant/products/${id}`, { lang: 'en' })));
    hash = hashedIds.get(id);
  }
  if (!hash && opts.strict && serverUsesHashedIds) {
    throw new Error(`Shopsze did not return the hashed id of product #${id}; the inventory (SKU/stock) update needs it. Send again.`);
  }
  return encodeURIComponent(hash ?? String(id));
}

/** Test hook. */
export function forgetHashedIds(): void {
  hashedIds.clear();
  currentCodes.clear();
  numericOnly.clear();
  serverUsesHashedIds = false;
}

/**
 * Numeric product id from a ProductResource. The backend sends `id` as an encrypted hashed id (string)
 * and the numeric one as `product_id`; routes accept both. Returns null when neither is a positive integer.
 */
export function productIdOf(item: any): number | null {
  for (const v of [item?.product_id, item?.id, item?.product?.product_id, item?.product?.id]) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

/** Case-insensitive, trimmed SKU (MySQL's unique index compares case-insensitively). */
export function normSku(s: unknown): string {
  return String(s ?? '').trim().toUpperCase();
}

export interface SkuMatch {
  id: number;
  /** product = the product's own SKU; variant = one of its variants carries the SKU. */
  via: 'product' | 'variant';
  deleted: boolean;
  productType: string;
  ownSku: string;
}

/**
 * Exact SKU lookup on Shopsze (SKU is unique per store).
 * 1. GET /api/merchant/products?search= — backend LIKE on slug/sku/name, includes soft-deleted, max 100/page → page through.
 * 2. GET /api/merchant/variants?search= — the product search never looks at variant SKUs.
 */
export async function findProductBySku(client: ApiClient, sku: string, maxPages = 10): Promise<SkuMatch | null> {
  const want = normSku(sku);
  if (!want) return null;
  let variantHit: SkuMatch | null = null;
  for (let page = 1; page <= maxPages; page++) {
    const { items, meta } = await listProducts(client, { search: sku.trim(), per_page: 100, page });
    for (const it of items as any[]) {
      const id = productIdOf(it);
      if (id === null) continue;
      const m = { id, deleted: it?.deleted_at != null, productType: String(it?.product_type ?? 'physical'), ownSku: String(it?.sku ?? '') };
      if (normSku(it?.sku) === want) {
        rememberProduct(it);
        return { ...m, via: 'product' };
      }
      const vs: any[] = Array.isArray(it?.variants) ? it.variants : [];
      if (!variantHit && vs.some((v) => normSku(v?.sku) === want)) variantHit = { ...m, via: 'variant' };
    }
    if (items.length === 0 || !(page < Number(meta?.lastPage ?? 1))) break;
  }
  if (variantHit) return variantHit;
  let v: any;
  for (let page = 1; page <= maxPages && !v; page++) {
    const { items, meta } = listOf(await client.get('/api/merchant/variants', { query: { search: sku.trim(), per_page: 100, page } }));
    v = (items as any[]).find((x) => normSku(x?.sku) === want);
    if (items.length === 0 || !(page < Number(meta?.lastPage ?? 1))) break;
  }
  const pid = Number(v?.product_id ?? v?.product?.id);
  return v && Number.isInteger(pid) && pid > 0
    ? { id: pid, via: 'variant', deleted: false, productType: String(v?.product?.product_type ?? 'physical'), ownSku: String(v?.product?.sku ?? '') }
    : null;
}

/** Union of two id lists, keeping order, without duplicates. */
export function mergeIds(current: number[] | undefined, added: number[] | undefined): number[] {
  const out: number[] = [];
  for (const id of [...(current ?? []), ...(added ?? [])]) {
    const n = Number(id);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

export async function loadProduct(client: ApiClient, id: number, lang: Lang): Promise<LoadedProduct> {
  const first = productFromEnvelope(await client.get(`/api/merchant/products/${id}`, { lang }));
  rememberProduct(first);
  let i18n: Record<(typeof TRANSLATABLE)[number], I18n>;
  if (needsSecondLanguage(first)) {
    const other: Lang = lang === 'en' ? 'ar' : 'en';
    const second = productFromEnvelope(await client.get(`/api/merchant/products/${id}`, { lang: other }));
    i18n = lang === 'en' ? mergeLanguages(first, second) : mergeLanguages(second, first);
  } else {
    i18n = mergeLanguages(first, first);
  }
  const type = productType(first);
  return {
    id: productIdOf(first) ?? id,
    productType: type,
    editable: type === 'physical',
    hasVariants: hasVariants(first),
    details: detailsFromProduct(first, i18n),
    price: priceFromProduct(first),
    inventory: inventoryFromProduct(first),
    rawVariants: Array.isArray(first?.variants) ? first.variants : [],
  };
}

export interface CreatedProduct {
  /** `product_id` of the response (numeric). */
  id: number;
  /** `id` of the response (encrypted hashed id): used in every /products/{id}/... update after the create. */
  hashedId: string | null;
  /** Variants the backend created with the product (a simple product gets one attribute-less default variant). */
  rawVariants: any[];
}

/**
 * POST /api/merchant/products/physical — the first call after the images are uploaded.
 * Response (ProductResource): `{ id: "<hashed>", product_id: 1342, inner_product_type: "simple", variants: [...] }`.
 */
export async function createPhysicalProduct(client: ApiClient, f: ProductDetailsForm): Promise<CreatedProduct> {
  const env = await client.post('/api/merchant/products/physical', buildCreatePayload(f));
  const d: any = dataOf(env);
  const res = productIdOf(d) !== null ? d : d?.product;
  const id = productIdOf(res);
  if (id === null) throw new Error('Create succeeded but no product id was returned');
  rememberProduct(res);
  // Response without a sku field: the product has what this request just sent.
  if (!currentCodes.has(id)) currentCodes.set(id, { sku: normCode(f.sku), barcode: null });
  return { id, hashedId: knownHashedId(id), rawVariants: Array.isArray(res?.variants) ? res.variants : [] };
}

export async function createPhysical(client: ApiClient, f: ProductDetailsForm): Promise<number> {
  return (await createPhysicalProduct(client, f)).id;
}

export async function updateDetails(client: ApiClient, id: number, f: ProductDetailsForm) {
  return client.put(`/api/merchant/products/${await productRef(client, id)}`, buildUpdatePayload(f));
}

export async function updatePrice(client: ApiClient, id: number, p: PriceForm) {
  return client.put(`/api/merchant/products/${await productRef(client, id)}/price`, buildPricePayload(p), { lang: 'en' });
}

/**
 * PUT /products/{hashed id}/inventory. `sku` and `barcode` are sent only when they change: both have a
 * unique-per-store rule there, and an unchanged value has nothing to check (the backend keeps the field
 * when it is absent — Arr::only). This also avoids the product clashing with its own SKU.
 */
export async function updateInventory(client: ApiClient, id: number, inv: InventoryForm, hasVariantsFlag: boolean) {
  if (!currentCodes.has(id)) {
    // One GET gives both the hashed id and the current SKU / barcode (show accepts the numeric id).
    rememberProduct(productFromEnvelope(await client.get(`/api/merchant/products/${id}`, { lang: 'en' })));
    if (!currentCodes.has(id)) currentCodes.set(id, { sku: null, barcode: null });
  }
  const ref = await productRef(client, id, { strict: true });
  const body = buildInventoryPayload(inv, { hasVariants: hasVariantsFlag });
  const cur = currentCodes.get(id);
  if (cur) {
    if (normCode(body.sku) === cur.sku) delete body.sku;
    if (normCode(body.barcode) === cur.barcode) delete body.barcode;
  }
  const res = await client.put(`/api/merchant/products/${ref}/inventory`, body, { lang: 'en' });
  currentCodes.set(id, {
    sku: 'sku' in body ? normCode(body.sku) : cur?.sku ?? null,
    barcode: 'barcode' in body ? normCode(body.barcode) : cur?.barcode ?? null,
  });
  return res;
}

export interface UploadResult {
  path: string;
  url: string;
}

export async function uploadImage(client: ApiClient, file: Blob, filename: string): Promise<UploadResult> {
  const form = new FormData();
  form.append('file', file, filename);
  form.append('folder', 'product');
  form.append('context', 'product');
  form.append('visibility', 'public');
  const env = await client.upload('/api/files/upload', form);
  const d: any = dataOf(env);
  if (!d?.path) throw new Error('Upload succeeded but no file path was returned');
  return { path: String(d.path), url: String(d.url ?? '') };
}

export type LookupKind = 'categories' | 'collections' | 'brands' | 'hs-codes' | 'attributes' | 'warehouses';

const LOOKUP_PATHS: Record<LookupKind, string> = {
  categories: '/api/merchant/categories',
  collections: '/api/merchant/collections',
  brands: '/api/merchant/brands',
  'hs-codes': '/api/merchant/harmonized-system-codes',
  attributes: '/api/merchant/attributes',
  warehouses: '/api/merchant/warehouses',
};

/**
 * Same requests as the merchant dashboard's product page (productLookups.ts):
 * all categories; active brands, HS codes and collections; 200 per page.
 * Products can only be attached to manual collections.
 */
const LOOKUP_QUERY: Record<LookupKind, Record<string, string | number | boolean>> = {
  categories: { per_page: 200 },
  brands: { status: true, per_page: 200 },
  'hs-codes': { status: true, per_page: 200 },
  collections: { status: true, per_page: 200, collection_type: 'manual' },
  attributes: { per_page: 200, order_by: 'name:asc' },
  warehouses: { per_page: 200 },
};

/** Which items the form may offer (dashboard rules). */
function lookupAllowed(kind: LookupKind, item: any): boolean {
  if (!isActiveItem(item)) return false;
  if (kind === 'collections') return collectionType(item) === 'manual';
  return true;
}

/**
 * The list request already asks for collection_type=manual. The documented list item has no
 * collection_type field, so when it is missing: rule-based (has conditions) = automated, else manual.
 */
export function collectionType(item: any): 'manual' | 'automated' {
  const t = String(item?.collection_type ?? item?.type ?? '').trim().toLowerCase();
  if (t === 'manual' || t === 'automated') return t;
  return Array.isArray(item?.conditions) && item.conditions.length > 0 ? 'automated' : 'manual';
}

export interface LookupOption {
  id: number;
  label: I18n;
}

function labelOf(item: any): I18n {
  const n = item?.name ?? item?.title;
  const base = n && typeof n === 'object' ? { en: String(n.en ?? ''), ar: String(n.ar ?? '') } : { en: String(n ?? ''), ar: String(n ?? '') };
  const fallback = `#${item?.id}`;
  if (item?.code) {
    const d = item.description && typeof item.description === 'object' ? item.description : null;
    const desc = { en: String(d?.en ?? (typeof item.description === 'string' ? item.description : '')).trim(), ar: String(d?.ar ?? (typeof item.description === 'string' ? item.description : '')).trim() };
    return {
      en: [String(item.code).trim(), desc.en || desc.ar].filter(Boolean).join(' - ') || fallback,
      ar: [String(item.code).trim(), desc.ar || desc.en].filter(Boolean).join(' - ') || fallback,
    };
  }
  return { en: base.en.trim() || base.ar.trim() || fallback, ar: base.ar.trim() || base.en.trim() || fallback };
}

/** Loads all pages of a lookup list (200 per page, capped at 20 pages). */
export async function loadLookup(client: ApiClient, kind: LookupKind): Promise<LookupOption[]> {
  const out: LookupOption[] = [];
  for (let page = 1; page <= 20; page++) {
    const { items, meta } = listOf(await client.get(LOOKUP_PATHS[kind], { query: { ...LOOKUP_QUERY[kind], page } }));
    for (const it of items) {
      if (!lookupAllowed(kind, it)) continue;
      const id = Number(it?.id);
      if (Number.isFinite(id)) out.push({ id, label: labelOf(it) });
    }
    if (page >= meta.lastPage || items.length === 0) break;
  }
  return out;
}
