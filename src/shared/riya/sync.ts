import type { ApiClient } from '../api/client';
import { ApiError, errorsFor, toErrorInfo, type ApiErrorInfo } from '../api/errors';
import {
  createPhysical,
  emptyDetails,
  emptyInventory,
  findProductBySku,
  normSku,
  loadProduct,
  mergeIds,
  publishBlockers,
  updateDetails,
  updateInventory,
  updatePrice,
  uploadImage,
  type I18n,
  type InventoryForm,
  type ProductDetailsForm,
} from '../api/products';
import {
  buildVariantPayload,
  detectAttributes,
  existingVariants,
  loadAttributeOptions,
  loadAttributes,
  loadWarehouses,
  saveVariants,
  updateVariant,
  type OptionInfo,
} from '../api/variants';
import { SHORT_DESCRIPTION_MAX, type Lang } from '../config';
import { htmlToText, mergeScraped, type ScrapedProduct } from './parse';
import { sanitizeHtml } from '../sanitize';
import {
  dedupeIssues,
  issueText,
  issuesToFieldErrors,
  validateDetails,
  validateInventory,
  validatePrice,
  validateVariants,
  type Issue,
} from '../validation';

export type SyncStep = 'images' | 'details' | 'price' | 'inventory' | 'variants' | 'publish';

export interface SyncState {
  shopszeId: number | null;
  uploaded: { source: string; path: string; url: string }[];
  done: { details: boolean; price: boolean; inventory: boolean; variants?: boolean; publish?: boolean };
  /** Shopsze variant ids by variant SKU (alternative products), so re-sends update instead of duplicating. */
  variantIds?: Record<string, number>;
  status: 'new' | 'syncing' | 'partial' | 'synced' | 'error';
  failedStep: SyncStep | null;
  error: ApiErrorInfo | null;
  syncedAt: string | null;
  /** Riya data changed after the last successful sync. */
  dirty: boolean;
}

/** Manual changes made in the importer; they win over Riya data and survive re-grabbing. */
export interface ImportEdits {
  name?: I18n;
  description?: I18n;
  short_description?: I18n;
  price?: number | null;
  compareAtPrice?: number | null;
  totalStock?: number | null;
}

/** Per-product Shopsze assignments; `undefined` = use the default send settings / keep Shopsze's value. */
export interface ImportAssign {
  categoryIds?: number[];
  collectionIds?: number[];
  brandId?: number | null;
  status?: 'draft' | 'published';
  /** Riya has no weight/size; publishing needs all four > 0 (dashboard rule). */
  dimensions?: Dimensions;
  /** Override the automatic simple/alternative choice. */
  productKind?: 'simple' | 'alternative';
}

export interface Dimensions {
  weight: number | null;
  length: number | null;
  width: number | null;
  height: number | null;
}

export interface ImportRecord {
  product: ScrapedProduct;
  sync: SyncState;
  edits?: ImportEdits;
  assign?: ImportAssign;
}

/** Riya data with manual edits applied. */
export function effectiveProduct(rec: ImportRecord): ScrapedProduct {
  const e = rec.edits ?? {};
  return {
    ...rec.product,
    name: e.name ?? rec.product.name,
    description: e.description ?? rec.product.description,
    price: e.price !== undefined ? e.price : rec.product.price,
    compareAtPrice: e.compareAtPrice !== undefined ? e.compareAtPrice : rec.product.compareAtPrice,
    totalStock: e.totalStock !== undefined ? e.totalStock : rec.product.totalStock,
  };
}

export function textsFor(rec: ImportRecord): Pick<ProductDetailsForm, 'name' | 'description' | 'short_description'> {
  const t = riyaTexts(effectiveProduct(rec));
  return rec.edits?.short_description ? { ...t, short_description: rec.edits.short_description } : t;
}

export function effectiveCategoryIds(rec: ImportRecord, settings: ImportSettings): number[] {
  return rec.assign?.categoryIds ?? settings.categoryIds;
}

