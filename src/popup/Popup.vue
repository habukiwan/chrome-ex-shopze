<script setup lang="ts">
import { ref, watch } from 'vue';
import { send } from '../shared/messages';
import { useAuth } from '../ui/useAuth';
import LoginPanel from '../ui/LoginPanel.vue';
import { t, lang } from '../ui/i18n';

const { state, apply, setLang } = useAuth();
const importCount = ref<number | null>(null);

watch(
  () => state.value?.session?.token,
  async (tok) => {
    if (!tok) return;
    importCount.value = Object.keys(await send('imports/list', {})).length;
  },
  { immediate: true },
);

function open(hash: string) {
  chrome.tabs.create({ url: chrome.runtime.getURL('app.html') + hash });
  window.close();
}
async function logout() {
  apply(await send('auth/logout', {}));
}
</script>

<template>
  <main class="stack popup">
    <div class="row spread">
      <h1>{{ t('appName') }}</h1>
      <select :value="lang" :aria-label="t('language')" style="width: auto" @change="setLang(($event.target as HTMLSelectElement).value as any)">
        <option value="en">English</option>
        <option value="ar">العربية</option>
      </select>
    </div>
    <p v-if="!state" class="muted">{{ t('loading') }}</p>
    <LoginPanel v-else-if="!state.session" :state="state" @update="apply" />
    <div v-else class="stack">
      <p class="muted">{{ t('signedInAs', { name: state.session.user.name || state.session.user.email || state.session.user.phone || '' }) }}</p>
      <p v-if="importCount !== null">{{ t('importsCount', { n: importCount }) }}</p>
      <button class="primary" style="width: 100%" @click="open('#/imports')">{{ t('openImporter') }}</button>
      <button style="width: 100%" @click="open('#/products')">{{ t('openProducts') }}</button>
      <button class="danger" style="width: 100%" @click="logout">{{ t('logout') }}</button>
    </div>
  </main>
</template>

<style>
.popup { width: 340px; padding: 16px; }
</style>
