<script setup lang="ts">
import { ref, reactive, computed, onMounted, nextTick, watch } from 'vue';
import { send } from '../../shared/messages';
import {
  SHIPPING_SERVICE_TYPES,
  emptyDetails,
  emptyInventory,
  type InventoryForm,
  type PriceForm,
  type ProductDetailsForm,
  type ProductStatus,
} from '../../shared/api/products';
import { errorsFor, type ApiErrorInfo } from '../../shared/api/errors';
import {
  dedupeIssues,
  issuesFor,
  validateDetails,
  validateImageFile,
  validateInventory,
  validatePrice,
  validatePublish,
  type Issue,
} from '../../shared/validation';
import { t, loc, tParts, fieldLabel, formatIssue, type MsgKey } from '../../ui/i18n';
import { describeError, infoOf } from '../../ui/errors';
import { useLookups } from '../../ui/useLookups';
import FieldErrors from '../../ui/FieldErrors.vue';
import LookupSelect from './LookupSelect.vue';

const props = defineProps<{ productId: number | null }>();
const emit = defineEmits<{ (e: 'back'): void; (e: 'created', id: number): void }>();
const { lookups, load } = useLookups();

type Step = 'details' | 'price' | 'inventory' | 'publish';

const details = reactive<ProductDetailsForm>(emptyDetails());
const price = reactive<PriceForm>({ price: null, compare_at_price: null });
const inventory = reactive<InventoryForm>(emptyInventory());
const id = ref<number | null>(props.productId);
const editable = ref(true);
const productType = ref('physical');
const hasVariants = ref(false);
const loading = ref(false);
const loadError = ref<ApiErrorInfo | null>(null);
const saving = ref(false);
const uploading = ref(false);
const uploadError = ref<ApiErrorInfo | null>(null);
/** Files rejected before upload (type / size / dimensions). */
const uploadIssues = ref<{ file: string; msgs: string[] }[]>([]);
const stepErrors = reactive<Record<Step, ApiErrorInfo | null>>({ details: null, price: null, inventory: null, publish: null });
/** Status the product had when loaded (edit) — details are saved with it until the final publish/draft step. */
const loadedStatus = ref<ProductStatus>('draft');
const targetStatus = ref<ProductStatus>('draft');
/** Steps still to run. For a new product: details → price → inventory; never creates twice. */
const pendingSteps = ref<Step[]>([]);
/** All steps of the current save (for the progress indicator). */
const planSteps = ref<Step[]>([]);
const runningStep = ref<Step | null>(null);
const notice = ref('');
/** Client-side validation issues (same API keys as server 422 errors). */
const clientIssues = ref<Issue[]>([]);

const isEdit = computed(() => props.productId !== null);
const title = computed(() => (isEdit.value ? t('editProduct') : t('newProduct')));

async function loadProduct() {
  if (props.productId === null) return;
  loading.value = true;
  loadError.value = null;
  try {
    const p = await send('products/load', { id: props.productId });
    Object.assign(details, p.details);
    Object.assign(price, p.price);
    Object.assign(inventory, p.inventory);
    editable.value = p.editable;
    productType.value = p.productType;
    hasVariants.value = p.hasVariants;
    loadedStatus.value = p.details.status;
  } catch (e) {
    loadError.value = infoOf(e);
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  (['categories', 'collections', 'brands', 'hs-codes'] as const).forEach((k) => load(k));
  loadProduct();
});

