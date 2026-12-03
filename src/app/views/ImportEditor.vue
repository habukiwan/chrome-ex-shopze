<script setup lang="ts">
import { reactive, ref, computed, onMounted, watch } from 'vue';
import { send } from '../../shared/messages';
import { matchOption, type AttributeInfo, type OptionInfo } from '../../shared/api/variants';
import type { I18n } from '../../shared/api/products';
import {
  effectiveProduct,
  optionKey,
  pickAttributes,
  preflightImport,
  productKind,
  riyaColors,
  textsFor,
  variantPrices,
  variantRows,
  type Dimensions,
  type ImportAssign,
  type ImportEdits,
  type ImportRecord,
  type ImportSettings,
} from '../../shared/riya/sync';
import { issuesFor, validatePrice, type Issue } from '../../shared/validation';
import { hasRequiredDimensions } from '../../shared/api/products';
import { t, loc, fieldLabel, formatIssue } from '../../ui/i18n';
import FieldErrors from '../../ui/FieldErrors.vue';
import { describeError, infoOf } from '../../ui/errors';
import { useLookups } from '../../ui/useLookups';
import type { ApiErrorInfo } from '../../shared/api/errors';
import LookupSelect from './LookupSelect.vue';

const props = defineProps<{ record: ImportRecord }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', all: Record<string, ImportRecord>): void }>();
const { lookups, load } = useLookups();

const eff = effectiveProduct(props.record);
const texts = textsFor(props.record);
const a = props.record.assign ?? {};

const form = reactive({
  name: { ...texts.name },
  short_description: { ...texts.short_description },
  description: { ...texts.description },
  price: eff.price as number | null,
  compareAtPrice: eff.compareAtPrice as number | null,
  totalStock: eff.totalStock as number | null,
  useDefaultCategories: a.categoryIds === undefined,
  categoryIds: [...(a.categoryIds ?? [])],
  useDefaultCollections: a.collectionIds === undefined,
  collectionIds: [...(a.collectionIds ?? [])],
  brand: a.brandId === undefined ? 'default' : a.brandId === null ? 'none' : String(a.brandId),
  status: a.status ?? 'default',
  dims: { weight: null, length: null, width: null, height: null, ...(a.dimensions ?? {}) } as Dimensions,
  kind: (a.productKind ?? 'auto') as 'auto' | 'simple' | 'alternative',
  colorAttr: a.variantAttrs?.colorAttributeId ? String(a.variantAttrs.colorAttributeId) : 'auto',
  sizeAttr: a.variantAttrs?.sizeAttributeId ? String(a.variantAttrs.sizeAttributeId) : 'auto',
  /** optionKey → 'auto' | '<option id>' */
  optionChoice: Object.fromEntries(Object.entries(a.variantAttrs?.options ?? {}).map(([k, v]) => [k, String(v)])) as Record<string, string>,
});
const rows = variantRows(eff);
const autoKind = productKind({ ...props.record, assign: { ...a, productKind: undefined } });
const DIM_KEYS = ['weight', 'length', 'width', 'height'] as const;
const saving = ref(false);
const error = ref<ApiErrorInfo | null>(null);
const dialog = ref<HTMLDialogElement | null>(null);

const defaultCategoryIds = ref<number[]>([]);
const settings = ref<ImportSettings>({ categoryIds: [], status: 'draft' });
const settingsLoaded = ref(false);

// ---------- variant attributes: Riya colour / size → Shopsze attribute + option ----------
const attrs = ref<AttributeInfo[]>([]);
const attrsLoading = ref(false);
const attrsError = ref<ApiErrorInfo | null>(null);
const optionsByAttr = reactive<Record<number, { items: OptionInfo[]; loading: boolean; error: ApiErrorInfo | null }>>({});
const isAlt = computed(() => rows.length > 0 && (form.kind === 'alternative' || (form.kind === 'auto' && autoKind === 'alternative')));
const attrItems = computed(() => attrs.value.map((x) => ({ id: x.id, label: { en: x.name || x.key, ar: x.name || x.key } })));
const selId = (v: string) => (/^\d+$/.test(v) ? Number(v) : null);
const picked = computed(() =>
  pickAttributes(attrs.value, settings.value, { colorAttributeId: selId(form.colorAttr), sizeAttributeId: selId(form.sizeAttr) }),
);
const attrName = (id: number | null) => attrs.value.find((x) => x.id === id)?.name ?? (id ? `#${id}` : '');

