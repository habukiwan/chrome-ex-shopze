<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { Dimensions, ImportAssign } from '../../shared/riya/sync';
import type { LookupOption } from '../../shared/api/products';
import { t, loc, type MsgKey } from '../../ui/i18n';
import IdChecks from './IdChecks.vue';

/**
 * One popup to set categories, collections, brand, status and weight/size for all selected imports at once.
 * Everything is editable directly; only what the user actually picks is applied (empty = no change).
 */
type Section = 'categories' | 'collections' | 'brand' | 'status' | 'dimensions';

const props = defineProps<{
  open: boolean;
  count: number;
  categories: { items: LookupOption[]; loading: boolean };
  collections: { items: LookupOption[]; loading: boolean };
  brands: { items: LookupOption[]; loading: boolean };
  busy?: boolean;
}>();
const emit = defineEmits<{
  (e: 'apply', v: { set: ImportAssign; clear: (keyof ImportAssign)[]; changed: Section[] }): void;
  (e: 'close'): void;
}>();

const dialog = ref<HTMLDialogElement | null>(null);
const SECTIONS: Section[] = ['categories', 'collections', 'brand', 'status', 'dimensions'];
const LABEL: Record<Section, MsgKey> = {
  categories: 'categories',
  collections: 'collections',
  brand: 'brand',
  status: 'status',
  dimensions: 'dimensions',
};
const DIM_KEYS = ['weight', 'length', 'width', 'height'] as const;

const categoryIds = ref<number[]>([]);
const collectionIds = ref<number[]>([]);
/** 'keep' = no change, 'none' = no brand, otherwise the brand id. */
const brand = ref<string>('keep');
const status = ref<'keep' | 'draft' | 'published'>('keep');
const dims = ref<Dimensions>({ weight: null, length: null, width: null, height: null });
const numIn = (v: string) => (v === '' ? null : Number(v));

function reset() {
  categoryIds.value = [];
  collectionIds.value = [];
  brand.value = 'keep';
  status.value = 'keep';
  dims.value = { weight: null, length: null, width: null, height: null };
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      reset();
      await nextTick();
      if (!dialog.value?.open) dialog.value?.showModal();
    } else if (dialog.value?.open) dialog.value.close();
  },
);

const touched = computed<Record<Section, boolean>>(() => ({
  categories: categoryIds.value.length > 0,
  collections: collectionIds.value.length > 0,
  brand: brand.value !== 'keep',
  status: status.value !== 'keep',
  dimensions: DIM_KEYS.some((k) => dims.value[k] !== null),
}));
const changed = computed(() => SECTIONS.filter((s) => touched.value[s]));
const badDims = computed(() => DIM_KEYS.some((k) => dims.value[k] !== null && !(Number(dims.value[k]) >= 0)));
const canApply = computed(() => changed.value.length > 0 && !badDims.value && !props.busy);

function apply() {
  if (!canApply.value) return;
  const set: ImportAssign = {};
  const clear: (keyof ImportAssign)[] = [];
  for (const s of changed.value) {
    if (s === 'categories') set.categoryIds = [...categoryIds.value];
    else if (s === 'collections') set.collectionIds = [...collectionIds.value];
    else if (s === 'brand') set.brandId = brand.value === 'none' ? null : Number(brand.value);
    else if (s === 'status') set.status = status.value as 'draft' | 'published';
    // Empty fields keep each product's current value (handled by imports/assign).
    else set.dimensions = { ...dims.value };
  }
  emit('apply', { set, clear, changed: changed.value });
}
</script>

<template>
  <dialog ref="dialog" class="editor bulk-dialog" aria-labelledby="bulk-title" @cancel.prevent="emit('close')">
    <form class="stack" @submit.prevent="apply">
      <header class="row" style="justify-content: space-between">
        <h2 id="bulk-title" style="margin: 0">{{ t('bulkTitle', { n: count }) }}</h2>
        <button type="button" class="link" :aria-label="t('cancel')" @click="emit('close')">✕</button>
      </header>
      <p class="muted small" style="margin: 0">{{ t('bulkIntro') }}</p>

      <section class="card stack bulk-section" :class="{ on: touched.categories }">
        <h3>{{ t('categories') }}</h3>
        <IdChecks v-model="categoryIds" :items="categories.items" />
        <p v-if="categories.loading" class="muted small">{{ t('loading') }}</p>
        <p class="note">{{ t('categoriesAppendNote') }}</p>
      </section>

      <section class="card stack bulk-section" :class="{ on: touched.collections }">
        <h3>{{ t('collections') }}</h3>
        <IdChecks v-model="collectionIds" :items="collections.items" />
        <p v-if="collections.loading" class="muted small">{{ t('loading') }}</p>
      </section>

      <div class="grid2">
        <section class="card stack bulk-section" :class="{ on: touched.brand }">
          <label class="field">
            <h3>{{ t('brand') }}</h3>
            <select v-model="brand">
              <option value="keep">— {{ t('bulkKeep') }} —</option>
              <option value="none">{{ t('none') }}</option>
              <option v-for="b in brands.items" :key="b.id" :value="String(b.id)">{{ loc(b.label) }}</option>
            </select>
          </label>
        </section>
        <section class="card stack bulk-section" :class="{ on: touched.status }">
          <label class="field">
            <h3>{{ t('status') }}</h3>
            <select v-model="status">
              <option value="keep">— {{ t('bulkKeep') }} —</option>
              <option value="draft">{{ t('draft') }}</option>
              <option value="published">{{ t('published') }}</option>
            </select>
          </label>
        </section>
      </div>

      <section class="card stack bulk-section" :class="{ on: touched.dimensions }">
        <h3>{{ t('dimensions') }}</h3>
        <p class="muted small" style="margin: 0">{{ t('dimsHint') }}</p>
        <div class="grid4">
          <label v-for="k in DIM_KEYS" :key="k" class="field">
            <span>{{ t(k) }}</span>
            <input
              :value="dims[k] ?? ''"
              type="number"
              inputmode="decimal"
              min="0"
              step="0.01"
              @input="dims[k] = numIn(($event.target as HTMLInputElement).value)"
            />
          </label>
        </div>
        <p v-if="badDims" class="field-error" role="alert">{{ t('v_min0') }}</p>
      </section>

      <footer class="row actions-sticky">
        <span class="muted small">{{ changed.length ? t('bulkSummary', { what: changed.map((c) => t(LABEL[c])).join(' · ') }) : t('bulkNothing') }}</span>
        <span style="flex: 1"></span>
        <button type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button type="submit" class="primary" :disabled="!canApply" :aria-busy="busy">
          <span v-if="busy" class="spinner" aria-hidden="true"></span>{{ t('applyToSelected', { n: count }) }}
        </button>
      </footer>
    </form>
  </dialog>
</template>

<style>
.bulk-dialog { width: min(820px, calc(100vw - 32px)); }
.bulk-section { padding: 12px 16px; background: var(--bg); }
.bulk-section.on { border-color: var(--primary); background: var(--surface); }
.bulk-section h3 { margin: 0; font-size: 14px; font-weight: 600; }
.bulk-dialog .actions-sticky {
  position: sticky;
  inset-block-end: -20px;
  background: var(--surface);
  padding-block: 12px;
  border-block-start: 1px solid var(--border);
}
</style>
