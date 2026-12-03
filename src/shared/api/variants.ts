import type { ApiClient } from './client';
import { dataOf, listOf } from './client';
import { isActiveItem, numOrNull, productRef, relativeFilePath, type I18n } from './products';

/**
 * Variants for "alternative" physical products, built the same way as the merchant
 * dashboard (CreatePhysicalProducts.vue → buildVariantCreatePayload / handleSaveVariants):
 * POST /api/merchant/products/{id}/variants with an array of variants.
 */

export interface AttributeInfo {
  id: number;
  key: string;
  name: string;
  type: string;
  isColor: boolean;
}

export interface OptionInfo {
  id: number;
  label: I18n;
  names: string[]; // lower-cased en/ar/plain names for matching
}

export interface VariantInput {
  /** Existing Shopsze variant id (update) — omitted for new variants. */
  id?: number;
  name: I18n;
  sku: string;
  /** Regular price. */
  price: number | null;
  /** Price after discount (null = no discount). */
  salePrice: number | null;
  warehouseId: number;
  barcode: string;
  quantity: number | null;
  isDefault: boolean;
  sortOrder: number;
  /** attribute_id + option_id (resolved / created before building, see resolveOptionId). */
  attributes: { attributeId: number; optionId: number }[];
  media?: { path: string; is_default: boolean; sort_order: number }[];
}

function str(v: unknown): string {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return String(o.en ?? o.ar ?? '');
  }
  return v === null || v === undefined ? '' : String(v);
}

/** GET /api/merchant/attributes — always in English: `key` drives matching (dashboard rule). */
export async function loadAttributes(client: ApiClient): Promise<AttributeInfo[]> {
  const env = await client.get('/api/merchant/attributes', { query: { per_page: 200, order_by: 'name:asc' }, lang: 'en' });
  return listOf(env)
    .items.filter(isActiveItem)
    .map((a: any) => ({
      id: Number(a?.id),
      key: String(a?.key ?? '').trim().toLowerCase(),
      name: str(a?.name).trim(),
      type: String(a?.type ?? ''),
      isColor: !!a?.is_color || a?.type === 'color',
    }))
    .filter((a) => Number.isInteger(a.id) && a.id > 0);
}

/** GET /api/merchant/attribute-options?attribute_id=… (200, name:asc). Names matched in both languages. */
export async function loadAttributeOptions(client: ApiClient, attributeId: number): Promise<OptionInfo[]> {
  const out = new Map<number, { label: I18n; names: Set<string> }>();
  for (const lang of ['en', 'ar'] as const) {
    for (let page = 1; page <= 10; page++) {
      const { items, meta } = listOf(
        await client.get('/api/merchant/attribute-options', {
          query: { attribute_id: attributeId, per_page: 200, order_by: 'name:asc', page },
          lang,
        }),
      );
      for (const o of items) {
        const id = Number(o?.id);
        if (!Number.isInteger(id) || id <= 0) continue;
        // The list includes soft-deleted options (withTrashed); keep only live options of this attribute.
        if (o?.deleted_at) continue;
        if (o?.attribute_id != null && Number(o.attribute_id) !== attributeId) continue;
        const entry = out.get(id) ?? { label: { en: '', ar: '' }, names: new Set<string>() };
        const n = o?.name;
        if (n && typeof n === 'object') {
          entry.label.en ||= String(n.en ?? '').trim();
          entry.label.ar ||= String(n.ar ?? '').trim();
        } else if (n != null) {
          entry.label[lang] ||= String(n).trim();
        }
        for (const v of n && typeof n === 'object' ? Object.values(n) : [n]) {
          const s = String(v ?? '').trim().toLowerCase();
          if (s) entry.names.add(s);
        }
        out.set(id, entry);
      }
      if (page >= meta.lastPage || items.length === 0) break;
    }
  }
  return [...out].map(([id, e]) => ({
    id,
    label: { en: e.label.en || e.label.ar || `#${id}`, ar: e.label.ar || e.label.en || `#${id}` },
    names: [...e.names],
  }));
}

