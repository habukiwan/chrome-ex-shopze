import { reactive } from 'vue';
import { send } from '../shared/messages';
import type { LookupKind, LookupOption } from '../shared/api/products';
import { infoOf } from './errors';
import type { ApiErrorInfo } from '../shared/api/errors';

interface LookupState {
  items: LookupOption[];
  loading: boolean;
  loaded: boolean;
  error: ApiErrorInfo | null;
}

const cache = reactive<Record<LookupKind, LookupState>>({
  categories: { items: [], loading: false, loaded: false, error: null },
  collections: { items: [], loading: false, loaded: false, error: null },
  brands: { items: [], loading: false, loaded: false, error: null },
  'hs-codes': { items: [], loading: false, loaded: false, error: null },
  attributes: { items: [], loading: false, loaded: false, error: null },
  warehouses: { items: [], loading: false, loaded: false, error: null },
});

/** Loads (once) and caches lookup lists for the session of this page. */
export function useLookups() {
  async function load(kind: LookupKind, force = false) {
    const s = cache[kind];
    if (s.loading || (s.loaded && !force)) return;
    s.loading = true;
    s.error = null;
    try {
      s.items = await send('lookups/load', { kind });
      s.loaded = true;
    } catch (e) {
      s.error = infoOf(e);
    } finally {
      s.loading = false;
    }
  }
  return { lookups: cache, load };
}
