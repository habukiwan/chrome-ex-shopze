<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { send } from '../../shared/messages';
import { KEYS } from '../../shared/storage';
import { effectiveProduct, productKind, variantRows, type Dimensions, type ImportAssign, type ImportRecord, type ImportSettings } from '../../shared/riya/sync';
import { hasRequiredDimensions } from '../../shared/api/products';
import type { ApiErrorInfo } from '../../shared/api/errors';
import type { LookupKind } from '../../shared/api/products';
import { t, loc, type MsgKey } from '../../ui/i18n';
import { describeError, infoOf } from '../../ui/errors';
import { useLookups } from '../../ui/useLookups';
import IdChecks from './IdChecks.vue';
import ImportEditor from './ImportEditor.vue';

const emit = defineEmits<{ (e: 'edit', id: number): void }>();

const records = ref<Record<string, ImportRecord>>({});
const settings = ref<ImportSettings>({ categoryIds: [], status: 'draft' });
const settingsLoaded = ref(false);
const selected = ref<Set<string>>(new Set());
const filter = ref('');
const busy = ref(false);
const error = ref<ApiErrorInfo | null>(null);
const notice = ref('');
const editing = ref<ImportRecord | null>(null);
const { lookups, load } = useLookups();

// ---------- bulk "set" panel ----------
type BulkKind = 'categories' | 'collections' | 'brand' | 'status' | 'dimensions';
const bulk = ref<BulkKind | null>(null);
const bulkIds = ref<number[]>([]);
const bulkBrand = ref<string>('none');
const bulkStatus = ref<'draft' | 'published'>('draft');
const DIM_KEYS = ['weight', 'length', 'width', 'height'] as const;
const bulkDims = ref<Dimensions>({ weight: null, length: null, width: null, height: null });
const numIn = (v: string) => (v === '' ? null : Number(v));

const list = computed(() => {
  const q = filter.value.trim().toLowerCase();
  return Object.values(records.value)
    .filter((r) => !q || r.product.sku.toLowerCase().includes(q) || r.product.name.en.toLowerCase().includes(q) || r.product.name.ar.includes(q))
    .sort((a, b) => b.product.scrapedAt.localeCompare(a.product.scrapedAt));
});
const allSelected = computed(() => list.value.length > 0 && list.value.every((r) => selected.value.has(r.product.sku)));

const labelMap = computed(() => {
  const m = (k: LookupKind) => new Map(lookups[k].items.map((i) => [i.id, loc(i.label)]));
  return { categories: m('categories'), collections: m('collections'), brands: m('brands') };
});
const names = (ids: number[], kind: 'categories' | 'collections') => ids.map((id) => labelMap.value[kind].get(id) ?? `#${id}`).join('، ');

async function refresh() {
  try {
    records.value = await send('imports/list', {});
    for (const s of [...selected.value]) if (!records.value[s]) selected.value.delete(s);
  } catch (e) {
    error.value = infoOf(e);
  }
}

const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
  if (area === 'local' && KEYS.imports in changes) records.value = (changes[KEYS.imports].newValue as Record<string, ImportRecord>) ?? {};
};

onMounted(async () => {
  chrome.storage.onChanged.addListener(onChanged);
  await refresh();
  settings.value = await send('imports/settings/get', {});
  settingsLoaded.value = true;
  (['categories', 'collections', 'brands', 'warehouses', 'attributes'] as const).forEach((k) => load(k));
});

/** Tooltip: the variants that will be created (size · stock). */
function variantTitle(r: ImportRecord): string {
  return variantRows(r.product)
    .map((v) => `${loc(v.name)} · ${v.stock}`)
    .join('\n');
}

const selId = (e: Event) => {
  const v = (e.target as HTMLSelectElement).value;
  return v === '' ? null : Number(v);
};
onUnmounted(() => chrome.storage.onChanged.removeListener(onChanged));

watch(
  settings,
  (s) => {
    if (!settingsLoaded.value) return;
    send('imports/settings/set', { settings: JSON.parse(JSON.stringify(s)) }).catch((e) => (error.value = infoOf(e)));
  },
  { deep: true },
);

function toggle(sku: string) {
  const s = new Set(selected.value);
  s.has(sku) ? s.delete(sku) : s.add(sku);
  selected.value = s;
}
function toggleAll() {
  selected.value = allSelected.value ? new Set() : new Set(list.value.map((r) => r.product.sku));
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function showNotice(text: string) {
  notice.value = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = ''), 5000);
}

function openBulk(kind: BulkKind) {
  bulk.value = bulk.value === kind ? null : kind;
  bulkIds.value = [];
  bulkBrand.value = 'none';
  bulkStatus.value = 'draft';
  bulkDims.value = { weight: null, length: null, width: null, height: null };
  notice.value = '';
}

