<script setup lang="ts">
import { ref, computed } from 'vue';
import { send, type AuthState } from '../shared/messages';
import { errorsFor, type ApiErrorInfo } from '../shared/api/errors';
import { t } from './i18n';
import { describeError, infoOf, canRetry } from './errors';

const props = defineProps<{ state: AuthState }>();
const emit = defineEmits<{ (e: 'update', s: AuthState): void }>();

const loginId = ref(props.state.pendingOtp?.login ?? '');
const password = ref('');
const otp = ref('');
const busy = ref(false);
const error = ref<ApiErrorInfo | null>(null);
const notice = ref('');
let lastAction: (() => Promise<void>) | null = null;

const pending = computed(() => props.state.pendingOtp);
const otpMessage = computed(() => {
  const p = pending.value;
  if (!p) return '';
  if (p.otpType === 'sms') return t('otpSentSms', { login: p.login });
  if (p.otpType === 'email') return t('otpSentEmail', { login: p.login });
  return t('otpSent', { login: p.login });
});

async function run(action: () => Promise<void>) {
  lastAction = action;
  busy.value = true;
  error.value = null;
  notice.value = '';
  try {
    await action();
  } catch (e) {
    error.value = infoOf(e);
  } finally {
    busy.value = false;
  }
}

function doLogin() {
  return run(async () => {
    const s = await send('auth/login', { login: loginId.value, password: password.value });
    password.value = '';
    emit('update', s);
  });
}
function doVerify() {
  return run(async () => {
    const s = await send('auth/verifyOtp', { otp: otp.value });
    otp.value = '';
    emit('update', s);
  });
}
function doResend() {
  return run(async () => {
    await send('auth/resendOtp', {});
    notice.value = t('resent');
  });
}
function doBack() {
  return run(async () => emit('update', await send('auth/cancelOtp', {})));
}
function retry() {
  if (lastAction) run(lastAction);
}
const fieldErr = (f: string) => errorsFor(error.value?.fieldErrors, f);
</script>

<template>
  <div class="stack">
    <div v-if="state.expired && !pending" class="alert warn" role="alert">{{ t('sessionExpired') }}</div>

    <form v-if="!pending" class="stack" @submit.prevent="doLogin">
      <h2>{{ t('loginTitle') }}</h2>
      <label class="field">
        <span>{{ t('loginId') }}</span>
        <input v-model="loginId" type="text" autocomplete="username" required :class="{ invalid: fieldErr('login').length || fieldErr('email').length }" />
        <div v-for="m in [...fieldErr('login'), ...fieldErr('email'), ...fieldErr('phone')]" :key="m" class="field-error">{{ m }}</div>
      </label>
      <label class="field">
        <span>{{ t('password') }}</span>
        <input v-model="password" type="password" autocomplete="current-password" required :class="{ invalid: fieldErr('password').length }" />
        <div v-for="m in fieldErr('password')" :key="m" class="field-error">{{ m }}</div>
      </label>
      <button class="primary" type="submit" :disabled="busy">{{ busy ? t('loggingIn') : t('login') }}</button>
    </form>

    <form v-else class="stack" @submit.prevent="doVerify">
      <h2>{{ t('otpTitle') }}</h2>
      <p class="muted">{{ otpMessage }}</p>
      <label class="field">
        <span>{{ t('otp') }}</span>
        <input v-model="otp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="5" required class="ltr" :class="{ invalid: fieldErr('otp').length }" />
        <div v-for="m in fieldErr('otp')" :key="m" class="field-error">{{ m }}</div>
      </label>
      <button class="primary" type="submit" :disabled="busy">{{ t('verify') }}</button>
      <div class="row spread">
        <button type="button" class="link" :disabled="busy" @click="doResend">{{ t('resend') }}</button>
        <button type="button" class="link" :disabled="busy" @click="doBack">{{ t('back') }}</button>
      </div>
    </form>

    <div v-if="notice" class="alert ok" role="status">{{ notice }}</div>
    <div v-if="error" class="alert err" role="alert">
      {{ describeError(error) }}
      <button v-if="canRetry(error)" type="button" style="margin-inline-start: 8px" @click="retry">{{ t('retry') }}</button>
    </div>
  </div>
</template>
