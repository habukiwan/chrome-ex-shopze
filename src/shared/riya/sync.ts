import type { ApiClient } from '../api/client';
import { toErrorInfo, type ApiErrorInfo } from '../api/errors';
import {
  createPhysical,
  emptyDetails,
  emptyInventory,
  loadProduct,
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
  type OptionInfo,
} from '../api/variants';
import { SHORT_DESCRIPTION_MAX, type Lang } from '../config';
import { htmlToText, mergeScraped, type ScrapedProduct } from './parse';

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
}

function skuPart(s: string): string {
  return s.trim().replace(/\s+/g, '-').replace(/[^\w.-]/g, '').toUpperCase() || 'X';
}

/** One variant per Riya size (with the page's colour as a second attribute). */
export function variantRows(p: ScrapedProduct): VariantRow[] {
  const sizes = p.sizes ?? [];
  const color = p.color?.name ?? null;
  return sizes.map((s) => ({
    name: {
      en: [color?.en, s.name.en || s.name.ar].filter(Boolean).join(' - '),
      ar: [color?.ar || color?.en, s.name.ar || s.name.en].filter(Boolean).join(' - '),
    },
    sku: `${p.sku}-${skuPart(s.name.en || s.name.ar)}`,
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
  const descHtml = fillBoth(p.description);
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
    category_ids: a.categoryIds ?? (loaded.category_ids.length ? loaded.category_ids : [...settings.categoryIds]),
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
export async function syncImport(deps: SyncDeps, sku: string, settings: ImportSettings): Promise<ImportRecord> {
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

  let step: SyncStep = 'images';
  try {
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
      const id = await createPhysical(deps.client, lastDetails);
      rec.sync.shopszeId = id;
      rec.sync.done.details = true;
      await save();
    } else if (!rec.sync.done.details || !rec.sync.done.inventory || (isAlt && !rec.sync.done.variants)) {
      const loaded = await loadProduct(deps.client, rec.sync.shopszeId!, deps.lang);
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
      await updatePrice(deps.client, rec.sync.shopszeId!, { price: p.price, compare_at_price: p.compareAtPrice });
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
      const ids = { ...(rec.sync.variantIds ?? {}) };
      for (const v of existing) if (v.sku && !ids[v.sku]) ids[v.sku] = v.id;
      // Reuse an auto-created default variant (no attributes) for the first size instead of leaving it orphaned.
      const spareDefault = existing.find((v) => v.isDefault && !v.hasAttributes && !Object.values(ids).includes(v.id));
      const body = rows.map((r, i) =>
        buildVariantPayload(
          {
            id: ids[r.sku] ?? (i === 0 ? spareDefault?.id : undefined),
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
      );
      const saved = await saveVariants(deps.client, rec.sync.shopszeId!, body);
      saved.forEach((s, i) => {
        const key = s.sku && rows.some((r) => r.sku === s.sku) ? s.sku : rows[i]?.sku;
        if (key) ids[key] = s.id;
      });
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
