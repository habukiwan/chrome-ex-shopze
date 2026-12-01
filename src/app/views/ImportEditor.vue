<script setup lang="ts">
import { reactive, ref, computed, onMounted } from 'vue';
import { send } from '../../shared/messages';
import {
  effectiveProduct,
  preflightImport,
  productKind,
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
import IdChecks from './IdChecks.vue';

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
            <tr><th>{{ t('name') }}</th><th>{{ t('sku') }}</th><th>{{ t('price') }}</th><th>{{ t('stock') }}</th><th>{{ t('barcode') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.sku">
              <td>{{ loc(r.name) }}</td>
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
        <p v-if="lookups.categories.loading" class="muted small">{{ t('loading') }}</p>
        <IdChecks :model-value="form.categoryIds" :items="lookups.categories.items" @update:model-value="setCategories" />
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
        <IdChecks v-else :model-value="form.collectionIds" :items="lookups.collections.items" @update:model-value="setCollections" />
      </div>
      <label class="field"><span>{{ t('brand') }}</span>
        <select v-model="form.brand">
          <option value="default">{{ t('keepCurrent') }}</option>
          <option value="none">{{ t('none') }}</option>
          <option v-for="b in lookups.brands.items" :key="b.id" :value="String(b.id)">{{ loc(b.label) }}</option>
        </select>
        <span v-if="record.product.brand" class="muted small">{{ t('riyaBrand') }}: {{ loc(record.product.brand) }}</span>
      </label>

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