// ---------- media ----------
async function fileToBase64(f: File): Promise<string> {
  const buf = new Uint8Array(await f.arrayBuffer());
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode(...buf.subarray(i, i + chunk));
  return btoa(bin);
}
async function imageSize(f: File): Promise<{ width: number; height: number } | null> {
  try {
    const b = await createImageBitmap(f);
    const r = { width: b.width, height: b.height };
    b.close();
    return r;
  } catch {
    return null;
  }
}
async function onFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  if (!files.length) return;
  uploading.value = true;
  uploadError.value = null;
  uploadIssues.value = [];
  try {
    for (const f of files) {
      // Same rules as the upload endpoint: rejected files are never sent.
      const dims = f.type.startsWith('image/') ? await imageSize(f) : null;
      const issues = validateImageFile({ type: f.type, size: f.size, width: dims?.width, height: dims?.height });
      if (issues.length) {
        uploadIssues.value.push({ file: f.name, msgs: issues.map(formatIssue) });
        continue;
      }
      const r = await send('files/upload', { name: f.name, type: f.type, base64: await fileToBase64(f) });
      details.media.push({ file_path: r.path, url: r.url, is_default: details.media.length === 0, sort_order: details.media.length });
    }
  } catch (e) {
    uploadError.value = infoOf(e);
  } finally {
    uploading.value = false;
  }
}
function makeDefault(i: number) {
  details.media.forEach((m, j) => (m.is_default = i === j));
}
function move(i: number, d: -1 | 1) {
  const j = i + d;
  if (j < 0 || j >= details.media.length) return;
  const [m] = details.media.splice(i, 1);
  details.media.splice(j, 0, m);
}
function removeMedia(i: number) {
  const wasDefault = details.media[i].is_default;
  details.media.splice(i, 1);
  if (wasDefault && details.media[0]) details.media[0].is_default = true;
}

// ---------- multi-selects ----------
function toggleShipping(v: (typeof SHIPPING_SERVICE_TYPES)[number]) {
  const list = details.shipping_service_types ? [...details.shipping_service_types] : [];
  const i = list.indexOf(v);
  i >= 0 ? list.splice(i, 1) : list.push(v);
  details.shipping_service_types = list.length ? list : null;
}

// ---------- errors & a11y ----------
const STEP_ORDER: Step[] = ['details', 'price', 'inventory', 'publish'];
/** Client issues + server 422 errors of every step (the publish PUT reports details fields). */
function fe(field: string): string[] {
  const client = issuesFor(clientIssues.value, field).map(formatIssue);
  const server = STEP_ORDER.flatMap((s) => errorsFor(stepErrors[s]?.fieldErrors, field));
  return [...new Set([...client, ...server])];
}
const fid = (field: string) => `f-${field.replace(/\./g, '-')}`;
const eid = (field: string) => `${fid(field)}-err`;
/** id / invalid state / error link for one input. */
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
/** Visual order of fields, for focusing the first invalid one. */
const FIELD_ORDER = [
  'name.en', 'name.ar', 'short_description.en', 'short_description.ar', 'description.en', 'description.ar',
  'brand_id', 'harmonized_system_code_id', 'media', 'shipping_service_types', 'category_ids', 'collection_ids',
  'price', 'compare_at_price', 'total_stock', 'sku', 'barcode', 'manufacturer_code',
  'weight', 'length', 'width', 'height', 'show_low_stock',
];
function focusField(field: string) {
  const key = FIELD_ORDER.find((k) => field === k || field.startsWith(k + '.')) ?? field;
  const el = document.getElementById(fid(key));
  if (!el) return;
  const target = (el.matches('input, select, textarea') ? el : el.querySelector('input, select, textarea, button')) as HTMLElement | null;
  el.scrollIntoView({ block: 'center' });
  (target ?? el).focus();
}
async function focusFirstInvalid() {
  await nextTick();
  const f = FIELD_ORDER.find((k) => fe(k).length);
  if (f) focusField(f);
}

// ---------- save ----------
function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

async function runStep(step: Step): Promise<boolean> {
  stepErrors[step] = null;
  try {
    if (step === 'details') {
      if (id.value === null) {
        // Like the dashboard: a new product is always created as draft; publishing is a final step.
        const r = await send('products/create', { details: plain({ ...details, status: 'draft' as const }) });
        id.value = r.id; // kept: a later failure never causes a second create
        loadedStatus.value = 'draft';
      } else {
        const status = targetStatus.value === 'draft' ? 'draft' : loadedStatus.value;
        await send('products/updateDetails', { id: id.value, details: plain({ ...details, status }) });
        loadedStatus.value = status;
      }
    } else if (step === 'publish') {
      await send('products/updateDetails', { id: id.value!, details: plain({ ...details, status: 'published' as const }) });
      loadedStatus.value = 'published';
    } else if (step === 'price') {
      await send('products/updatePrice', { id: id.value!, price: plain(price) });
    } else {
      await send('products/updateInventory', { id: id.value!, inventory: plain(inventory), hasVariants: hasVariants.value });
    }
    pendingSteps.value = pendingSteps.value.filter((s) => s !== step);
    return true;
  } catch (e) {
    stepErrors[step] = infoOf(e);
    return false;
  }
}