async function applyBulk(clear = false) {
  if (!bulk.value || selected.value.size === 0) return;
  const skus = [...selected.value];
  const key: keyof ImportAssign = (
    { categories: 'categoryIds', collections: 'collectionIds', brand: 'brandId', status: 'status', dimensions: 'dimensions' } as const
  )[bulk.value];
  let set: ImportAssign = {};
  if (!clear) {
    if (bulk.value === 'categories') set = { categoryIds: bulkIds.value };
    else if (bulk.value === 'collections') set = { collectionIds: bulkIds.value };
    else if (bulk.value === 'brand') set = { brandId: bulkBrand.value === 'none' ? null : Number(bulkBrand.value) };
    else if (bulk.value === 'dimensions') set = { dimensions: { ...bulkDims.value } };
    else set = { status: bulkStatus.value };
  }
  try {
    records.value = await send('imports/assign', { skus, set, clear: clear ? [key] : [] });
    const what = t(({ categories: 'categories', collections: 'collections', brand: 'brand', status: 'status', dimensions: 'dimensions' } as const)[bulk.value]);
    showNotice(t(clear ? 'bulkReset' : 'bulkApplied', { what, n: skus.length }));
    bulk.value = null;
    selected.value = new Set(); // done with these products: clear the selection
  } catch (e) {
    error.value = infoOf(e);
  }
}

async function sync(skus: string[]) {
  if (!skus.length) return;
  const missingCategory = skus.some((s) => {
    const r = records.value[s];
    return r && r.sync.shopszeId === null && (r.assign?.categoryIds ?? settings.value.categoryIds).length === 0;
  });
  if (missingCategory) {
    error.value = { kind: 'http', status: null, message: t('chooseCategory'), fieldErrors: {} };
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    // One product per message keeps each service-worker task short (MV3 can stop long-running workers).
    for (const sku of skus) {
      records.value = await send('imports/sync', { skus: [sku] });
      if (records.value[sku]?.sync.error?.kind === 'unauthorized') break;
    }
  } catch (e) {
    error.value = infoOf(e);
  } finally {
    busy.value = false;
  }
}
async function remove(skus: string[]) {
  await send('imports/remove', { skus });
  await refresh();
}

function statusClass(r: ImportRecord) {
  return { synced: 'ok', error: 'err', partial: 'warn', syncing: '', new: '' }[r.sync.status];
}
function fmt(n: number | null) {
  return n === null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}
</script>

