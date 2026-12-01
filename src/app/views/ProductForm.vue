<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import { send } from '../../shared/messages';
import {
  SHIPPING_SERVICE_TYPES,
  publishBlockers,
  emptyDetails,
  emptyInventory,
  type InventoryForm,
  type PriceForm,
  type ProductDetailsForm,
  type ProductStatus,
} from '../../shared/api/products';
import { errorsFor, type ApiErrorInfo } from '../../shared/api/errors';
import { t, loc, type MsgKey } from '../../ui/i18n';
import { describeError, infoOf, canRetry } from '../../ui/errors';
import { useLookups } from '../../ui/useLookups';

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
const stepErrors = reactive<Record<Step, ApiErrorInfo | null>>({ details: null, price: null, inventory: null, publish: null });
/** Status the product had when loaded (edit) — details are saved with it until the final publish/draft step. */
const loadedStatus = ref<ProductStatus>('draft');
const targetStatus = ref<ProductStatus>('draft');
/** Steps still to run. For a new product: details → price → inventory; never creates twice. */
const pendingSteps = ref<Step[]>([]);
const notice = ref('');
const clientError = ref('');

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
async function onFiles(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  if (!files.length) return;
  uploading.value = true;
  uploadError.value = null;
  try {
    for (const f of files) {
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
function toggleIn(list: number[], v: number) {
  const i = list.indexOf(v);
  i >= 0 ? list.splice(i, 1) : list.push(v);
}
function toggleShipping(v: (typeof SHIPPING_SERVICE_TYPES)[number]) {
  const list = details.shipping_service_types ? [...details.shipping_service_types] : [];
  const i = list.indexOf(v);
  i >= 0 ? list.splice(i, 1) : list.push(v);
  details.shipping_service_types = list.length ? list : null;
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
  try {
    for (const step of [...pendingSteps.value]) {
      if (!(await runStep(step))) return;
    }
    if (!isEdit.value && id.value !== null) {
      emit('created', id.value);
      return;
    }
    notice.value = t('saved');
  } finally {
    saving.value = false;
  }
}

function save(status: ProductStatus) {
  clientError.value = '';
  if (!details.name.en.trim() || !details.name.ar.trim()) {
    clientError.value = t('bothLanguages');
    return;
  }
  if (details.media.length === 0) {
    clientError.value = t('firstMediaImage');
    return;
  }
  if (status === 'published') {
    const blockers = publishBlockers({ price: price.price, hasVariants: hasVariants.value, inventory });
    if (blockers.length) {
      clientError.value = blockers.map((b) => t(b === 'price' ? 'needPrice' : 'needDimensions')).join(' ');
      return;
    }
  }
  targetStatus.value = status;
  details.status = status;
  const steps: Step[] = hasVariants.value ? ['details'] : ['details', 'price', 'inventory'];
  if (status === 'published') steps.push('publish');
  pendingSteps.value = steps;
  runPending();
}

const STEP_ORDER: Step[] = ['details', 'price', 'inventory', 'publish'];
const anyError = computed(() => STEP_ORDER.map((s) => stepErrors[s]).find(Boolean) ?? null);
const failedStep = computed<Step | null>(() => STEP_ORDER.find((s) => stepErrors[s]) ?? null);
const createdButIncomplete = computed(() => !isEdit.value && id.value !== null && pendingSteps.value.length > 0 && !!anyError.value);
const fe = (step: Step, field: string) => errorsFor(stepErrors[step]?.fieldErrors, field);
const numInput = (v: string) => (v === '' ? null : Number(v));
const disabled = computed(() => !editable.value || saving.value);
</script>

<template>
  <div class="stack">
    <div class="row spread">
      <h2 style="margin: 0">{{ title }} <span v-if="id" class="muted small">#{{ id }}</span></h2>
      <button @click="emit('back')">{{ t('backToList') }}</button>
    </div>

    <p v-if="loading" class="muted">{{ t('loading') }}</p>
    <div v-else-if="loadError" class="alert err" role="alert">
      {{ describeError(loadError) }} <button @click="loadProduct">{{ t('retry') }}</button>
    </div>

    <template v-else>
      <div v-if="!editable" class="alert warn">{{ t('readOnly') }} ({{ productType }})</div>

      <fieldset class="card stack" :disabled="disabled" style="border-width: 1px">
        <h2>{{ t('details') }}</h2>
        <div class="grid2">
          <label class="field"><span>{{ t('nameEn') }}</span>
            <input v-model="details.name.en" type="text" dir="ltr" :class="{ invalid: fe('details', 'name.en').length }" />
            <div v-for="m in fe('details', 'name.en')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('nameAr') }}</span>
            <input v-model="details.name.ar" type="text" dir="rtl" :class="{ invalid: fe('details', 'name.ar').length }" />
            <div v-for="m in fe('details', 'name.ar')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('shortEn') }}</span>
            <textarea v-model="details.short_description.en" dir="ltr" :class="{ invalid: fe('details', 'short_description.en').length }"></textarea>
            <div v-for="m in fe('details', 'short_description.en')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('shortAr') }}</span>
            <textarea v-model="details.short_description.ar" dir="rtl" :class="{ invalid: fe('details', 'short_description.ar').length }"></textarea>
            <div v-for="m in fe('details', 'short_description.ar')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('descEn') }}</span>
            <textarea v-model="details.description.en" dir="ltr" rows="6" :class="{ invalid: fe('details', 'description.en').length }"></textarea>
            <div v-for="m in fe('details', 'description.en')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('descAr') }}</span>
            <textarea v-model="details.description.ar" dir="rtl" rows="6" :class="{ invalid: fe('details', 'description.ar').length }"></textarea>
            <div v-for="m in fe('details', 'description.ar')" :key="m" class="field-error">{{ m }}</div>
          </label>
        </div>
        <div v-for="m in [...fe('details', 'name').filter((x) => !fe('details', 'name.en').includes(x) && !fe('details', 'name.ar').includes(x))]" :key="m" class="field-error">{{ m }}</div>

        <div>
          <div class="small" style="font-weight: 600">{{ t('categories') }}</div>
          <div class="checks" :class="{ invalid: fe('details', 'category_ids').length }">
            <label v-for="c in lookups.categories.items" :key="c.id">
              <input type="checkbox" :checked="details.category_ids.includes(c.id)" @change="toggleIn(details.category_ids, c.id)" /> {{ loc(c.label) }}
            </label>
          </div>
          <div v-for="m in fe('details', 'category_ids')" :key="m" class="field-error">{{ m }}</div>
        </div>
        <div>
          <div class="small" style="font-weight: 600">{{ t('collections') }}</div>
          <div class="checks">
            <label v-for="c in lookups.collections.items" :key="c.id">
              <input type="checkbox" :checked="details.collection_ids.includes(c.id)" @change="toggleIn(details.collection_ids, c.id)" /> {{ loc(c.label) }}
            </label>
          </div>
          <div v-for="m in fe('details', 'collection_ids')" :key="m" class="field-error">{{ m }}</div>
        </div>
        <div class="grid2">
          <label class="field"><span>{{ t('brand') }}</span>
            <select v-model="details.brand_id">
              <option :value="null">{{ t('none') }}</option>
              <option v-for="b in lookups.brands.items" :key="b.id" :value="b.id">{{ loc(b.label) }}</option>
            </select>
            <div v-for="m in fe('details', 'brand_id')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('hsCode') }}</span>
            <select v-model="details.harmonized_system_code_id">
              <option :value="null">{{ t('none') }}</option>
              <option v-for="h in lookups['hs-codes'].items" :key="h.id" :value="h.id">{{ loc(h.label) }}</option>
            </select>
            <div v-for="m in fe('details', 'harmonized_system_code_id')" :key="m" class="field-error">{{ m }}</div>
          </label>
        </div>
        <div>
          <div class="small" style="font-weight: 600">{{ t('shippingTypes') }}</div>
          <div class="row">
            <label v-for="s in SHIPPING_SERVICE_TYPES" :key="s" class="row">
              <input type="checkbox" :checked="!!details.shipping_service_types?.includes(s)" @change="toggleShipping(s)" /> <span class="ltr">{{ s }}</span>
            </label>
          </div>
          <div v-for="m in fe('details', 'shipping_service_types')" :key="m" class="field-error">{{ m }}</div>
        </div>
        <label class="row"><input v-model="details.is_charity" type="checkbox" /> {{ t('isCharity') }}</label>

        <div>
          <div class="row spread">
            <div class="small" style="font-weight: 600">{{ t('media') }}</div>
            <label class="row">
              <span class="badge">{{ uploading ? t('uploading') : t('uploadImages') }}</span>
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple :disabled="uploading || disabled" @change="onFiles" />
            </label>
          </div>
          <div v-if="uploadError" class="alert err" style="margin-top: 8px">
            {{ describeError(uploadError) }}
            <div v-for="m in errorsFor(uploadError.fieldErrors, 'file')" :key="m" class="field-error">{{ m }}</div>
          </div>
          <div class="media-grid" style="margin-top: 8px">
            <div v-for="(m, i) in details.media" :key="m.file_path" class="media-item" :class="{ default: m.is_default }">
              <img v-if="m.url" :src="m.url" alt="" />
              <div v-else class="small muted ltr" style="word-break: break-all">{{ m.file_path }}</div>
              <div class="row" style="margin-top: 4px; gap: 4px">
                <span v-if="m.is_default" class="badge">{{ t('main') }}</span>
                <button v-else type="button" class="link small" @click="makeDefault(i)">{{ t('makeDefault') }}</button>
              </div>
              <div class="row" style="gap: 4px">
                <button type="button" class="link small" :aria-label="t('moveUp')" @click="move(i, -1)">↑</button>
                <button type="button" class="link small" :aria-label="t('moveDown')" @click="move(i, 1)">↓</button>
                <button type="button" class="link small danger" @click="removeMedia(i)">{{ t('remove') }}</button>
              </div>
            </div>
          </div>
          <div v-for="m in fe('details', 'media')" :key="m" class="field-error">{{ m }}</div>
        </div>
        <div v-if="stepErrors.details" class="alert err">{{ describeError(stepErrors.details) }}</div>
      </fieldset>

      <div v-if="hasVariants" class="alert warn">{{ t('variantsNote') }}</div>

      <fieldset v-if="!hasVariants" class="card stack" :disabled="disabled" style="border-width: 1px">
        <h2>{{ t('priceSection') }}</h2>
        <div class="grid2">
          <label class="field"><span>{{ t('price') }}</span>
            <input :value="price.price ?? ''" type="number" min="0" step="0.01" :class="{ invalid: fe('price', 'price').length }" @input="price.price = numInput(($event.target as HTMLInputElement).value)" />
            <div v-for="m in fe('price', 'price')" :key="m" class="field-error">{{ m }}</div>
          </label>
          <label class="field"><span>{{ t('compareAt') }}</span>
            <input :value="price.compare_at_price ?? ''" type="number" min="0" step="0.01" :class="{ invalid: fe('price', 'compare_at_price').length }" @input="price.compare_at_price = numInput(($event.target as HTMLInputElement).value)" />
            <div v-for="m in fe('price', 'compare_at_price')" :key="m" class="field-error">{{ m }}</div>
          </label>
        </div>
        <div v-if="stepErrors.price" class="alert err">{{ describeError(stepErrors.price) }}</div>
      </fieldset>

      <fieldset v-if="!hasVariants" class="card stack" :disabled="disabled" style="border-width: 1px">
        <h2>{{ t('inventory') }}</h2>
        <div class="grid4">
          <label class="field"><span>{{ t('sku') }}</span><input v-model="inventory.sku" type="text" dir="ltr" :class="{ invalid: fe('inventory', 'sku').length }" />
            <div v-for="m in fe('inventory', 'sku')" :key="m" class="field-error">{{ m }}</div></label>
          <label class="field"><span>{{ t('barcode') }}</span><input v-model="inventory.barcode" type="text" dir="ltr" />
            <div v-for="m in fe('inventory', 'barcode')" :key="m" class="field-error">{{ m }}</div></label>
          <label class="field"><span>{{ t('manufacturerCode') }}</span><input v-model="inventory.manufacturer_code" type="text" dir="ltr" />
            <div v-for="m in fe('inventory', 'manufacturer_code')" :key="m" class="field-error">{{ m }}</div></label>
          <label v-for="k in (['total_stock', 'weight', 'length', 'width', 'height', 'show_low_stock'] as const)" :key="k" class="field">
            <span>{{ t(({ total_stock: 'totalStock', weight: 'weight', length: 'length', width: 'width', height: 'height', show_low_stock: 'showLowStock' } as Record<string, MsgKey>)[k]) }}</span>
            <input :value="inventory[k] ?? ''" type="number" min="0" :step="k === 'total_stock' || k === 'show_low_stock' ? 1 : 0.01" :class="{ invalid: fe('inventory', k).length }" @input="(inventory as any)[k] = numInput(($event.target as HTMLInputElement).value)" />
            <div v-for="m in fe('inventory', k)" :key="m" class="field-error">{{ m }}</div>
          </label>
        </div>
        <div class="row">
          <label class="row"><input v-model="inventory.track_inventory" type="checkbox" /> {{ t('trackInventory') }}</label>
          <label class="row"><input v-model="inventory.allow_out_of_stock_purchases" type="checkbox" /> {{ t('allowOos') }}</label>
          <label class="row"><input v-model="inventory.is_featured" type="checkbox" /> {{ t('isFeatured') }}</label>
          <label class="row"><input v-model="inventory.is_new" type="checkbox" /> {{ t('isNew') }}</label>
          <label class="row"><input type="checkbox" :checked="inventory.out_of_stock_reallocate !== false" @change="inventory.out_of_stock_reallocate = ($event.target as HTMLInputElement).checked" /> {{ t('oosReallocate') }}</label>
        </div>
        <div v-if="stepErrors.inventory" class="alert err">{{ describeError(stepErrors.inventory) }}</div>
      </fieldset>

      <div v-if="clientError" class="alert err" role="alert">{{ clientError }}</div>
      <div v-if="createdButIncomplete && failedStep" class="alert warn" role="alert">
        {{ t('stepFailed', { id: id!, step: t(('step_' + failedStep) as MsgKey) }) }}
      </div>
      <div v-else-if="anyError && canRetry(anyError)" class="alert err">{{ describeError(anyError) }}</div>
      <div v-if="notice" class="alert ok" role="status">{{ notice }}</div>

      <div v-if="editable" class="row">
        <template v-if="pendingSteps.length && anyError">
          <button class="primary" :disabled="saving" @click="runPending">{{ saving ? t('saving') : t('retrySteps') }}</button>
        </template>
        <template v-else>
          <button :disabled="saving" @click="save('draft')">{{ saving ? t('saving') : t('saveDraft') }}</button>
          <button class="primary" :disabled="saving" @click="save('published')">{{ t('publish') }}</button>
        </template>
      </div>
    </template>
  </div>
</template>