async function runPending() {
  saving.value = true;
  notice.value = '';
  let failed = false;
  try {
    for (const step of [...pendingSteps.value]) {
      runningStep.value = step;
      if (!(await runStep(step))) {
        failed = true;
        break;
      }
    }
    if (!failed) {
      if (!isEdit.value && id.value !== null) {
        emit('created', id.value);
        return;
      }
      notice.value = t('saved');
    }
  } finally {
    saving.value = false;
    runningStep.value = null;
  }
  if (failed) focusFirstInvalid();
}

function validate(status: ProductStatus): Issue[] {
  const issues = [...validateDetails(details, { create: id.value === null })];
  if (!hasVariants.value) issues.push(...validatePrice(price, { simple: true }), ...validateInventory(inventory));
  if (status === 'published') issues.push(...validatePublish({ price: price.price, hasVariants: hasVariants.value, inventory }));
  return dedupeIssues(issues);
}

// Once errors are shown, re-check as the user edits so fixed fields clear right away.
watch(
  [details, price, inventory],
  () => {
    if (clientIssues.value.length) clientIssues.value = validate(targetStatus.value);
  },
  { deep: true },
);

function save(status: ProductStatus) {
  notice.value = '';
  targetStatus.value = status;
  // Validate everything before any API call.
  clientIssues.value = validate(status);
  if (clientIssues.value.length) {
    focusFirstInvalid();
    return;
  }
  STEP_ORDER.forEach((s) => (stepErrors[s] = null));
  details.status = status;
  const steps: Step[] = hasVariants.value ? ['details'] : ['details', 'price', 'inventory'];
  if (status === 'published') steps.push('publish');
  pendingSteps.value = steps;
  planSteps.value = [...steps];
  runPending();
}

const anyError = computed(() => STEP_ORDER.map((s) => stepErrors[s]).find(Boolean) ?? null);
const failedStep = computed<Step | null>(() => STEP_ORDER.find((s) => stepErrors[s]) ?? null);
const createdButIncomplete = computed(() => !isEdit.value && id.value !== null && pendingSteps.value.length > 0 && !!anyError.value);
const stepState = (s: Step) =>
  stepErrors[s] ? 'failed' : runningStep.value === s ? 'running' : pendingSteps.value.includes(s) ? 'waiting' : 'done';
const STEP_STATE_LABEL: Record<string, MsgKey> = { failed: 'stepFailedShort', running: 'stepRunning', waiting: 'stepWaiting', done: 'stepDone' };
const numInput = (v: string) => (v === '' ? null : Number(v));
const disabled = computed(() => !editable.value || saving.value);
const DIMS = ['weight', 'length', 'width', 'height'] as const;
const updating = computed(() => tParts('modeUpdating', 'id'));
</script>