type ValueRow = { kind: 'color' | 'size'; value: I18n; attributeId: number | null; key: string };
const valueRows = computed<ValueRow[]>(() => {
  const out: ValueRow[] = [];
  const add = (kind: 'color' | 'size', list: I18n[], attributeId: number | null) => {
    for (const value of list) out.push({ kind, value, attributeId, key: attributeId ? optionKey(attributeId, value) : '' });
  };
  if (rows.some((r) => r.color)) add('color', riyaColors(eff).map((c) => c.name), picked.value.color);
  if (rows.some((r) => r.size)) add('size', (eff.sizes ?? []).map((s) => s.name), picked.value.size);
  return out;
});

async function loadOptions(id: number | null) {
  if (!id || optionsByAttr[id]) return;
  optionsByAttr[id] = { items: [], loading: true, error: null };
  try {
    optionsByAttr[id].items = await send('attributes/options', { attributeId: id });
  } catch (e) {
    optionsByAttr[id].error = infoOf(e);
  } finally {
    optionsByAttr[id].loading = false;
  }
}
watch(
  () => [isAlt.value, picked.value.color, picked.value.size] as const,
  ([alt, c, s]) => {
    if (!alt) return;
    loadOptions(c);
    loadOptions(s);
  },
  { immediate: true },
);
async function loadAttrs() {
  if (attrsLoading.value || attrs.value.length) return;
  attrsLoading.value = true;
  attrsError.value = null;
  try {
    attrs.value = await send('attributes/list', {});
  } catch (e) {
    attrsError.value = infoOf(e);
  } finally {
    attrsLoading.value = false;
  }
}
watch(isAlt, (alt) => alt && loadAttrs(), { immediate: true });

function optionItems(id: number | null) {
  return (id && optionsByAttr[id]?.items.map((o) => ({ id: o.id, label: o.label }))) || [];
}
function autoHint(r: ValueRow): string {
  if (!r.attributeId) return '';
  const hit = matchOption(optionsByAttr[r.attributeId]?.items ?? [], [r.value.en, r.value.ar]);
  return hit ? t('matchedTo', { x: loc(hit.label) }) : t('willCreateOption');
}

onMounted(async () => {
  (['categories', 'collections', 'brands'] as const).forEach((k) => load(k));
  dialog.value?.showModal();
  settings.value = await send('imports/settings/get', {});
  settingsLoaded.value = true;
  defaultCategoryIds.value = settings.value.categoryIds;
  if (form.useDefaultCategories) form.categoryIds = [...defaultCategoryIds.value];
});

// Lists are always editable: changing a selection makes it this product's own value.
function setCategories(ids: number[]) {
  form.categoryIds = ids;
  form.useDefaultCategories = false;
}
function setCollections(ids: number[]) {
  form.collectionIds = ids;
  form.useDefaultCollections = false;
}
function useDefaultCategories(on: boolean) {
  form.useDefaultCategories = on;
  if (on) form.categoryIds = [...defaultCategoryIds.value];
}
function useDefaultCollections(on: boolean) {
  form.useDefaultCollections = on;
  if (on) form.collectionIds = [];
}

const num = (v: string) => (v === '' ? null : Number(v));
const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

function buildEdits(): ImportEdits | null {
  // Only keep what differs from Riya, so later Riya updates still flow into untouched fields.
  const base = textsFor({ ...props.record, edits: undefined });
  const p = props.record.product;
  const e: ImportEdits = {};
  if (!same(form.name, base.name)) e.name = { ...form.name };
  if (!same(form.description, base.description)) e.description = { ...form.description };
  if (!same(form.short_description, base.short_description)) e.short_description = { ...form.short_description };
  if (form.price !== p.price) e.price = form.price;
  if (form.compareAtPrice !== p.compareAtPrice) e.compareAtPrice = form.compareAtPrice;
  if (form.totalStock !== p.totalStock) e.totalStock = form.totalStock;
  return Object.keys(e).length ? e : null;
}

