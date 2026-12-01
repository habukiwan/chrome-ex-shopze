import { ref, onMounted, onUnmounted } from 'vue';
import { send, type AuthState } from '../shared/messages';
import { KEYS } from '../shared/storage';
import { setLangLocal } from './i18n';
import type { Lang } from '../shared/config';

/** Auth state shared by popup and app page; follows storage changes (e.g. 401 → logged out). */
export function useAuth() {
  const state = ref<AuthState | null>(null);

  async function refresh() {
    state.value = await send('auth/state', {});
    setLangLocal(state.value.lang);
  }

  function apply(s: AuthState) {
    state.value = s;
    setLangLocal(s.lang);
  }

  async function setLang(l: Lang) {
    apply(await send('settings/setLang', { lang: l }));
  }

  const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local') return;
    if (KEYS.session in changes || KEYS.pendingOtp in changes || KEYS.sessionExpired in changes || KEYS.lang in changes) {
      refresh();
    }
  };

  onMounted(() => {
    refresh();
    chrome.storage.onChanged.addListener(onChanged);
  });
  onUnmounted(() => chrome.storage.onChanged.removeListener(onChanged));

  return { state, refresh, apply, setLang };
}