<template>
  <div class="stack">
    <div class="row spread">
      <h2 style="margin: 0">{{ title }} <span v-if="id" class="muted small"><bdi dir="ltr">#{{ id }}</bdi></span></h2>
      <button @click="emit('back')">{{ t('backToList') }}</button>
    </div>

    <p v-if="loading" class="muted" aria-busy="true"><span class="spinner" aria-hidden="true"></span> {{ t('loading') }}</p>
    <div v-else-if="loadError" class="alert err" role="alert">
      {{ describeError(loadError) }} <button @click="loadProduct">{{ t('retry') }}</button>
    </div>

    <template v-else>
      <div class="mode-banner" :class="{ update: id !== null }">
        <template v-if="id !== null">{{ updating[0] }}<bdi dir="ltr">#{{ id }}</bdi>{{ updating[1] }}</template>
        <template v-else>{{ t('modeCreating') }}</template>
      </div>
      <div v-if="!editable" class="alert warn">{{ t('readOnly') }} ({{ productType }})</div>

      <!-- Product Details -->
      <section class="card stack" aria-labelledby="h-details">
        <h2 id="h-details">{{ t('details') }}</h2>
        <fieldset class="group stack" :disabled="disabled">
          <div class="grid2">
            <label class="field"><span>{{ t('nameEn') }}<span class="req" aria-hidden="true">*</span></span>
              <input v-model="details.name.en" type="text" dir="ltr" v-bind="aria('name.en', true)" />
              <FieldErrors :id="eid('name.en')" :msgs="fe('name.en')" />
            </label>
            <label class="field"><span>{{ t('nameAr') }}<span class="req" aria-hidden="true">*</span></span>
              <input v-model="details.name.ar" type="text" dir="rtl" v-bind="aria('name.ar', true)" />
              <FieldErrors :id="eid('name.ar')" :msgs="fe('name.ar')" />
            </label>
            <label class="field"><span>{{ t('shortEn') }}</span>
              <textarea v-model="details.short_description.en" dir="ltr" v-bind="aria('short_description.en')"></textarea>
              <FieldErrors :id="eid('short_description.en')" :msgs="fe('short_description.en')" />
            </label>
            <label class="field"><span>{{ t('shortAr') }}</span>
              <textarea v-model="details.short_description.ar" dir="rtl" v-bind="aria('short_description.ar')"></textarea>
              <FieldErrors :id="eid('short_description.ar')" :msgs="fe('short_description.ar')" />
            </label>
            <label class="field"><span>{{ t('descEn') }}<span v-if="!isEdit" class="req" aria-hidden="true">*</span></span>
              <textarea v-model="details.description.en" dir="ltr" rows="6" v-bind="aria('description.en', !isEdit)"></textarea>
              <FieldErrors :id="eid('description.en')" :msgs="fe('description.en')" />
            </label>
            <label class="field"><span>{{ t('descAr') }}<span v-if="!isEdit" class="req" aria-hidden="true">*</span></span>
              <textarea v-model="details.description.ar" dir="rtl" rows="6" v-bind="aria('description.ar', !isEdit)"></textarea>
              <FieldErrors :id="eid('description.ar')" :msgs="fe('description.ar')" />
            </label>
            <div class="field"><span :id="fid('brand_id') + '-l'">{{ t('brand') }}</span>
              <LookupSelect
                :id="fid('brand_id')"
                :model-value="details.brand_id == null ? 'none' : String(details.brand_id)"
                :items="lookups.brands.items"
                :loading="lookups.brands.loading"
                :extra="[{ value: 'none', label: t('none') }]"
                :invalid="fe('brand_id').length > 0"
                :aria-labelledby="fid('brand_id') + '-l'"
                :aria-describedby="fe('brand_id').length ? eid('brand_id') : undefined"
                @update:model-value="details.brand_id = $event === 'none' ? null : Number($event)"
              />
              <FieldErrors :id="eid('brand_id')" :msgs="fe('brand_id')" />
            </div>
            <label class="field"><span>{{ t('hsCode') }}</span>
              <select v-model="details.harmonized_system_code_id" v-bind="aria('harmonized_system_code_id')">
                <option :value="null">{{ t('none') }}</option>
                <option v-for="h in lookups['hs-codes'].items" :key="h.id" :value="h.id">{{ loc(h.label) }}</option>
              </select>
              <FieldErrors :id="eid('harmonized_system_code_id')" :msgs="fe('harmonized_system_code_id')" />
            </label>
          </div>

          <fieldset :id="fid('media')" class="group" :aria-describedby="fe('media').length ? eid('media') : undefined">
            <legend>{{ t('media') }}<span class="req" aria-hidden="true">*</span><span class="sr-only"> ({{ t('required') }})</span></legend>
            <label class="row">
              <span class="badge" aria-hidden="true">
                <span v-if="uploading" class="spinner"></span>{{ uploading ? t('uploading') : t('uploadImages') }}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                :aria-label="t('uploadImages')"
                :aria-busy="uploading ? 'true' : undefined"
                :disabled="uploading || disabled"
                @change="onFiles"
              />
            </label>
            <p class="note">JPG, PNG, WEBP · ≤ 5 MB · 200–2048 px</p>
            <div v-if="uploadIssues.length" class="alert err" role="alert" style="margin-top: 8px">
              <ul class="issues">
                <li v-for="u in uploadIssues" :key="u.file"><bdi>{{ u.file }}</bdi>: {{ u.msgs.join(' ') }}</li>
              </ul>
            </div>
            <div v-if="uploadError" class="alert err" role="alert" style="margin-top: 8px">
              {{ describeError(uploadError) }}
              <div v-for="m in errorsFor(uploadError.fieldErrors, 'file')" :key="m" class="field-error">{{ m }}</div>
            </div>
            <div class="media-grid" style="margin-top: 8px">
              <div v-for="(m, i) in details.media" :key="m.file_path" class="media-item" :class="{ default: m.is_default }">
                <img v-if="m.url" :src="m.url" :alt="t('imageN', { n: i + 1 })" />
                <div v-else class="small muted ltr" style="word-break: break-all">{{ m.file_path }}</div>
                <div class="row" style="margin-top: 4px; gap: 4px">
                  <span v-if="m.is_default" class="badge">{{ t('main') }}</span>
                  <button v-else type="button" class="link small" :aria-label="t('makeMainN', { n: i + 1 })" @click="makeDefault(i)">{{ t('makeDefault') }}</button>
                </div>
                <div class="row" style="gap: 4px">
                  <button type="button" class="link small" :aria-label="t('moveUpN', { n: i + 1 })" :disabled="i === 0" @click="move(i, -1)">↑</button>
                  <button type="button" class="link small" :aria-label="t('moveDownN', { n: i + 1 })" :disabled="i === details.media.length - 1" @click="move(i, 1)">↓</button>
                  <button type="button" class="link small danger" :aria-label="t('removeImageN', { n: i + 1 })" @click="removeMedia(i)">{{ t('remove') }}</button>
                </div>
              </div>
            </div>
            <FieldErrors :id="eid('media')" :msgs="fe('media')" />
          </fieldset>

          <fieldset :id="fid('shipping_service_types')" class="group">
            <legend>{{ t('shippingTypes') }}</legend>
            <div class="row">
              <label v-for="s in SHIPPING_SERVICE_TYPES" :key="s" class="row">
                <input type="checkbox" :checked="!!details.shipping_service_types?.includes(s)" @change="toggleShipping(s)" /> {{ t(`ship_${s}` as MsgKey) }}
              </label>
            </div>
            <FieldErrors :id="eid('shipping_service_types')" :msgs="fe('shipping_service_types')" />
          </fieldset>

          <div class="field">
            <span :id="fid('category_ids') + '-l'">{{ t('categories') }}<span class="req" aria-hidden="true">*</span><span class="sr-only"> ({{ t('required') }})</span></span>
            <LookupSelect
              :id="fid('category_ids')"
              v-model="details.category_ids"
              multiple
              :items="lookups.categories.items"
              :loading="lookups.categories.loading"
              :invalid="fe('category_ids').length > 0"
              :aria-labelledby="fid('category_ids') + '-l'"
              :aria-describedby="fe('category_ids').length ? eid('category_ids') : undefined"
            />
            <FieldErrors :id="eid('category_ids')" :msgs="fe('category_ids')" />
          </div>
          <div class="field">
            <span :id="fid('collection_ids') + '-l'">{{ t('collections') }}</span>
            <LookupSelect
              :id="fid('collection_ids')"
              v-model="details.collection_ids"
              multiple
              :items="lookups.collections.items"
              :loading="lookups.collections.loading"
              :aria-labelledby="fid('collection_ids') + '-l'"
            />
            <FieldErrors :id="eid('collection_ids')" :msgs="fe('collection_ids')" />
          </div>
          <label class="row"><input v-model="details.is_charity" type="checkbox" /> {{ t('isCharity') }}</label>
        </fieldset>
      </section>

      <div v-if="hasVariants" class="alert warn">{{ t('variantsNote') }}</div>

      <!-- Price -->
      <section v-if="!hasVariants" class="card stack" aria-labelledby="h-price">
        <h2 id="h-price">{{ t('priceSection') }}</h2>
        <fieldset class="group" :disabled="disabled">
          <div class="grid2">
            <label class="field"><span>{{ t('priceLabel') }}<span class="req" aria-hidden="true">*</span></span>
              <input :value="price.price ?? ''" type="number" inputmode="decimal" min="0" step="0.01" v-bind="aria('price', true)" @input="price.price = numInput(($event.target as HTMLInputElement).value)" />
              <FieldErrors :id="eid('price')" :msgs="fe('price')" />
            </label>
            <label class="field"><span>{{ t('compareAt') }}</span>
              <input :value="price.compare_at_price ?? ''" type="number" inputmode="decimal" min="0" step="0.01" v-bind="aria('compare_at_price')" @input="price.compare_at_price = numInput(($event.target as HTMLInputElement).value)" />
              <FieldErrors :id="eid('compare_at_price')" :msgs="fe('compare_at_price')" />
            </label>
          </div>
        </fieldset>
      </section>

      <!-- Inventory -->
      <section v-if="!hasVariants" class="card stack" aria-labelledby="h-inventory">
        <h2 id="h-inventory">{{ t('inventory') }}</h2>
        <fieldset class="group stack" :disabled="disabled">
          <label class="row"><input v-model="inventory.track_inventory" type="checkbox" /> {{ t('trackInventory') }}</label>
          <div class="grid4">
            <label class="field"><span>{{ t('totalStock') }}</span>
              <input :value="inventory.total_stock ?? ''" type="number" inputmode="numeric" min="0" step="1" v-bind="aria('total_stock')" @input="inventory.total_stock = numInput(($event.target as HTMLInputElement).value)" />
              <FieldErrors :id="eid('total_stock')" :msgs="fe('total_stock')" />
            </label>
          </div>
          <label class="row"><input v-model="inventory.allow_out_of_stock_purchases" type="checkbox" /> {{ t('allowOos') }}</label>
          <div class="grid2">
            <label class="field"><span>{{ t('sku') }}</span>
              <input v-model="inventory.sku" type="text" dir="ltr" v-bind="aria('sku')" />
              <FieldErrors :id="eid('sku')" :msgs="fe('sku')" />
            </label>
            <label class="field"><span>{{ t('barcode') }}</span>
              <input v-model="inventory.barcode" type="text" dir="ltr" v-bind="aria('barcode')" />
              <FieldErrors :id="eid('barcode')" :msgs="fe('barcode')" />
            </label>
            <label class="field"><span>{{ t('manufacturerCode') }}</span>
              <input v-model="inventory.manufacturer_code" type="text" dir="ltr" v-bind="aria('manufacturer_code')" />
              <FieldErrors :id="eid('manufacturer_code')" :msgs="fe('manufacturer_code')" />
            </label>
          </div>
          <div>
            <div class="grid4">
              <label v-for="k in DIMS" :key="k" class="field">
                <span>{{ t(k) }}</span>
                <input :value="inventory[k] ?? ''" type="number" inputmode="decimal" min="0" step="0.01" v-bind="aria(k)" @input="inventory[k] = numInput(($event.target as HTMLInputElement).value)" />
                <FieldErrors :id="eid(k)" :msgs="fe(k)" />
              </label>
            </div>
            <p class="note">{{ t('needDimensions') }}</p>
          </div>
          <fieldset class="group">
            <legend>{{ t('productOptions') }}</legend>
            <div class="row">
              <label class="row"><input v-model="inventory.is_featured" type="checkbox" /> {{ t('isFeatured') }}</label>
              <label class="row"><input v-model="inventory.is_new" type="checkbox" /> {{ t('isNew') }}</label>
              <label class="row"><input type="checkbox" :checked="inventory.out_of_stock_reallocate !== false" @change="inventory.out_of_stock_reallocate = ($event.target as HTMLInputElement).checked" /> {{ t('oosReallocate') }}</label>
            </div>
          </fieldset>
          <div class="grid4">
            <label class="field"><span>{{ t('showLowStock') }}</span>
              <input :value="inventory.show_low_stock ?? ''" type="number" inputmode="numeric" min="0" step="1" v-bind="aria('show_low_stock')" @input="inventory.show_low_stock = numInput(($event.target as HTMLInputElement).value)" />
              <FieldErrors :id="eid('show_low_stock')" :msgs="fe('show_low_stock')" />
            </label>
          </div>
        </fieldset>
      </section>

      <!-- Save progress -->
      <div v-if="planSteps.length && (saving || anyError)" class="row" role="status" aria-live="polite">
        <span class="small" style="font-weight: 600">{{ t('saveProgress') }}:</span>
        <ol class="steps">
          <li v-for="s in planSteps" :key="s" :class="stepState(s)">
            <span v-if="stepState(s) === 'running'" class="spinner" aria-hidden="true"></span>
            {{ t(('step_' + s) as MsgKey) }}<span class="sr-only"> ({{ t(STEP_STATE_LABEL[stepState(s)]) }})</span>
          </li>
        </ol>
      </div>

      <div v-if="clientIssues.length" class="alert err" role="alert">
        {{ t('fixBeforeSave') }}
        <ul class="issues">
          <li v-for="i in clientIssues" :key="i.field + i.code">
            <a :href="'#' + fid(i.field)" @click.prevent="focusField(i.field)">{{ fieldLabel(i.field) }}</a>: {{ formatIssue(i) }}
          </li>
        </ul>
      </div>
      <div v-if="createdButIncomplete && failedStep" class="alert warn" role="alert">
        {{ t('stepFailed', { id: id!, step: t(('step_' + failedStep) as MsgKey) }) }}
      </div>
      <div v-if="anyError" class="alert err" role="alert">
        <template v-if="failedStep && !createdButIncomplete">{{ t('failedAt', { step: t(('step_' + failedStep) as MsgKey) }) }} — </template>
        {{ describeError(anyError) }}
        <ul v-if="Object.keys(anyError.fieldErrors).length" class="issues">
          <li v-for="(msgs, field) in anyError.fieldErrors" :key="field">
            <a :href="'#' + fid(String(field))" @click.prevent="focusField(String(field))">{{ fieldLabel(String(field)) }}</a>: {{ msgs.join(' ') }}
          </li>
        </ul>
      </div>
      <div v-if="notice" class="alert ok" role="status">{{ notice }}</div>

      <div v-if="editable" class="row">
        <template v-if="pendingSteps.length && anyError">
          <button class="primary" :disabled="saving" :aria-busy="saving ? 'true' : undefined" @click="runPending">
            <span v-if="saving" class="spinner" aria-hidden="true"></span>{{ saving ? t('saving') : t('retrySteps') }}
          </button>
        </template>
        <template v-else>
          <button :disabled="saving" :aria-busy="saving && targetStatus === 'draft' ? 'true' : undefined" @click="save('draft')">
            <span v-if="saving && targetStatus === 'draft'" class="spinner" aria-hidden="true"></span>{{ saving && targetStatus === 'draft' ? t('saving') : t('saveDraft') }}
          </button>
          <button class="primary" :disabled="saving" :aria-busy="saving && targetStatus === 'published' ? 'true' : undefined" @click="save('published')">
            <span v-if="saving && targetStatus === 'published'" class="spinner" aria-hidden="true"></span>{{ saving && targetStatus === 'published' ? t('publishing') : t('publish') }}
          </button>
        </template>
      </div>
    </template>
  </div>
</template>
