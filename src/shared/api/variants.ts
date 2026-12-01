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
  /** attribute_id + option label; option_id is resolved by name, else the label creates a new option. */
  attributes: { attributeId: number; option: string }[];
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
  const out = new Map<number, Set<string>>();
  for (const lang of ['en', 'ar'] as const) {
    const env = await client.get('/api/merchant/attribute-options', {
      query: { attribute_id: attributeId, per_page: 200, order_by: 'name:asc' },
      lang,
    });
    for (const o of listOf(env).items) {
      const id = Number(o?.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      const set = out.get(id) ?? new Set<string>();
      const n = o?.name;
      for (const v of n && typeof n === 'object' ? Object.values(n) : [n]) {
        const s = String(v ?? '').trim().toLowerCase();
        if (s) set.add(s);
      }
      out.set(id, set);
    }
  }
  return [...out].map(([id, names]) => ({ id, names: [...names] }));
}

/** Size / colour attributes picked from the store's attributes (key, name or type). */
export function detectAttributes(attrs: AttributeInfo[]): { size: number | null; color: number | null } {
  const text = (a: AttributeInfo) => `${a.key} ${a.name}`.toLowerCase();
  const size = attrs.find((a) => /\bsize\b|sizes|مقاس|المقاس/.test(text(a)) && !a.isColor);
  const color = attrs.find((a) => a.isColor) ?? attrs.find((a) => /colou?r|لون|اللون/.test(text(a)));
  return { size: size?.id ?? null, color: color?.id ?? null };
}

/** attribute payload like the dashboard: existing option → option_id; otherwise the text creates a new option. */
export function attributePayload(attributeId: number, option: string, options: OptionInfo[]): Record<string, unknown> | null {
  const label = option.trim();
  if (!attributeId || !label) return null;
  const match = options.find((o) => o.names.includes(label.toLowerCase()));
  return match ? { attribute_id: attributeId, option_id: match.id } : { attribute_id: attributeId, option_id: null, option: label };
}

/** One variant body (same fields as buildVariantCreatePayload in the dashboard). */
export function buildVariantPayload(v: VariantInput, optionsByAttribute: Map<number, OptionInfo[]>): Record<string, unknown> {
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
    attributes: v.attributes
      .map((a) => attributePayload(a.attributeId, a.option, optionsByAttribute.get(a.attributeId) ?? []))
      .filter((a): a is Record<string, unknown> => a !== null),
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
    .map((v) => ({
      id: Number(v?.id),
      sku: String(v?.sku ?? v?.stocks?.[0]?.sku ?? '').trim(),
      isDefault: v?.is_default === true || v?.is_default === 1,
      hasAttributes:
        (Array.isArray(v?.attributes) && v.attributes.length > 0) || (Array.isArray(v?.values) && v.values.length > 0),
    }))
    .filter((v) => v.id > 0);
}

export async function loadWarehouses(client: ApiClient): Promise<{ id: number; name: string }[]> {
  const env = await client.get('/api/merchant/warehouses', { query: { per_page: 200 } });
  return listOf(env)
    .items.filter(isActiveItem)
    .map((w: any) => ({ id: Number(w?.id), name: str(w?.name) || `#${w?.id}` }))
    .filter((w) => w.id > 0);
}