export interface ImportSettings {
  categoryIds: number[];
  status: 'draft' | 'published';
  /** Warehouse for variant stock (required by the API for variants). null = first warehouse. */
  warehouseId?: number | null;
  /** Shopsze attributes used for Riya sizes / colours. null = detect by key/name. */
  sizeAttributeId?: number | null;
  colorAttributeId?: number | null;
}

export type ProductKind = 'simple' | 'alternative';

/** Alternative when Riya has more than one size (each size → a variant); otherwise simple. */
export function productKind(rec: ImportRecord): ProductKind {
  return rec.assign?.productKind ?? ((rec.product.sizes?.length ?? 0) > 1 ? 'alternative' : 'simple');
}

export interface VariantRow {
  name: I18n;
  sku: string;
  size: I18n;
  color: I18n | null;
  stock: number;
  barcode: string;
  /** SKU produced by the previous scheme, so variants created before the change are updated, not duplicated. */
  legacySku: string;
}

function legacySkuPart(s: string): string {
  return s.trim().replace(/\s+/g, '-').replace(/[^\w.-]/g, '').toUpperCase() || 'X';
}

function skuPart(s: string): string {
  // Unicode-aware: Arabic size names and digits survive; "/" becomes "-" so "1/2" ≠ "12".
  return s.trim().replace(/[\s/]+/g, '-').replace(/[^\p{L}\p{N}.-]/gu, '').toUpperCase() || 'X';
}

/** One variant per Riya size (with the page's colour as a second attribute). */
export function variantRows(p: ScrapedProduct): VariantRow[] {
  const sizes = p.sizes ?? [];
  const color = p.color?.name ?? null;
  const used = new Set<string>();
  const unique = (base: string) => {
    let sku = base;
    for (let n = 2; used.has(sku.toUpperCase()); n++) sku = `${base}-${n}`;
    used.add(sku.toUpperCase());
    return sku;
  };
  return sizes.map((s) => ({
    name: {
      en: [color?.en, s.name.en || s.name.ar].filter(Boolean).join(' - '),
      ar: [color?.ar || color?.en, s.name.ar || s.name.en].filter(Boolean).join(' - '),
    },
    sku: unique(`${p.sku}-${skuPart(s.name.en || s.name.ar)}`),
    legacySku: `${p.sku}-${legacySkuPart(s.name.en || s.name.ar)}`,
    size: s.name,
    color,
    stock: Math.max(0, s.stock ?? 0),
    barcode: s.barcode ?? '',
  }));
}

/** Dashboard pricing: `price` = regular, `sale_price` = price after discount. */
export function variantPrices(p: ScrapedProduct): { price: number | null; salePrice: number | null } {
  if (p.compareAtPrice !== null && p.price !== null && p.compareAtPrice > p.price) return { price: p.compareAtPrice, salePrice: p.price };
  return { price: p.price, salePrice: null };
}

export function newSyncState(): SyncState {
  return {
    shopszeId: null,
    uploaded: [],
    done: { details: false, price: false, inventory: false },
    status: 'new',
    failedStep: null,
    error: null,
    syncedAt: null,
    dirty: false,
  };
}

/** Adds or refreshes a scraped product, keeping its sync state (keyed by SKU). */
export function upsertScraped(all: Record<string, ImportRecord>, p: ScrapedProduct): ImportRecord {
  const prev = all[p.sku];
  const product = mergeScraped(prev?.product, p);
  const sync = prev?.sync ?? newSyncState();
  const changed =
    !!prev &&
    (JSON.stringify([prev.product.name, prev.product.description, prev.product.price, prev.product.compareAtPrice, prev.product.totalStock]) !==
      JSON.stringify([product.name, product.description, product.price, product.compareAtPrice, product.totalStock]));
  const rec: ImportRecord = { ...prev, product, sync: { ...sync, dirty: sync.dirty || (changed && sync.shopszeId !== null) } };
  all[p.sku] = rec;
  return rec;
}

function fillBoth(v: I18n): I18n {
  return { en: v.en || v.ar, ar: v.ar || v.en };
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + '…';
}