/** Existing option of the attribute whose en/ar name equals one of the labels (case-insensitive). */
export function matchOption(options: OptionInfo[], labels: string[]): OptionInfo | undefined {
  const wanted = labels.map((l) => String(l ?? '').trim().toLowerCase()).filter(Boolean);
  return options.find((o) => wanted.some((l) => o.names.includes(l)));
}

/** POST /api/merchant/attribute-options — new option with both names (backend's inline create copies en into ar). */
export async function createAttributeOption(client: ApiClient, attributeId: number, name: I18n, hex?: string | null): Promise<OptionInfo> {
  const en = name.en.trim() || name.ar.trim();
  const ar = name.ar.trim() || en;
  const body: Record<string, unknown> = { attribute_id: attributeId, name: { en, ar } };
  if (hex && /^#?[0-9a-f]{3,8}$/i.test(hex.trim())) body.hex_code = hex.trim().startsWith('#') ? hex.trim() : `#${hex.trim()}`;
  const d: any = dataOf(await client.post('/api/merchant/attribute-options', body, { lang: 'en' }));
  const id = Number(d?.id);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`Could not create option "${en}" for attribute #${attributeId}.`);
  if (d?.attribute_id != null && Number(d.attribute_id) !== attributeId) {
    throw new Error(`Option "${en}" was created under attribute #${d.attribute_id} instead of #${attributeId}.`);
  }
  return { id, label: { en, ar }, names: [...new Set([en, ar].map((s) => s.toLowerCase()))] };
}

/**
 * option_id for one Riya value: the chosen option (must belong to the attribute), else an existing option
 * with the same name, else a newly created one (added to `options` so the next variant reuses it).
 */
export async function resolveOptionId(
  client: ApiClient,
  attributeId: number,
  value: I18n,
  options: OptionInfo[],
  chosen?: number | null,
  hex?: string | null,
): Promise<number> {
  if (chosen) {
    if (!options.some((o) => o.id === chosen)) {
      throw new Error(`Option #${chosen} chosen for "${value.en || value.ar}" does not belong to attribute #${attributeId}. Choose it again in Edit.`);
    }
    return chosen;
  }
  const hit = matchOption(options, [value.en, value.ar]);
  if (hit) return hit.id;
  const made = await createAttributeOption(client, attributeId, value, hex);
  options.push(made);
  return made.id;
}

/** The attribute the extension creates when the store has no colour / size attribute. */
const NEW_ATTRIBUTE = {
  color: { name: { en: 'Color', ar: 'اللون' }, key: 'color', type: 'color', is_color: true },
  size: { name: { en: 'Size', ar: 'المقاس' }, key: 'size', type: 'chips', is_color: false },
} as const;

/** POST /api/merchant/attributes — a store-level "Color" or "Size" attribute (so a colour never lands under size). */
export async function createAttribute(client: ApiClient, kind: 'color' | 'size'): Promise<AttributeInfo> {
  const spec = NEW_ATTRIBUTE[kind];
  const d: any = dataOf(await client.post('/api/merchant/attributes', { ...spec, is_required: false, status: true }, { lang: 'en' }));
  const id = Number(d?.id);
  if (!Number.isInteger(id) || id <= 0) throw new Error(`Could not create the "${spec.name.en}" attribute in your store.`);
  return { id, key: spec.key, name: spec.name.en, type: spec.type, isColor: spec.is_color };
}

/** DELETE /api/merchant/product-variants/{id} (soft delete — can be restored in Shopsze). */
export async function deleteVariant(client: ApiClient, variantId: number) {
  return client.delete(`/api/merchant/product-variants/${variantId}`, undefined, { lang: 'en' });
}

/** Size / colour attributes picked from the store's attributes (key, name or type). */
export function detectAttributes(attrs: AttributeInfo[]): { size: number | null; color: number | null } {
  // The name decides first: a "size" attribute flagged is_color / type=color in the store is still the size.
  const size = attrs.find((a) => namedSize(a) && !namedColor(a));
  const others = attrs.filter((a) => a !== size && !namedSize(a));
  const color = others.find((a) => namedColor(a)) ?? others.find((a) => a.isColor);
  return { size: size?.id ?? null, color: color?.id ?? null };
}

