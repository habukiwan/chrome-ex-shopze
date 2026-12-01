<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { send } from '../shared/messages';
import { useAuth } from '../ui/useAuth';
import LoginPanel from '../ui/LoginPanel.vue';
import { t, lang } from '../ui/i18n';
import RiyaImports from './views/RiyaImports.vue';
import ProductList from './views/ProductList.vue';
import ProductForm from './views/ProductForm.vue';

const { state, apply, setLang } = useAuth();

const hash = ref(location.hash || '#/imports');
const onHash = () => (hash.value = location.hash || '#/imports');
onMounted(() => window.addEventListener('hashchange', onHash));
onUnmounted(() => window.removeEventListener('hashchange', onHash));

const route = computed(() => {
  const h = hash.value;
  let m = h.match(/^#\/products\/(\d+)$/);
  if (m) return { name: 'edit' as const, id: Number(m[1]) };
  if (h === '#/products/new') return { name: 'new' as const, id: null };
  if (h.startsWith('#/products')) return { name: 'products' as const, id: null };
  return { name: 'imports' as const, id: null };
});

function go(h: string) {
  location.hash = h;
}
async function logout() {
  apply(await send('auth/logout', {}));
}
</script>

<template>
  <div class="page">
    <header class="row spread header">
      <div class="row">
        <h1>{{ t('appName') }}</h1>
        <nav v-if="state?.session" class="tabs" :aria-label="t('appName')">
          <a href="#/imports" :class="{ active: route.name === 'imports' }" :aria-current="route.name === 'imports' ? 'page' : undefined">{{ t('imports') }}</a>
          <a href="#/products" :class="{ active: route.name === 'products' || route.name === 'edit' }" :aria-current="route.name === 'products' || route.name === 'edit' ? 'page' : undefined">{{ t('products') }}</a>
          <a href="#/products/new" :class="{ active: route.name === 'new' }" :aria-current="route.name === 'new' ? 'page' : undefined">{{ t('newProduct') }}</a>
        </nav>
      </div>
      <div class="row">
        <select :value="lang" :aria-label="t('language')" style="width: auto" @change="setLang(($event.target as HTMLSelectElement).value as any)">
          <option value="en">English</option>
          <option value="ar">العربية</option>
        </select>
        <template v-if="state?.session">
          <span class="muted small">{{ state.session.user.name || state.session.user.email || state.session.user.phone }}</span>
          <button class="danger" @click="logout">{{ t('logout') }}</button>
        </template>
      </div>
    </header>

    <p v-if="!state" class="muted">{{ t('loading') }}</p>
    <div v-else-if="!state.session" class="card login-card">
      <LoginPanel :state="state" @update="apply" />
    </div>
    <main v-else>
      <RiyaImports v-if="route.name === 'imports'" @edit="(id: number) => go(`#/products/${id}`)" />
      <ProductList v-else-if="route.name === 'products'" @edit="(id: number) => go(`#/products/${id}`)" />
      <ProductForm v-else :key="hash" :product-id="route.id" @back="go('#/products')" @created="(id: number) => go(`#/products/${id}`)" />
    </main>
  </div>
</template>

<style>
.page { max-width: 1200px; margin: 0 auto; padding: 16px; }
.header { margin-bottom: 16px; }
.login-card { max-width: 420px; margin: 40px auto; }
</style>