function buildAssign(): ImportAssign | null {
  const out: ImportAssign = {};
  if (!form.useDefaultCategories) out.categoryIds = [...form.categoryIds];
  if (!form.useDefaultCollections) out.collectionIds = [...form.collectionIds];
  if (form.brand === 'none') out.brandId = null;
  else if (form.brand !== 'default') out.brandId = Number(form.brand);
  if (form.status === 'draft' || form.status === 'published') out.status = form.status;
  if (DIM_KEYS.some((k) => form.dims[k] !== null)) out.dimensions = { ...form.dims };
  if (form.kind !== 'auto') out.productKind = form.kind;
  const options: Record<string, number> = {};
  for (const r of valueRows.value) {
    const id = selId(form.optionChoice[r.key] ?? 'auto');
    if (r.key && id) options[r.key] = id;
  }
  const colorAttributeId = selId(form.colorAttr);
  const sizeAttributeId = selId(form.sizeAttr);
  if (colorAttributeId || sizeAttributeId || Object.keys(options).length) out.variantAttrs = { colorAttributeId, sizeAttributeId, options };
  return Object.keys(out).length ? out : null;
}

async function save() {
  if (hardIssues.value.length) {
    focusFirstInvalid();
    return;
  }
  saving.value = true;
  error.value = null;
  try {
    const all = await send('imports/edit', { sku: props.record.product.sku, edits: buildEdits(), assign: buildAssign() });
    emit('saved', all);
    close();
  } catch (e) {
    error.value = infoOf(e);
  } finally {
    saving.value = false;
  }
}

function resetToRiya() {
  const base = textsFor({ ...props.record, edits: undefined });
  const p = props.record.product;
  Object.assign(form, {
    name: { ...base.name },
    short_description: { ...base.short_description },
    description: { ...base.description },
    price: p.price,
    compareAtPrice: p.compareAtPrice,
    totalStock: p.totalStock,
  });
}

// ---------- validation (same rules as the send preflight) ----------
/** Fields this dialog can fix; issues on other fields (images, SKU, variants) are shown as warnings. */
const EDITABLE = ['name', 'short_description', 'description', 'price', 'compare_at_price', 'total_stock', 'weight', 'length', 'width', 'height', 'category_ids'];
const isEditable = (field: string) => EDITABLE.some((k) => field === k || field.startsWith(k + '.'));
const issues = computed<Issue[]>(() => {
  if (!settingsLoaded.value) return [];
  const draft: ImportRecord = { ...props.record, edits: buildEdits() ?? undefined, assign: buildAssign() ?? undefined };
  const out = preflightImport(draft, settings.value);
  // Riya often repeats the price as compare-at (dropped when sending); only a value typed here is checked.
  const p = props.record.product;
  if (form.compareAtPrice !== p.compareAtPrice && form.compareAtPrice !== null && form.price !== null) {
    out.push(...validatePrice({ price: form.price, compare_at_price: form.compareAtPrice }, { simple: productKind(draft) === 'simple' }).filter((i) => i.field === 'compare_at_price'));
  }
  return out;
});
const hardIssues = computed(() => issues.value.filter((i) => isEditable(i.field)));
const softIssues = computed(() => issues.value.filter((i) => !isEditable(i.field)));
const fe = (field: string) => issuesFor(hardIssues.value, field).map(formatIssue);
const fid = (field: string) => `ie-${field.replace(/\./g, '-')}`;
const eid = (field: string) => `${fid(field)}-err`;
function aria(field: string, required = false) {
  const bad = fe(field).length > 0;
  return {
    id: fid(field),
    class: { invalid: bad },
    'aria-invalid': bad ? ('true' as const) : undefined,
    'aria-describedby': bad ? eid(field) : undefined,
    'aria-required': required ? ('true' as const) : undefined,
  };
}
function focusFirstInvalid() {
  const first = hardIssues.value[0];
  if (!first) return;
  const el = document.getElementById(fid(first.field)) ?? document.getElementById(fid(first.field.split('.')[0]));
  const target = el && ((el.matches('input, select, textarea') ? el : el.querySelector('input, select, textarea')) as HTMLElement | null);
  (target ?? el)?.focus();
}

function close() {
  dialog.value?.close();
  emit('close');
}
</script>

