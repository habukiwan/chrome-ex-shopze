<script setup lang="ts">
import { send } from '../shared/messages';
import { useAuth } from '../ui/useAuth';
import LoginPanel from '../ui/LoginPanel.vue';
import { t, lang } from '../ui/i18n';
import RiyaImports from './views/RiyaImports.vue';

const { state, apply, setLang } = useAuth();

async function logout() {
  apply(await send('auth/logout', {}));
}
</script>

<template>
  <div class="page">
    <header class="row spread header">
      <div class="row">
        <h1>{{ t('appName') }}</h1>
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
      <RiyaImports />
    </main>
  </div>
</template>

<style>
.page { max-width: 1200px; margin: 0 auto; padding: 16px; }
.header { margin-bottom: 16px; }
.login-card { max-width: 420px; margin: 40px auto; }
</style>
