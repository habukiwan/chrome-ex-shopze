<script setup lang="ts">
import { ref, reactive, onMounted } from 'vue';
import { send } from '../../shared/messages';
import type { ProductListQuery } from '../../shared/api/products';
import { productIdOf } from '../../shared/api/products';
import type { ListMeta } from '../../shared/api/client';
import type { ApiErrorInfo } from '../../shared/api/errors';
import { t, loc } from '../../ui/i18n';
import { describeError, infoOf, canRetry } from '../../ui/errors';
import { useLookups } from '../../ui/useLookups';

const emit = defineEmits<{ (e: 'edit', id: number): void }>();
const { lookups, load } = useLookups();

const q = reactive<ProductListQuery>({
  search: '',
  status: '',
  page: 1,
  per_page: 20,
  sort_by: 'newest',
  stock_status: 'all',
  min_price: null,
  max_price: null,
  category_id: null,
});
const items = ref<any[]>([]);
const meta = ref<ListMeta | null>(null);
const loading = ref(false);
const error = ref<ApiErrorInfo | null>(null);

async function fetchList() {
  loading.value = true;
  error.value = null;
  try {
    const r = await send('products/list', { query: { ...q } });
    items.value = r.items;
    meta.value = r.meta;
  } catch (e) {
    error.value = infoOf(e);
  } finally {
    loading.value = false;
  }
}
function apply() {
  q.page = 1;
  fetchList();
}
function goPage(p: number) {
  q.page = p;
  fetchList();
}
function thumb(p: any): string | null {
  const m = Array.isArray(p.media) ? (p.media.find((x: any) => x.is_default) ?? p.media[0]) : null;
  return p.image_url ?? p.image ?? m?.url ?? m?.full_url ?? null;
}
const numInput = (v: string) => (v === '' ? null : Number(v));

onMounted(() => {
  load('categories');
  fetchList();
});
</script>

<template>
  <div class="stack">
    <form class="card stack" @submit.prevent="apply">
      <div class="grid4">
        <label class="field"><span>{{ t('search') }}</span><input v-model="q.search" type="search" /></label>
        <label class="field">
          <span>{{ t('status') }}</span>
          <select v-model="q.status">
            <option value="">{{ t('allStatuses') }}</option>
            <option value="draft">{{ t('draft') }}</option>
            <option value="published">{{ t('published') }}</option>
            <option value="pending">{{ t('pending') }}</option>
          </select>
        </label>
        <label class="field">
          <span>{{ t('sortBy') }}</span>
          <select v-model="q.sort_by">
            <option value="newest">{{ t('newest') }}</option>
            <option value="oldest">{{ t('oldest') }}</option>
            <option value="price_low_to_high">{{ t('priceLow') }}</option>
            <option value="price_high_to_low">{{ t('priceHigh') }}</option>
          </select>
        </label>
        <label class="field">
          <span>{{ t('stockStatus') }}</span>
          <select v-model="q.stock_status">
            <option value="all">{{ t('all') }}</option>
            <option value="in_stock">{{ t('inStock') }}</option>
            <option value="out_of_stock">{{ t('outOfStock') }}</option>
            <option value="low_stock">{{ t('lowStock') }}</option>
          </select>
        </label>
        <label class="field"><span>{{ t('minPrice') }}</span><input :value="q.min_price ?? ''" type="number" min="0" step="0.01" @input="q.min_price = numInput(($event.target as HTMLInputElement).value)" /></label>
        <label class="field"><span>{{ t('maxPrice') }}</span><input :value="q.max_price ?? ''" type="number" min="0" step="0.01" @input="q.max_price = numInput(($event.target as HTMLInputElement).value)" /></label>
        <label class="field">
          <span>{{ t('category') }}</span>
          <select v-model="q.category_id">
            <option :value="null">{{ t('anyCategory') }}</option>
            <option v-for="c in lookups.categories.items" :key="c.id" :value="c.id">{{ loc(c.label) }}</option>
          </select>
        </label>
        <div class="row" style="align-items: end"><button class="primary" type="submit" :disabled="loading">{{ t('apply') }}</button></div>
      </div>
    </form>

    <div v-if="error" class="alert err" role="alert">
      {{ describeError(error) }}
      <button v-if="canRetry(error)" @click="fetchList">{{ t('retry') }}</button>
    </div>

    <section class="card">
      <p v-if="loading" class="muted">{{ t('loading') }}</p>
      <p v-else-if="items.length === 0" class="muted">{{ t('noProducts') }}</p>
      <div v-else style="overflow-x: auto">
        <table>
          <thead>
            <tr>
              <th></th>
              <th>{{ t('name') }}</th>
              <th>{{ t('sku') }}</th>
              <th>{{ t('price') }}</th>
              <th>{{ t('stock') }}</th>
              <th>{{ t('type') }}</th>
              <th>{{ t('status') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in items" :key="p.id">
              <td><img v-if="thumb(p)" class="thumb" :src="thumb(p)!" alt="" loading="lazy" /></td>
              <td>{{ loc(p.name) }}</td>
              <td class="ltr">{{ p.sku ?? '' }}</td>
              <td>{{ p.price ?? '—' }}</td>
              <td>{{ p.total_stock ?? '—' }}</td>
              <td>{{ p.product_type ?? '' }}</td>
              <td><span class="badge" :class="{ ok: p.status === 'published' }">{{ p.status }}</span></td>
              <td><button :disabled="productIdOf(p) === null" @click="emit('edit', productIdOf(p)!)">{{ t('edit') }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="meta" class="row spread" style="margin-top: 12px">
        <span class="muted small">{{ t('pageOf', { page: meta.page, last: meta.lastPage, total: meta.total }) }}</span>
        <div class="row">
          <button :disabled="loading || meta.page <= 1" @click="goPage(meta.page - 1)">{{ t('prev') }}</button>
          <button :disabled="loading || meta.page >= meta.lastPage" @click="goPage(meta.page + 1)">{{ t('next') }}</button>
        </div>
      </div>
    </section>
  </div>
</template>