/** Riya title → name, Riya description → description; short_description = plain text of it. */
export function riyaTexts(p: ScrapedProduct): Pick<ProductDetailsForm, 'name' | 'description' | 'short_description'> {
  const name = fillBoth(p.name);
  const descHtml = fillBoth({ en: sanitizeHtml(p.description.en), ar: sanitizeHtml(p.description.ar) });
  const description = { en: descHtml.en || name.en, ar: descHtml.ar || name.ar };
  const short_description = {
    en: truncate(htmlToText(description.en), SHORT_DESCRIPTION_MAX),
    ar: truncate(htmlToText(description.ar), SHORT_DESCRIPTION_MAX),
  };
  return { name, description, short_description };
}

export function detailsForCreate(rec: ImportRecord, settings: ImportSettings): ProductDetailsForm {
  return {
    ...emptyDetails(),
    ...textsFor(rec),
    category_ids: [...effectiveCategoryIds(rec, settings)],
    collection_ids: [...(rec.assign?.collectionIds ?? [])],
    brand_id: rec.assign?.brandId ?? null,
    media: rec.sync.uploaded.map((u, i) => ({ file_path: u.path, is_default: i === 0, sort_order: i })),
    // Like the dashboard: always created as draft; publishing is the last step.
    status: 'draft',
    sku: rec.product.sku,
    inner_product_type: productKind(rec),
  };
}

export function targetStatus(rec: ImportRecord, settings: ImportSettings): 'draft' | 'published' {
  return rec.assign?.status ?? settings.status;
}

/** Update body: Riya texts + explicit assignments; everything else keeps the current Shopsze value. */
export function detailsForUpdate(rec: ImportRecord, loaded: ProductDetailsForm, settings: ImportSettings): ProductDetailsForm {
  const a = rec.assign ?? {};
  return {
    ...loaded,
    ...textsFor(rec),
    // Append: keep the product's current Shopsze categories and add the chosen ones (no duplicates).
    category_ids: mergeIds(loaded.category_ids, a.categoryIds ?? settings.categoryIds),
    collection_ids: a.collectionIds ?? loaded.collection_ids,
    brand_id: a.brandId !== undefined ? a.brandId : loaded.brand_id,
    // Draft wanted → draft now. Published wanted → keep current status; the publish step flips it.
    status: targetStatus(rec, settings) === 'draft' ? 'draft' : loaded.status,
  };
}

export function inventoryFor(p: ScrapedProduct, base: InventoryForm = emptyInventory(), dims?: Dimensions): InventoryForm {
  const pick = (k: keyof Dimensions) => (dims && dims[k] !== null && dims[k] !== undefined ? dims[k] : base[k]);
  return {
    ...base,
    sku: p.sku,
    barcode: p.barcode ?? base.barcode,
    total_stock: p.totalStock ?? base.total_stock,
    track_inventory: true,
    weight: pick('weight'),
    length: pick('length'),
    width: pick('width'),
    height: pick('height'),
  };
}

/**
 * Checks an import against the backend rules before any upload / POST. Pure.
 * Not flagged here: compare-at <= price (the price step drops it, Riya often repeats the price)
 * and missing dimensions for publishing (saved as draft with a warning instead).
 */