const attrText = (a: AttributeInfo) => `${a.key} ${a.name}`.toLowerCase();
export const namedSize = (a: AttributeInfo) => /\bsizes?\b|مقاس|المقاس|الحجم/.test(attrText(a));
export const namedColor = (a: AttributeInfo) => /colou?rs?|لون|اللون|الألوان/.test(attrText(a));

/** One variant body (same fields as buildVariantCreatePayload in the dashboard). */
export function buildVariantPayload(v: VariantInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: { en: v.name.en.trim() || v.name.ar.trim(), ar: v.name.ar.trim() || v.name.en.trim() },
    sku: v.sku.trim(),
    price: numOrNull(v.price),
    cost_price: null,
    sale_price: numOrNull(v.salePrice),
    warehouse_id: v.warehouseId,
    barcode: v.barcode.trim(),
    lot_number: '',
    quantity: numOrNull(v.quantity),
    is_default: v.isDefault ? 1 : 0,
    is_featured: false,
    // Backend reads the featured flag as `in_future` too (typo); dashboard sends both.
    in_future: false,
    is_new: false,
    out_of_stock_reallocate: true,
    show_low_stock: null,
    sort_order: v.sortOrder,
    attributes: v.attributes.map((a) => ({ attribute_id: a.attributeId, option_id: a.optionId, is_default: false })),
    media: (v.media ?? []).map((m) => ({ ...m, path: relativeFilePath(m.path) })).filter((m) => m.path),
  };
  return body;
}

/** PUT /api/merchant/product-variants/{id} — dashboard buildVariantUpdatePayload (empty strings → null). */
export async function updateVariant(client: ApiClient, variantId: number, body: Record<string, unknown>) {
  const { id: _omit, ...rest } = body;
  return client.put(
    `/api/merchant/product-variants/${variantId}`,
    { ...rest, barcode: String(rest.barcode ?? '').trim() || null, lot_number: String(rest.lot_number ?? '').trim() || null },
    { lang: 'en' },
  );
}

/** POST /api/merchant/products/{id}/variants — creates NEW variants only (dashboard never sends ids here). */
export async function saveVariants(client: ApiClient, productId: number, body: Record<string, unknown>[]): Promise<{ id: number; sku: string }[]> {
  const env = await client.post(`/api/merchant/products/${await productRef(client, productId)}/variants`, body, { lang: 'en' });
  const d: any = dataOf(env);
  const list: any[] = Array.isArray(d) ? d : Array.isArray(d?.items) ? d.items : Array.isArray(d?.variants) ? d.variants : [];
  return list.map((x) => ({ id: Number(x?.id), sku: String(x?.sku ?? '') })).filter((x) => x.id > 0);
}

/** Existing variants of a loaded product (id + sku) so a re-send updates instead of duplicating. */
export function existingVariants(raw: any): { id: number; sku: string; isDefault: boolean; hasAttributes: boolean }[] {
  const list: any[] = Array.isArray(raw?.variants) ? raw.variants : [];
  return list
    // A soft-deleted variant is not on the storefront (and DELETE on it would restore it).
    .filter((v) => !v?.deleted_at)
    .map((v) => ({
      id: Number(v?.id),
      sku: String(v?.sku ?? v?.stocks?.[0]?.sku ?? '').trim(),
      isDefault: v?.is_default === true || v?.is_default === 1,
      hasAttributes:
        (Array.isArray(v?.attributes) && v.attributes.length > 0) || (Array.isArray(v?.values) && v.values.length > 0),
    }))
    .filter((v) => v.id > 0);
}

/**
 * Store warehouses, ordered like the backend picks the inventory warehouse
 * (ProductRepository::resolveInventoryWarehouse): the default one first, otherwise the lowest id.
 * So "automatic" variant stock lands in the same warehouse as a simple product's stock.
 */
export async function loadWarehouses(client: ApiClient): Promise<{ id: number; name: string; isDefault: boolean }[]> {
  const env = await client.get('/api/merchant/warehouses', { query: { per_page: 200 } });
  return listOf(env)
    .items.filter(isActiveItem)
    .map((w: any) => ({ id: Number(w?.id), name: str(w?.name) || `#${w?.id}`, isDefault: w?.is_default === true || w?.is_default === 1 }))
    .filter((w) => w.id > 0)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.id - b.id);
}
