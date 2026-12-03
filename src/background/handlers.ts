import { ApiClient, type FetchLike } from '../shared/api/client';
import { ApiError, toErrorInfo } from '../shared/api/errors';
import { fetchMe, login, resendOtp, verifyOtp } from '../shared/api/auth';
import {
  createPhysical,
  listProducts,
  loadLookup,
  loadProduct,
  updateDetails,
  updateInventory,
  updatePrice,
  uploadImage,
} from '../shared/api/products';
import { API_BASE_URL } from '../shared/config';
import type { AuthState, MessageMap, MessageType, Reply } from '../shared/messages';
import { Store } from '../shared/storage';
import { syncImport, upsertScraped, type Dimensions, type ImportAssign, type VariantAttrMap } from '../shared/riya/sync';
import { loadAttributeOptions, loadAttributes } from '../shared/api/variants';

function cleanIds(ids: unknown[]): number[] {
  return [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

/** Positive numbers only; a null/empty field in a bulk set keeps the product's previous value. */
function cleanDims(d: Partial<Dimensions>, prev?: Dimensions): Dimensions {
  const val = (k: keyof Dimensions) => {
    const n = Number(d[k]);
    if (d[k] !== null && d[k] !== undefined && Number.isFinite(n) && n > 0) return n;
    return prev?.[k] ?? null;
  };
  return { weight: val('weight'), length: val('length'), width: val('width'), height: val('height') };
}

function cleanVariantAttrs(m: VariantAttrMap): VariantAttrMap {
  const id = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const options: Record<string, number> = {};
  for (const [k, v] of Object.entries(m.options ?? {})) if (typeof k === 'string' && id(v)) options[k] = id(v)!;
  return { colorAttributeId: id(m.colorAttributeId), sizeAttributeId: id(m.sizeAttributeId), options };
}

export interface BackgroundDeps {
  store: Store;
  fetch: FetchLike;
  now?: () => Date;
}

type Handlers = { [K in MessageType]: (req: MessageMap[K]['req']) => Promise<MessageMap[K]['res']> };

export function createBackground(deps: BackgroundDeps) {
  const { store } = deps;
  const client = new ApiClient({
    baseUrl: API_BASE_URL,
    fetch: deps.fetch,
    getToken: async () => (await store.getSession())?.token ?? null,
    getLang: () => store.getLang(),
    onUnauthorized: async (usedToken) => {
      const s = await store.getSession();
      // Only clear the session the failing request used (a re-login in the meantime must survive).
      if (s && (!usedToken || s.token === usedToken)) await store.clearSession(true);
    },
  });
  const inFlight = new Set<string>();
  // Attributes / options / warehouses shared across a send batch (60 s, like the dashboard's lookup cache).
  let lookupCache = { map: new Map<string, Promise<unknown>>(), at: 0 };
  const batchCache = () => {
    const t = (deps.now?.() ?? new Date()).getTime();
    if (t - lookupCache.at > 60_000) lookupCache = { map: new Map(), at: t };
    return lookupCache.map;
  };

  async function authState(): Promise<AuthState> {
    return {
      session: (await store.getSession()) ?? null,
      pendingOtp: (await store.getPendingOtp()) ?? null,
      expired: await store.isSessionExpired(),
      lang: await store.getLang(),
    };
  }

  async function fetchImage(url: string): Promise<Blob> {
    if (!/^https:\/\//.test(url)) throw new Error('Only HTTPS images are allowed');
    let res: Response;
    try {
      res = await deps.fetch(url, { method: 'GET' });
    } catch (e) {
      throw new ApiError({ kind: 'network', status: null, message: `Could not download image: ${url}`, fieldErrors: {} });
    }
    if (!res.ok) throw new ApiError({ kind: 'http', status: res.status, message: `Could not download image (${res.status}): ${url}`, fieldErrors: {} });
    const blob = await res.blob();
    if (blob.size > 5 * 1024 * 1024) throw new Error(`Image is larger than 5 MB: ${url}`);
    return blob;
  }

  const handlers: Handlers = {
    'auth/state': () => authState(),

    'auth/login': async ({ login: loginId, password }) => {
      const outcome = await login(client, loginId.trim(), password);
      if (outcome.kind === 'otp') {
        await store.setPendingOtp({ login: loginId.trim(), otpType: outcome.otpType, at: (deps.now?.() ?? new Date()).toISOString() });
      } else {
        await store.setSession(outcome.session);
      }
      return authState();
    },

    'auth/verifyOtp': async ({ otp }) => {
      const pending = await store.getPendingOtp();
      if (!pending) throw new ApiError({ kind: 'http', status: null, message: 'No login is waiting for a code. Please log in again.', fieldErrors: {} });
      const session = await verifyOtp(client, pending.login, otp.trim());
      await store.setSession(session);
      return authState();
    },

    'auth/resendOtp': async () => {
      const pending = await store.getPendingOtp();
      if (!pending) throw new ApiError({ kind: 'http', status: null, message: 'No login is waiting for a code. Please log in again.', fieldErrors: {} });
      return { message: await resendOtp(client, pending.login) };
    },

    'auth/cancelOtp': async () => {
      await store.clearPendingOtp();
      return authState();
    },

    'auth/logout': async () => {
      await store.clearSession(false);
      await store.clearPendingOtp();
      return authState();
    },

    'auth/me': () => fetchMe(client),

    'settings/setLang': async ({ lang }) => {
      await store.setLang(lang);
      return authState();
    },

    'ui/openApp': async ({ hash }) => {
      const safeHash = typeof hash === 'string' && /^#[\w/-]*$/.test(hash) ? hash : '';
      await chrome.tabs.create({ url: chrome.runtime.getURL('app.html') + safeHash });
      return {};
    },

    'products/list': ({ query }) => listProducts(client, query),
    'products/load': async ({ id }) => loadProduct(client, id, await store.getLang()),
    'products/create': async ({ details }) => ({ id: await createPhysical(client, details) }),
    'products/updateDetails': async ({ id, details }) => {
      await updateDetails(client, id, details);
      return {};
    },
    'products/updatePrice': async ({ id, price }) => {
      await updatePrice(client, id, price);
      return {};
    },
    'products/updateInventory': async ({ id, inventory, hasVariants }) => {
      if (hasVariants) throw new Error('This product has variants: stock is managed per variant.');
      await updateInventory(client, id, inventory, false);
      return {};
    },
    'files/upload': async ({ name, type, base64 }) => {
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return uploadImage(client, new Blob([bytes], { type }), name);
    },
    'lookups/load': ({ kind }) => loadLookup(client, kind),
    'attributes/list': () => loadAttributes(client),
    'attributes/options': ({ attributeId }) => {
      const id = Number(attributeId);
      if (!Number.isInteger(id) || id <= 0) throw new Error('Invalid attribute');
      return loadAttributeOptions(client, id);
    },

    'imports/save': async ({ products }) => {
      const valid = products.filter((p) => p && typeof p.sku === 'string' && p.sku.trim());
      const all = await store.updateImports((all) => {
        for (const p of valid) upsertScraped(all, p);
      });
      return { saved: valid.length, total: Object.keys(all).length };
    },
    'imports/list': () => store.getImports(),
    'imports/remove': async ({ skus }) => {
      await store.updateImports((all) => {
        for (const s of skus) if (!inFlight.has(s)) delete all[s];
      });
      return {};
    },
    'imports/assign': ({ skus, set, clear }) =>
      store.updateImports((all) => {
        for (const sku of skus) {
          const rec = all[sku];
          if (!rec || inFlight.has(sku)) continue;
          const assign: ImportAssign = { ...(rec.assign ?? {}) };
          if (set.categoryIds !== undefined) assign.categoryIds = cleanIds(set.categoryIds);
          if (set.collectionIds !== undefined) assign.collectionIds = cleanIds(set.collectionIds);
          if (set.brandId !== undefined) assign.brandId = set.brandId === null ? null : Number(set.brandId);
          if (set.status === 'draft' || set.status === 'published') assign.status = set.status;
          if (set.dimensions !== undefined) assign.dimensions = cleanDims(set.dimensions, assign.dimensions);
          for (const k of clear ?? []) delete assign[k];
          rec.assign = assign;
          if (rec.sync.shopszeId !== null) rec.sync.dirty = true;
        }
      }),
    'imports/edit': ({ sku, edits, assign }) =>
      store.updateImports((all) => {
        const rec = all[sku];
        if (!rec) return;
        if (inFlight.has(sku)) throw new Error('This product is being sent to Shopsze. Try again when it finishes.');
        if (edits === null) delete rec.edits;
        else rec.edits = edits;
        if (assign === null) delete rec.assign;
        else if (assign !== undefined) {
          rec.assign = {
            ...assign,
            categoryIds: assign.categoryIds && cleanIds(assign.categoryIds),
            collectionIds: assign.collectionIds && cleanIds(assign.collectionIds),
            dimensions: assign.dimensions && cleanDims(assign.dimensions),
            variantAttrs: assign.variantAttrs && cleanVariantAttrs(assign.variantAttrs),
          };
        }
        if (rec.sync.shopszeId !== null) rec.sync.dirty = true;
      }),
    'imports/settings/get': () => store.getImportSettings(),
    'imports/settings/set': async ({ settings }) => {
      await store.setImportSettings(settings);
      return store.getImportSettings();
    },
    'imports/sync': async ({ skus }) => {
      const settings = await store.getImportSettings();
      const lang = await store.getLang();
      for (const sku of skus) {
        if (inFlight.has(sku)) continue;
        inFlight.add(sku);
        try {
          // The sync owns only the `sync` field: product data re-grabbed from Riya meanwhile is kept, and marked dirty.
          const startProduct = JSON.stringify((await store.getImport(sku))?.product);
          const rec = await syncImport(
            {
              client,
              lang,
              fetchImage,
              getRecord: (s) => store.getImport(s),
              saveRecord: (r) =>
                store
                  .updateImports((all) => {
                    const cur = all[sku];
                    if (!cur) return;
                    const changed = JSON.stringify(cur.product) !== startProduct;
                    cur.sync = { ...r.sync, dirty: r.sync.dirty || (changed && r.sync.shopszeId !== null) };
                  })
                  .then(() => undefined),
              now: deps.now,
              cache: batchCache(),
            },
            sku,
            settings,
          );
          // Session gone: stop the batch, the UI will show the login screen.
          if (rec.sync.error?.kind === 'unauthorized') break;
        } finally {
          inFlight.delete(sku);
        }
      }
      return store.getImports();
    },
  };

  /** A worker killed mid-send leaves records on "syncing"; on startup nothing can be in flight, so release them. */
  async function recoverInterrupted(): Promise<number> {
    let n = 0;
    await store.updateImports((all) => {
      for (const r of Object.values(all)) {
        if (r.sync.status !== 'syncing' || inFlight.has(r.product.sku)) continue;
        r.sync.status = r.sync.shopszeId !== null ? 'partial' : 'error';
        r.sync.error = { kind: 'network', status: null, message: 'Send was interrupted. Please send again.', fieldErrors: {} };
        n++;
      }
    });
    return n;
  }

  async function handle(msg: unknown): Promise<Reply<unknown>> {
    const m = msg as { type?: string; req?: unknown };
    const h = m && typeof m.type === 'string' ? (handlers as Record<string, (r: any) => Promise<unknown>>)[m.type] : undefined;
    if (!h) return { ok: false, error: { kind: 'http', status: null, message: 'Unknown message', fieldErrors: {} } };
    try {
      return { ok: true, data: await h(m.req ?? {}) };
    } catch (e) {
      return { ok: false, error: toErrorInfo(e) };
    }
  }

  return { handle, client, recoverInterrupted };
}