<template>
  <div class="stack">
    <p class="muted">{{ t('importsHelp') }}</p>

    <section class="card stack">
      <h2>{{ t('sendSettings') }}</h2>
      <p class="muted small" style="margin: 0">{{ t('defaultsHelp') }}</p>
      <div>
        <div class="small" style="font-weight: 600">{{ t('targetCategories') }}</div>
        <p v-if="lookups.categories.loading" class="muted">{{ t('loading') }}</p>
        <div v-else-if="lookups.categories.error" class="alert err">
          {{ describeError(lookups.categories.error) }}
          <button @click="load('categories', true)">{{ t('retry') }}</button>
        </div>
        <IdChecks v-else v-model="settings.categoryIds" :items="lookups.categories.items" />
      </div>
      <div class="row">
        <span class="small" style="font-weight: 600">{{ t('sendAs') }}</span>
        <label class="row"><input v-model="settings.status" type="radio" value="draft" /> {{ t('draft') }}</label>
        <label class="row"><input v-model="settings.status" type="radio" value="published" /> {{ t('published') }}</label>
      </div>
      <div>
        <div class="small" style="font-weight: 600">{{ t('variantsSettings') }}</div>
        <p class="muted small" style="margin: 2px 0 8px">{{ t('variantsSettingsHelp') }}</p>
        <div class="grid4">
          <label class="field">
            <span>{{ t('warehouse') }}</span>
            <select :value="settings.warehouseId ?? ''" @change="settings.warehouseId = selId($event)">
              <option value="">{{ t('autoFirst') }}</option>
              <option v-for="w in lookups.warehouses.items" :key="w.id" :value="w.id">{{ loc(w.label) }}</option>
            </select>
          </label>
          <label class="field">
            <span>{{ t('sizeAttribute') }}</span>
            <select :value="settings.sizeAttributeId ?? ''" @change="settings.sizeAttributeId = selId($event)">
              <option value="">{{ t('autoDetect') }}</option>
              <option v-for="a in lookups.attributes.items" :key="a.id" :value="a.id">{{ loc(a.label) }}</option>
            </select>
          </label>
          <label class="field">
            <span>{{ t('colorAttribute') }}</span>
            <select :value="settings.colorAttributeId ?? ''" @change="settings.colorAttributeId = selId($event)">
              <option value="">{{ t('autoDetect') }}</option>
              <option v-for="a in lookups.attributes.items" :key="a.id" :value="a.id">{{ loc(a.label) }}</option>
            </select>
          </label>
        </div>
      </div>
    </section>

    <div v-if="error" class="alert err" role="alert">{{ describeError(error) }}</div>

    <section class="card stack">
      <div class="row spread">
        <input v-model="filter" type="search" :placeholder="t('filterImports')" :aria-label="t('filterImports')" style="max-width: 320px" />
        <div class="row">
          <button class="primary" :disabled="busy || selected.size === 0" @click="sync([...selected])">{{ t('sendSelected', { n: selected.size }) }}</button>
          <button class="danger" :disabled="busy || selected.size === 0" @click="remove([...selected])">{{ t('removeSelected') }}</button>
        </div>
      </div>

      <!-- Bulk set toolbar -->
      <div class="row bulkbar">
        <span class="small" style="font-weight: 600">{{ t('forSelected', { n: selected.size }) }}</span>
        <button :disabled="selected.size === 0" :class="{ active: bulk === 'categories' }" @click="openBulk('categories')">{{ t('setCategories') }}</button>
        <button :disabled="selected.size === 0" :class="{ active: bulk === 'collections' }" @click="openBulk('collections')">{{ t('setCollections') }}</button>
        <button :disabled="selected.size === 0" :class="{ active: bulk === 'brand' }" @click="openBulk('brand')">{{ t('setBrand') }}</button>
        <button :disabled="selected.size === 0" :class="{ active: bulk === 'status' }" @click="openBulk('status')">{{ t('setStatus') }}</button>
        <button :disabled="selected.size === 0" :class="{ active: bulk === 'dimensions' }" @click="openBulk('dimensions')">{{ t('setDimensions') }}</button>
      </div>
      <div v-if="notice" class="alert ok" role="status">✓ {{ notice }}</div>
      <div v-if="bulk && selected.size" class="card stack bulkpanel">
        <template v-if="bulk === 'categories' || bulk === 'collections'">
          <IdChecks v-model="bulkIds" :items="lookups[bulk].items" />
          <p v-if="lookups[bulk].loading" class="muted small">{{ t('loading') }}</p>
        </template>
        <label v-else-if="bulk === 'brand'" class="field" style="max-width: 360px">
          <span>{{ t('brand') }}</span>
          <select v-model="bulkBrand">
            <option value="none">{{ t('none') }}</option>
            <option v-for="b in lookups.brands.items" :key="b.id" :value="String(b.id)">{{ loc(b.label) }}</option>
          </select>
        </label>
        <template v-else-if="bulk === 'dimensions'">
          <p class="muted small" style="margin: 0">{{ t('dimsHint') }}</p>
          <div class="grid4">
            <label v-for="k in DIM_KEYS" :key="k" class="field">
              <span>{{ t(k) }}</span>
              <input :value="bulkDims[k] ?? ''" type="number" min="0" step="0.01" @input="bulkDims[k] = numIn(($event.target as HTMLInputElement).value)" />
            </label>
          </div>
        </template>
        <div v-else class="row">
          <label class="row"><input v-model="bulkStatus" type="radio" value="draft" /> {{ t('draft') }}</label>
          <label class="row"><input v-model="bulkStatus" type="radio" value="published" /> {{ t('published') }}</label>
        </div>
        <div class="row">
          <button class="primary" @click="applyBulk(false)">{{ t('applyToSelected', { n: selected.size }) }}</button>
          <button @click="applyBulk(true)">{{ t('resetToDefault') }}</button>
          <button class="link" @click="bulk = null">{{ t('cancel') }}</button>
        </div>
      </div>

      <p v-if="list.length === 0" class="muted">{{ t('noImports') }}</p>
      <div v-else style="overflow-x: auto">
        <table>
          <thead>
            <tr>
              <th><input type="checkbox" :checked="allSelected" :aria-label="t('selectAll')" @change="toggleAll" /></th>
              <th></th>
              <th>{{ t('sku') }}</th>
              <th>{{ t('name') }}</th>
              <th>{{ t('price') }}</th>
              <th>{{ t('stock') }}</th>
              <th>{{ t('status') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in list" :key="r.product.sku">
              <td><input type="checkbox" :checked="selected.has(r.product.sku)" :aria-label="r.product.sku" @change="toggle(r.product.sku)" /></td>
              <td><img v-if="r.product.images[0]" class="thumb" :src="r.product.images[0]" alt="" loading="lazy" /></td>
              <td class="ltr nowrap">{{ r.product.sku }}</td>
              <td>
                <div>
                  {{ loc(effectiveProduct(r).name) }}
                  <span v-if="r.edits" class="badge warn">{{ t('edited') }}</span>
                  <span class="badge" :title="variantTitle(r)">
                    {{ productKind(r) === 'alternative' ? t('kindAlternative', { n: r.product.sizes?.length ?? 0 }) : t('kindSimple') }}
                  </span>
                </div>
                <div class="muted small">{{ r.product.images.length }} {{ t('images') }} · <a :href="r.product.url" target="_blank" rel="noopener">{{ t('viewOnRiya') }}</a></div>
                <div class="small chips">
                  <span v-if="r.assign?.categoryIds">{{ t('categories') }}: <b>{{ names(r.assign.categoryIds, 'categories') || '—' }}</b></span>
                  <span v-else class="muted">{{ t('categories') }}: {{ t('defaultShort') }}</span>
                  <span v-if="r.assign?.collectionIds">{{ t('collections') }}: <b>{{ names(r.assign.collectionIds, 'collections') || '—' }}</b></span>
                  <span v-if="r.assign && r.assign.brandId !== undefined">{{ t('brand') }}: <b>{{ r.assign.brandId === null ? t('none') : labelMap.brands.get(r.assign.brandId) ?? `#${r.assign.brandId}` }}</b></span>
                  <span v-if="r.assign?.status">{{ t('status') }}: <b>{{ t(r.assign.status) }}</b></span>
                  <span v-if="r.assign?.dimensions" :style="{ color: hasRequiredDimensions(r.assign.dimensions) ? '' : 'var(--warn)' }">
                    {{ t('dimensions') }}: <b class="ltr">{{ DIM_KEYS.map((k) => r.assign!.dimensions![k] ?? '—').join(' / ') }}</b>
                  </span>
                  <span v-else-if="(r.assign?.status ?? settings.status) === 'published'" style="color: var(--warn)">{{ t('needDimensions') }}</span>
                </div>
                <div v-if="r.product.completeness === 'listing'" class="small" style="color: var(--warn)">{{ t('cardOnly') }}</div>
              </td>
              <td class="nowrap">
                {{ fmt(effectiveProduct(r).price) }} <span class="muted small">{{ r.product.currency }}</span>
                <div v-if="effectiveProduct(r).compareAtPrice" class="muted small"><s>{{ fmt(effectiveProduct(r).compareAtPrice) }}</s></div>
              </td>
              <td>{{ effectiveProduct(r).totalStock ?? '—' }}</td>
              <td>
                <span class="badge" :class="statusClass(r)">{{ t(('st_' + r.sync.status) as MsgKey) }}</span>
                <div v-if="r.sync.shopszeId" class="small muted">{{ t('shopszeId') }}: {{ r.sync.shopszeId }}</div>
                <div v-if="r.sync.dirty" class="small" style="color: var(--warn)">{{ t('changedOnRiya') }}</div>
                <div v-if="r.sync.error" class="small" :style="{ color: r.sync.status === 'synced' ? 'var(--warn)' : 'var(--danger)' }">
                  <template v-if="r.sync.failedStep">{{ t('failedAt', { step: t(('step_' + r.sync.failedStep) as MsgKey) }) }} — </template>
                  {{ describeError(r.sync.error) }}
                  <ul v-if="Object.keys(r.sync.error.fieldErrors).length" style="margin: 4px 0; padding-inline-start: 16px">
                    <li v-for="(msgs, field) in r.sync.error.fieldErrors" :key="field"><span class="ltr">{{ field }}</span>: {{ msgs.join(' ') }}</li>
                  </ul>
                </div>
              </td>
              <td class="nowrap">
                <div class="row">
                  <button :disabled="busy || r.sync.status === 'syncing'" @click="sync([r.product.sku])">
                    {{ r.sync.status === 'synced' ? t('resend2') : r.sync.status === 'new' ? t('sendOne') : t('retryStep') }}
                  </button>
                  <button :disabled="busy || r.sync.status === 'syncing'" @click="editing = r">{{ t('edit') }}</button>
                  <button v-if="r.sync.shopszeId" class="link small" @click="emit('edit', r.sync.shopszeId)">{{ t('openInShopsze') }}</button>
                  <button class="danger" :disabled="busy" @click="remove([r.product.sku])">{{ t('remove') }}</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <ImportEditor v-if="editing" :record="editing" @close="editing = null" @saved="(all) => (records = all)" />
  </div>
</template>

<style>
.bulkbar button.active { background: var(--primary-soft); color: var(--primary); border-color: var(--primary); }
.bulkpanel { background: var(--bg); }
.chips { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-top: 2px; }
</style>