export function preflightImport(rec: ImportRecord, settings: ImportSettings): Issue[] {
  const p = effectiveProduct(rec);
  const isNew = rec.sync.shopszeId === null;
  const isAlt = productKind(rec) === 'alternative';
  const texts = textsFor(rec);
  const out: Issue[] = [];

  const details = validateDetails(
    {
      name: texts.name,
      description: texts.description,
      category_ids: effectiveCategoryIds(rec, settings),
      media: p.images.map((src) => ({ file_path: src })),
    },
    { create: isNew },
  );
  // Categories and images are only sent on create (update appends categories / keeps media).
  out.push(...(isNew ? details : details.filter((i) => i.field !== 'category_ids' && !i.field.startsWith('media'))));

  // Price is needed for a new product and for variant prices; an update of a product that turns out
  // to have its own variants on Shopsze does not send a price, so it is checked at the price step.
  if (p.price === null) {
    if (isNew || isAlt) out.push({ section: 'price', field: 'price', code: 'required' });
  } else if (!Number.isFinite(p.price)) out.push({ section: 'price', field: 'price', code: 'number' });
  else if (p.price < 0) out.push({ section: 'price', field: 'price', code: 'min0' });
  // A compare-at price typed by the user must follow the server rule; only Riya's own value is dropped silently.
  const editedCmp = rec.edits?.compareAtPrice;
  if (editedCmp !== undefined && editedCmp !== null && p.price !== null) {
    out.push(...validatePrice({ price: p.price, compare_at_price: editedCmp }, { simple: !isAlt }).filter((i) => i.field === 'compare_at_price'));
  }

  const dims = rec.assign?.dimensions;
  out.push(
    ...validateInventory({
      sku: p.sku,
      barcode: p.barcode ?? '',
      total_stock: isAlt ? null : p.totalStock,
      weight: dims?.weight ?? null,
      length: dims?.length ?? null,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
    }),
  );

  if (isAlt) {
    const prices = variantPrices(p);
    out.push(
      ...validateVariants(
        variantRows(p).map((r) => ({
          name: r.name,
          sku: r.sku,
          // Resolved from the store's warehouses at the variants step when not chosen.
          warehouseId: settings.warehouseId ?? undefined,
          price: prices.price,
          salePrice: prices.salePrice,
          quantity: r.stock,
          attributeCount: 1,
        })),
      ).filter((i) => !(i.code === 'required' && /^variants\.\d+\.price$/.test(i.field) && p.price === null)),
    );
  }
  return dedupeIssues(out);
}

export interface SyncDeps {
  client: ApiClient;
  getRecord: (sku: string) => Promise<ImportRecord | undefined>;
  saveRecord: (rec: ImportRecord) => Promise<void>;
  fetchImage: (url: string) => Promise<Blob>;
  lang: Lang;
  now?: () => Date;
  /** Shared lookups cache for one send batch. */
  cache?: Map<string, Promise<unknown>>;
}

function fileNameFor(url: string, blob: Blob, i: number): string {
  const last = url.split('?')[0].split('/').pop() || `image-${i}`;
  if (/\.(jpe?g|png|webp)$/i.test(last)) return last;
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  return `${last}.${ext}`;
}

/** Per-batch cache for attributes / options / warehouses (shared by all products of one send). */
async function cached<T>(deps: SyncDeps, key: string, fn: () => Promise<T>): Promise<T> {
  const c = deps.cache;
  if (!c) return fn();
  if (!c.has(key)) {
    const pr = fn();
    c.set(key, pr);
    pr.catch(() => c.delete(key));
  }
  return c.get(key) as Promise<T>;
}

/** Warehouse + size/colour attributes + their options, resolved like the dashboard. */
async function variantSetup(deps: SyncDeps, settings: ImportSettings, needColor: boolean) {
  const attrs = await cached(deps, 'attributes', () => loadAttributes(deps.client));
  const detected = detectAttributes(attrs);
  const sizeAttr = settings.sizeAttributeId ?? detected.size;
  const colorAttr = needColor ? (settings.colorAttributeId ?? detected.color) : null;
  if (!sizeAttr) throw new Error('No "Size" attribute found in your store. Choose the size attribute in Send settings.');
  let warehouseId = settings.warehouseId ?? null;
  if (!warehouseId) {
    const ws = await cached(deps, 'warehouses', () => loadWarehouses(deps.client));
    warehouseId = ws[0]?.id ?? null;
  }
  if (!warehouseId) throw new Error('No warehouse found. Variants need a warehouse — add one in Shopsze or choose it in Send settings.');
  const options = new Map<number, OptionInfo[]>();
  for (const id of [sizeAttr, colorAttr].filter((x): x is number => !!x)) {
    options.set(id, await cached(deps, `options:${id}`, () => loadAttributeOptions(deps.client, id)));
  }
  return { sizeAttr, colorAttr, warehouseId, options };
}

/**
 * Sends one imported product to Shopsze, in the same order as the merchant dashboard (handleSaveAll):
 *  1. upload all images
 *  2. create the product as draft (inner_product_type simple | alternative)  — or update it
 *  3. price  4. inventory  5. variants (alternative only)  6. publish
 * Each call runs only after the previous one succeeded. Partially sent products continue from the
 * failed step and are never created twice.
 */