<template>
  <dialog ref="dialog" class="editor" @cancel.prevent="close">
    <form class="stack" @submit.prevent="save">
      <div class="row spread">
        <h2 style="margin: 0">{{ t('editImport') }} <span class="muted small ltr">{{ record.product.sku }}</span></h2>
        <button type="button" :aria-label="t('cancel')" @click="close">✕</button>
      </div>

      <div class="grid2">
        <label class="field"><span>{{ t('nameEn') }}<span class="req" aria-hidden="true">*</span></span>
          <input v-model="form.name.en" type="text" dir="ltr" v-bind="aria('name.en', true)" />
          <FieldErrors :id="eid('name.en')" :msgs="fe('name.en')" />
        </label>
        <label class="field"><span>{{ t('nameAr') }}<span class="req" aria-hidden="true">*</span></span>
          <input v-model="form.name.ar" type="text" dir="rtl" v-bind="aria('name.ar', true)" />
          <FieldErrors :id="eid('name.ar')" :msgs="fe('name.ar')" />
        </label>
        <label class="field"><span>{{ t('shortEn') }}</span><textarea v-model="form.short_description.en" dir="ltr" rows="3"></textarea></label>
        <label class="field"><span>{{ t('shortAr') }}</span><textarea v-model="form.short_description.ar" dir="rtl" rows="3"></textarea></label>
        <label class="field"><span>{{ t('descEn') }}</span>
          <textarea v-model="form.description.en" dir="ltr" rows="5" v-bind="aria('description.en')"></textarea>
          <FieldErrors :id="eid('description.en')" :msgs="fe('description.en')" />
        </label>
        <label class="field"><span>{{ t('descAr') }}</span>
          <textarea v-model="form.description.ar" dir="rtl" rows="5" v-bind="aria('description.ar')"></textarea>
          <FieldErrors :id="eid('description.ar')" :msgs="fe('description.ar')" />
        </label>
      </div>

      <div class="grid4">
        <label class="field"><span>{{ t('priceLabel') }}<span class="req" aria-hidden="true">*</span></span>
          <input :value="form.price ?? ''" type="number" inputmode="decimal" min="0" step="0.01" v-bind="aria('price', true)" @input="form.price = num(($event.target as HTMLInputElement).value)" />
          <FieldErrors :id="eid('price')" :msgs="fe('price')" />
        </label>
        <label class="field"><span>{{ t('compareAt') }}</span>
          <input :value="form.compareAtPrice ?? ''" type="number" inputmode="decimal" min="0" step="0.01" v-bind="aria('compare_at_price')" @input="form.compareAtPrice = num(($event.target as HTMLInputElement).value)" />
          <FieldErrors :id="eid('compare_at_price')" :msgs="fe('compare_at_price')" />
        </label>
        <label class="field"><span>{{ t('totalStock') }}</span>
          <input :value="form.totalStock ?? ''" type="number" inputmode="numeric" min="0" step="1" v-bind="aria('total_stock')" @input="form.totalStock = num(($event.target as HTMLInputElement).value)" />
          <FieldErrors :id="eid('total_stock')" :msgs="fe('total_stock')" />
        </label>
        <label class="field"><span>{{ t('status') }}</span>
          <select v-model="form.status">
            <option value="default">{{ t('useDefault') }}</option>
            <option value="draft">{{ t('draft') }}</option>
            <option value="published">{{ t('published') }}</option>
          </select>
        </label>
      </div>

      <div>
        <div class="row spread">
          <label class="small" style="font-weight: 600" for="ie-kind">{{ t('productType') }}</label>
          <select id="ie-kind" v-model="form.kind" style="width: auto">
            <option value="auto">{{ t('autoDetect') }} ({{ autoKind === 'alternative' ? t('kindAlternative', { n: rows.length }) : t('kindSimple') }})</option>
            <option value="simple">{{ t('kindSimple') }}</option>
            <option value="alternative" :disabled="!rows.length">{{ t('kindAlternative', { n: rows.length }) }}</option>
          </select>
        </div>
        <table v-if="rows.length && (form.kind === 'alternative' || (form.kind === 'auto' && autoKind === 'alternative'))" class="small" style="margin-top: 6px">
          <thead>
            <tr><th>{{ t('name') }}</th><th>{{ t('colorCol') }}</th><th>{{ t('sizeCol') }}</th><th>{{ t('sku') }}</th><th>{{ t('price') }}</th><th>{{ t('stock') }}</th><th>{{ t('barcode') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.sku">
              <td>{{ loc(r.name) }}</td>
              <td><bdi>{{ r.color ? loc(r.color) : '—' }}</bdi></td>
              <td><bdi>{{ r.size ? loc(r.size) : '—' }}</bdi></td>
              <td class="ltr">{{ r.sku }}</td>
              <td class="nowrap">
                {{ variantPrices({ ...eff, price: form.price, compareAtPrice: form.compareAtPrice }).salePrice ?? variantPrices({ ...eff, price: form.price, compareAtPrice: form.compareAtPrice }).price }}
                <s v-if="variantPrices({ ...eff, price: form.price, compareAtPrice: form.compareAtPrice }).salePrice" class="muted">{{ variantPrices({ ...eff, price: form.price, compareAtPrice: form.compareAtPrice }).price }}</s>
              </td>
              <td>{{ r.stock }}</td>
              <td class="ltr">{{ r.barcode }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <fieldset v-if="isAlt" class="group">
        <legend>{{ t('variantAttributes') }}</legend>
        <p class="muted small" style="margin: 0 0 8px">{{ t('variantAttributesHelp') }}</p>
        <p v-if="attrsError" class="alert err small">{{ describeError(attrsError) }}</p>
        <div class="grid2">
          <div v-if="rows.some((r) => r.color)" class="field"><span id="ie-color-attr">{{ t('colorAttribute') }}</span>
            <LookupSelect
              v-model="form.colorAttr"
              :items="attrItems"
              :loading="attrsLoading"
              :extra="[{ value: 'auto', label: `${t('autoDetect')}${form.colorAttr === 'auto' && picked.color ? ` (${attrName(picked.color)})` : ''}` }]"
              aria-labelledby="ie-color-attr"
            />
          </div>
          <div v-if="rows.some((r) => r.size)" class="field"><span id="ie-size-attr">{{ t('sizeAttribute') }}</span>
            <LookupSelect
              v-model="form.sizeAttr"
              :items="attrItems"
              :loading="attrsLoading"
              :extra="[{ value: 'auto', label: `${t('autoDetect')}${form.sizeAttr === 'auto' && picked.size ? ` (${attrName(picked.size)})` : ''}` }]"
              aria-labelledby="ie-size-attr"
            />
          </div>
        </div>
        <p v-if="picked.color && picked.size && picked.color === picked.size && rows.some((r) => r.color)" class="alert err small" role="alert">
          {{ t('colorAttribute') }} = {{ t('sizeAttribute') }} ({{ attrName(picked.size) }})
        </p>
        <table class="small" style="margin-top: 8px">
          <thead>
            <tr><th>{{ t('riyaValue') }}</th><th>{{ t('attributes') }}</th><th>{{ t('shopszeOption') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in valueRows" :key="r.kind + loc(r.value)">
              <td><bdi>{{ loc(r.value) }}</bdi></td>
              <td>{{ r.attributeId ? attrName(r.attributeId) : t('noAttribute') }}</td>
              <td style="min-inline-size: 240px">
                <template v-if="r.attributeId">
                  <LookupSelect
                    :model-value="form.optionChoice[r.key] ?? 'auto'"
                    :items="optionItems(r.attributeId)"
                    :loading="optionsByAttr[r.attributeId]?.loading"
                    :extra="[{ value: 'auto', label: t('autoMatch') }]"
                    :aria-label="`${t('shopszeOption')}: ${loc(r.value)}`"
                    @update:model-value="form.optionChoice[r.key] = $event as string"
                  />
                  <span v-if="(form.optionChoice[r.key] ?? 'auto') === 'auto'" class="muted small">{{ autoHint(r) }}</span>
                  <span v-if="optionsByAttr[r.attributeId]?.error" class="small" style="color: var(--danger)">{{ describeError(optionsByAttr[r.attributeId].error!) }}</span>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </fieldset>

      <fieldset class="group">
        <legend>{{ t('dimensions') }}</legend>
        <div class="grid4">
          <label v-for="k in DIM_KEYS" :key="k" class="field">
            <span>{{ t(k) }}</span>
            <input :value="form.dims[k] ?? ''" type="number" inputmode="decimal" min="0" step="0.01" v-bind="aria(k)" @input="form.dims[k] = num(($event.target as HTMLInputElement).value)" />
            <FieldErrors :id="eid(k)" :msgs="fe(k)" />
          </label>
        </div>
        <p v-if="form.status === 'published' && !hasRequiredDimensions(form.dims)" class="small" role="status" style="color: var(--warn); margin: 4px 0 0">{{ t('needDimensions') }}</p>
      </fieldset>

      <div :id="fid('category_ids')" role="group" aria-labelledby="ie-cat-label" :aria-describedby="fe('category_ids').length ? eid('category_ids') : 'ie-cat-note'">
        <div class="row spread">
          <span id="ie-cat-label" class="small" style="font-weight: 600">{{ t('categories') }}<span v-if="record.sync.shopszeId === null" class="req" aria-hidden="true">*</span></span>
          <label class="row small">
            <input type="checkbox" :checked="form.useDefaultCategories" @change="useDefaultCategories(($event.target as HTMLInputElement).checked)" />
            {{ t('useDefault') }}
          </label>
        </div>
        <LookupSelect
          multiple
          :model-value="form.categoryIds"
          :items="lookups.categories.items"
          :loading="lookups.categories.loading"
          :invalid="fe('category_ids').length > 0"
          aria-labelledby="ie-cat-label"
          @update:model-value="setCategories($event as number[])"
        />
        <p id="ie-cat-note" class="note">{{ t('categoriesAppendNote') }}</p>
        <FieldErrors :id="eid('category_ids')" :msgs="fe('category_ids')" />
      </div>
      <div>
        <div class="row spread">
          <span class="small" style="font-weight: 600">{{ t('collections') }} <span class="muted">({{ t('manualOnly') }})</span></span>
          <label class="row small">
            <input type="checkbox" :checked="form.useDefaultCollections" @change="useDefaultCollections(($event.target as HTMLInputElement).checked)" />
            {{ t('keepCurrent') }}
          </label>
        </div>
        <p v-if="lookups.collections.loading" class="muted small">{{ t('loading') }}</p>
        <p v-else-if="lookups.collections.error" class="alert err small">{{ describeError(lookups.collections.error) }}</p>
        <p v-else-if="!lookups.collections.items.length" class="muted small">{{ t('noCollections') }}</p>
        <LookupSelect
          v-else
          multiple
          :model-value="form.collectionIds"
          :items="lookups.collections.items"
          :aria-label="t('collections')"
          @update:model-value="setCollections($event as number[])"
        />
      </div>
      <div class="field"><span id="ie-brand">{{ t('brand') }}</span>
        <LookupSelect
          v-model="form.brand"
          :items="lookups.brands.items"
          :loading="lookups.brands.loading"
          :extra="[{ value: 'default', label: t('keepCurrent') }, { value: 'none', label: t('none') }]"
          aria-labelledby="ie-brand"
        />
        <span v-if="record.product.brand" class="muted small">{{ t('riyaBrand') }}: {{ loc(record.product.brand) }}</span>
      </div>

      <div v-if="softIssues.length" class="alert warn">
        {{ t('blocksSending') }}
        <ul class="issues">
          <li v-for="i in softIssues" :key="i.field + i.code">{{ fieldLabel(i.field) }}: {{ formatIssue(i) }}</li>
        </ul>
      </div>
      <div v-if="hardIssues.length" class="alert err" role="alert">
        {{ t('fixBeforeSave') }}
        <ul class="issues">
          <li v-for="i in hardIssues" :key="i.field + i.code">{{ fieldLabel(i.field) }}: {{ formatIssue(i) }}</li>
        </ul>
      </div>
      <div v-if="error" class="alert err" role="alert">{{ describeError(error) }}</div>
      <div class="row spread">
        <button type="button" class="link" @click="resetToRiya">{{ t('resetToRiya') }}</button>
        <div class="row">
          <button type="button" @click="close">{{ t('cancel') }}</button>
          <button type="submit" class="primary" :disabled="saving" :aria-busy="saving ? 'true' : undefined">
            <span v-if="saving" class="spinner" aria-hidden="true"></span>{{ saving ? t('saving') : t('saveChanges') }}
          </button>
        </div>
      </div>
    </form>
  </dialog>
</template>

<style>
dialog.editor {
  width: min(900px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 20px;
  background: var(--surface);
  color: var(--text);
}
dialog.editor::backdrop { background: rgba(15, 23, 42, 0.45); }
</style>
