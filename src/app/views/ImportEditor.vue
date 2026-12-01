<script setup lang="ts">
import { reactive, ref, onMounted } from 'vue';
import { send } from '../../shared/messages';
import { effectiveProduct, productKind, textsFor, variantPrices, variantRows, type Dimensions, type ImportAssign, type ImportEdits, type ImportRecord } from '../../shared/riya/sync';
import { hasRequiredDimensions } from '../../shared/api/products';
import { t, loc } from '../../ui/i18n';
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

onMounted(async () => {
  (['categories', 'collections', 'brands'] as const).forEach((k) => load(k));
  dialog.value?.showModal();
  defaultCategoryIds.value = (await send('imports/settings/get', {})).categoryIds;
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
        <label class="field"><span>{{ t('nameEn') }}</span><input v-model="form.name.en" type="text" dir="ltr" /></label>
        <label class="field"><span>{{ t('nameAr') }}</span><input v-model="form.name.ar" type="text" dir="rtl" /></label>
        <label class="field"><span>{{ t('shortEn') }}</span><textarea v-model="form.short_description.en" dir="ltr" rows="3"></textarea></label>
        <label class="field"><span>{{ t('shortAr') }}</span><textarea v-model="form.short_description.ar" dir="rtl" rows="3"></textarea></label>
        <label class="field"><span>{{ t('descEn') }}</span><textarea v-model="form.description.en" dir="ltr" rows="5"></textarea></label>
        <label class="field"><span>{{ t('descAr') }}</span><textarea v-model="form.description.ar" dir="rtl" rows="5"></textarea></label>
      </div>

      <div class="grid4">
        <label class="field"><span>{{ t('price') }}</span><input :value="form.price ?? ''" type="number" min="0" step="0.01" @input="form.price = num(($event.target as HTMLInputElement).value)" /></label>
        <label class="field"><span>{{ t('compareAt') }}</span><input :value="form.compareAtPrice ?? ''" type="number" min="0" step="0.01" @input="form.compareAtPrice = num(($event.target as HTMLInputElement).value)" /></label>
        <label class="field"><span>{{ t('totalStock') }}</span><input :value="form.totalStock ?? ''" type="number" min="0" step="1" @input="form.totalStock = num(($event.target as HTMLInputElement).value)" /></label>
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
          <span class="small" style="font-weight: 600">{{ t('productType') }}</span>
          <select v-model="form.kind" style="width: auto">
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

      <div>
        <div class="small" style="font-weight: 600">{{ t('dimensions') }}</div>
        <div class="grid4">
          <label v-for="k in DIM_KEYS" :key="k" class="field">
            <span>{{ t(k) }}</span>
            <input :value="form.dims[k] ?? ''" type="number" min="0" step="0.01" @input="form.dims[k] = num(($event.target as HTMLInputElement).value)" />
          </label>
        </div>
        <p v-if="form.status === 'published' && !hasRequiredDimensions(form.dims)" class="small" style="color: var(--warn); margin: 4px 0 0">{{ t('needDimensions') }}</p>
      </div>

      <div>
        <div class="row spread">
          <span class="small" style="font-weight: 600">{{ t('categories') }}</span>
          <label class="row small">
            <input type="checkbox" :checked="form.useDefaultCategories" @change="useDefaultCategories(($event.target as HTMLInputElement).checked)" />
            {{ t('useDefault') }}
          </label>
        </div>
        <p v-if="lookups.categories.loading" class="muted small">{{ t('loading') }}</p>
        <IdChecks :model-value="form.categoryIds" :items="lookups.categories.items" @update:model-value="setCategories" />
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

      <div v-if="error" class="alert err">{{ describeError(error) }}</div>
      <div class="row spread">
        <button type="button" class="link" @click="resetToRiya">{{ t('resetToRiya') }}</button>
        <div class="row">
          <button type="button" @click="close">{{ t('cancel') }}</button>
          <button type="submit" class="primary" :disabled="saving">{{ saving ? t('saving') : t('saveChanges') }}</button>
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