const NOT_DONE = () => ({ details: false, price: false, inventory: false, variants: false, publish: false });

/**
 * Links `rec` to the Shopsze product that already owns its SKU (SKU is unique per store), so the send
 * updates it instead of creating a duplicate. Returns true when linked; throws on a real conflict.
 */
async function linkBySku(deps: SyncDeps, rec: ImportRecord): Promise<boolean> {
  const sku = rec.product.sku;
  const hit = await findProductBySku(deps.client, sku);
  if (!hit) return false;
  if (hit.deleted) throw new Error(`SKU ${sku} belongs to deleted Shopsze product #${hit.id}. Restore it (or delete it permanently) in Shopsze, then send again.`);
  if (hit.productType !== 'physical') throw new Error(`SKU ${sku} is used by a ${hit.productType} product (#${hit.id}) on Shopsze. It was not changed.`);
  if (hit.via === 'variant') {
    throw new Error(`SKU ${sku} is already a variant SKU of Shopsze product #${hit.id}${hit.ownSku ? ` (${hit.ownSku})` : ''}. It was not changed.`);
  }
  rec.sync.shopszeId = hit.id;
  rec.sync.done = NOT_DONE();
  rec.sync.variantIds = {};
  return true;
}

function isFieldTaken(e: unknown, field: string): boolean {
  return e instanceof ApiError && e.toInfo().kind === 'validation' && errorsFor(e.toInfo().fieldErrors, field).length > 0;
}

export async function syncImport(deps: SyncDeps, sku: string, settings: ImportSettings, attempt = 0): Promise<ImportRecord> {
  const found = await deps.getRecord(sku);
  if (!found) throw new Error(`No imported product with SKU ${sku}`);
  let rec: ImportRecord = structuredClone(found);
  const now = () => (deps.now ? deps.now() : new Date());
  const save = async () => {
    await deps.saveRecord(rec);
  };

  // A fully synced product being sent again = update everything.
  if (rec.sync.status === 'synced' && rec.sync.shopszeId !== null) {
    rec.sync.done = { details: false, price: false, inventory: false, variants: false, publish: false };
  }
  rec.sync.status = 'syncing';
  rec.sync.error = null;
  rec.sync.failedStep = null;
  await save();

  let step: SyncStep = 'details';
  try {
    // SKU is unique: if no local link, look the SKU up on Shopsze and update that product instead of creating a duplicate.
    if (rec.sync.shopszeId === null && (await linkBySku(deps, rec))) await save();

    // Check everything against the backend rules before uploading or creating anything.
    const issues = preflightImport(rec, settings);
    if (issues.length) {
      rec.sync.status = rec.sync.shopszeId !== null ? 'partial' : 'error';
      rec.sync.failedStep = issues[0].section;
      rec.sync.error = {
        kind: 'validation',
        status: null,
        message: `Fix before sending: ${issues.map((i) => `${i.field} ${issueText(i)}`).join('; ')}.`,
        fieldErrors: issuesToFieldErrors(issues),
      };
      await save();
      return rec;
    }
    step = 'images';
    const p = effectiveProduct(rec);
    const isNew = rec.sync.shopszeId === null;
    const isAlt = productKind(rec) === 'alternative';
    const rows = isAlt ? variantRows(p) : [];
    if (isAlt && rows.length === 0) throw new Error('Alternative product needs Riya sizes to create variants from. Grab the product page again or set it to Simple.');

    // 1. Images first (only needed for create; uploaded paths are kept so retries do not re-upload).
    if (isNew) {
      step = 'images';
      if (p.images.length === 0) throw new Error('This product has no images. The first media item must be an image.');
      for (let i = 0; i < p.images.length; i++) {
        const src = p.images[i];
        if (rec.sync.uploaded.some((u) => u.source === src)) continue;
        const blob = await deps.fetchImage(src);
        const up = await uploadImage(deps.client, blob, fileNameFor(src, blob, i));
        rec.sync.uploaded.push({ source: src, path: up.path, url: up.url });
        await save();
      }
    }

    // 2. Details: create once (as draft), or update keeping existing Shopsze values.
    /** Product already has variants on Shopsze but we send it as simple → leave price/stock alone. */
    let foreignVariants = false;
    let baseInventory: InventoryForm | undefined;
    let existing: ReturnType<typeof existingVariants> = [];
    /** Last details body sent; reused by the publish step. */
    let lastDetails: ProductDetailsForm | undefined;
    step = 'details';
    if (isNew) {
      if (effectiveCategoryIds(rec, settings).length === 0) throw new Error('Choose at least one Shopsze category before sending.');
      lastDetails = detailsForCreate(rec, settings);
      let id: number;
      try {
        id = await createPhysical(deps.client, lastDetails);
      } catch (e) {
        // 422 "sku taken" (another browser / race / lookup miss) → link to the owner and update it instead, once.
        if (attempt > 0 || !isFieldTaken(e, 'sku') || !(await linkBySku(deps, rec))) throw e;
        await save();
        return await syncImport(deps, sku, settings, attempt + 1);
      }
      rec.sync.shopszeId = id;
      rec.sync.done.details = true;
      await save();
    } else if (!rec.sync.done.details || !rec.sync.done.inventory || (isAlt && !rec.sync.done.variants)) {
      let loaded: Awaited<ReturnType<typeof loadProduct>>;
      try {
        loaded = await loadProduct(deps.client, rec.sync.shopszeId!, deps.lang);
      } catch (e) {
        // Linked product was deleted on Shopsze (or another store): forget the link and resolve by SKU again, once.
        if (attempt > 0 || !(e instanceof ApiError && e.toInfo().status === 404)) throw e;
        rec.sync.shopszeId = null;
        rec.sync.done = NOT_DONE();
        rec.sync.variantIds = {};
        await save();
        return await syncImport(deps, sku, settings, attempt + 1);
      }
      if (!loaded.editable) {
        throw new Error(`Shopsze product #${rec.sync.shopszeId} with this SKU is a ${loaded.productType} product, not physical. It was not changed.`);
      }
      foreignVariants = !isAlt && loaded.hasVariants;
      baseInventory = loaded.inventory;
      existing = existingVariants({ variants: loaded.rawVariants });
      lastDetails = detailsForUpdate(rec, loaded.details, settings);
      if (!rec.sync.done.details) {
        await updateDetails(deps.client, rec.sync.shopszeId!, lastDetails);
        rec.sync.done.details = true;
        await save();
      }
    }
    const hasVariants = isAlt || foreignVariants;

    // 3. Price (product level; variants carry their own prices).
    if (!rec.sync.done.price && !foreignVariants) {
      step = 'price';
      if (p.price === null) throw new Error('No price found for this product on Riya.');
      // Server rule: compare_at_price must be > price (simple) / >= price; Riya often repeats the price → send null.
      const cmp = p.compareAtPrice !== null && p.compareAtPrice > p.price ? p.compareAtPrice : null;
      await updatePrice(deps.client, rec.sync.shopszeId!, { price: p.price, compare_at_price: cmp });
      rec.sync.done.price = true;
      await save();
    }

    // 4. Inventory (with dimensions set in the importer). Stock-report fields only for simple products.
    const inventory = inventoryFor(p, baseInventory, rec.assign?.dimensions);
    if (isAlt) inventory.total_stock = rows.reduce((n, r) => n + r.stock, 0);
    if (!rec.sync.done.inventory && !foreignVariants) {
      step = 'inventory';
      await updateInventory(deps.client, rec.sync.shopszeId!, inventory, isAlt);
      rec.sync.done.inventory = true;
      await save();
    }

    // 5. Variants (alternative): one call with every size; existing ones are updated by id.
    if (isAlt && !rec.sync.done.variants) {
      step = 'variants';
      const setup = await variantSetup(deps, settings, rows.some((r) => r.color));
      const prices = variantPrices(p);
      // Server data wins: a stored id is kept only if that variant still exists (deleted/recreated → no 404 loop).
      const live = new Set(existing.map((v) => v.id));
      const ids: Record<string, number> = {};
      for (const [k, id] of Object.entries(rec.sync.variantIds ?? {})) if (live.has(id)) ids[normSku(k)] = id;
      for (const v of existing) if (v.sku) ids[normSku(v.sku)] = v.id;
      // Reuse an auto-created default variant (no attributes) for the first size instead of leaving it orphaned.
      const spareDefault = existing.find((v) => v.isDefault && !v.hasAttributes && !Object.values(ids).includes(v.id));
      // Old-scheme SKU match, used once per variant (colliding legacy SKUs cannot map two rows to one variant).
      const claimed = new Set<number>(rows.map((r) => ids[normSku(r.sku)]).filter((x): x is number => !!x));
      const takeLegacy = (r: VariantRow): number | undefined => {
        const id = ids[normSku(r.legacySku)];
        if (!id || claimed.has(id)) return undefined;
        claimed.add(id);
        return id;
      };
      const built = rows.map((r, i) => ({
        row: r,
        id: ids[normSku(r.sku)] ?? takeLegacy(r) ?? (i === 0 ? spareDefault?.id : undefined),
        body: buildVariantPayload(
          {
            name: r.name,
            sku: r.sku,
            price: prices.price,
            salePrice: prices.salePrice,
            warehouseId: setup.warehouseId,
            barcode: r.barcode,
            quantity: r.stock,
            isDefault: i === 0,
            sortOrder: i,
            attributes: [
              ...(setup.colorAttr && r.color ? [{ attributeId: setup.colorAttr, option: r.color.en || r.color.ar }] : []),
              { attributeId: setup.sizeAttr, option: r.size.en || r.size.ar },
            ],
          },
          setup.options,
        ),
      }));
      // Like the dashboard: existing variants → PUT one by one; new ones → one bulk POST without ids.
      for (const b of built) {
        if (!b.id) continue;
        await updateVariant(deps.client, b.id, b.body);
        ids[normSku(b.row.sku)] = b.id;
      }
      const fresh = built.filter((b) => !b.id);
      if (fresh.length) {
        const saved = await saveVariants(deps.client, rec.sync.shopszeId!, fresh.map((b) => b.body));
        saved.forEach((s, i) => {
          const key = s.sku && fresh.some((b) => normSku(b.row.sku) === normSku(s.sku)) ? s.sku : fresh[i]?.row.sku;
          if (key) ids[normSku(key)] = s.id;
        });
      }
      // New option labels were created server-side: drop cached options so the next product reuses them.
      if (built.some((b) => (b.body.attributes as any[]).some((x) => x.option_id === null))) {
        for (const id of setup.options.keys()) deps.cache?.delete(`options:${id}`);
      }
      rec.sync.variantIds = ids;
      rec.sync.done.variants = true;
      await save();
    }

    // 6. Publish (dashboard rule: price + weight/length/width/height > 0, unless variants).
    let warning: string | null = foreignVariants ? 'This Shopsze product has variants: price and stock were not changed at product level.' : null;
    if (targetStatus(rec, settings) === 'published' && !rec.sync.done.publish) {
      const blockers = publishBlockers({ price: p.price, hasVariants, inventory });
      if (blockers.length) {
        warning = `Saved as draft. To publish, add: ${blockers.map((b) => (b === 'price' ? 'price' : 'weight, length, width and height')).join(' and ')}.`;
      } else {
        step = 'publish';
        if (!lastDetails) {
          const loaded = await loadProduct(deps.client, rec.sync.shopszeId!, deps.lang);
          lastDetails = detailsForUpdate(rec, loaded.details, settings);
        }
        await updateDetails(deps.client, rec.sync.shopszeId!, { ...lastDetails, status: 'published' });
        rec.sync.done.publish = true;
      }
    }

    rec.sync.status = 'synced';
    rec.sync.syncedAt = now().toISOString();
    rec.sync.dirty = false;
    rec.sync.error = warning ? { kind: 'http', status: null, message: warning, fieldErrors: {} } : null;
    await save();
    return rec;
  } catch (e) {
    rec.sync.status = rec.sync.shopszeId !== null ? 'partial' : 'error';
    rec.sync.failedStep = step;
    rec.sync.error = toErrorInfo(e);
    await save();
    return rec;
  }
}
