import type { Session, PendingOtp } from './api/auth';
import type { Lang } from './config';
import type { ImportRecord, ImportSettings } from './riya/sync';

/** Minimal key-value interface so logic can be tested without chrome.storage. */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
}

export const chromeLocalKV: KV = {
  async get<T>(key: string) {
    const r = await chrome.storage.local.get(key);
    return r[key] as T | undefined;
  },
  async set<T>(key: string, value: T) {
    await chrome.storage.local.set({ [key]: value });
  },
  async remove(key: string) {
    await chrome.storage.local.remove(key);
  },
};

export function memoryKV(initial: Record<string, unknown> = {}): KV & { dump(): Record<string, unknown> } {
  const store: Record<string, unknown> = structuredClone(initial);
  return {
    async get<T>(key: string) {
      return (key in store ? structuredClone(store[key]) : undefined) as T | undefined;
    },
    async set<T>(key: string, value: T) {
      store[key] = structuredClone(value);
    },
    async remove(key: string) {
      delete store[key];
    },
    dump: () => structuredClone(store),
  };
}

export const KEYS = {
  session: 'session',
  pendingOtp: 'pendingOtp',
  sessionExpired: 'sessionExpired',
  lang: 'lang',
  imports: 'riyaImports',
  importSettings: 'importSettings',
} as const;

export const DEFAULT_IMPORT_SETTINGS: ImportSettings = { categoryIds: [], status: 'draft' };

/** Typed store with a write queue so concurrent read-modify-write updates never lose data. */
export class Store {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly kv: KV) {}

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  getSession() {
    return this.kv.get<Session>(KEYS.session);
  }
  async setSession(s: Session) {
    await this.kv.set(KEYS.session, s);
    await this.kv.remove(KEYS.pendingOtp);
    await this.kv.remove(KEYS.sessionExpired);
  }
  async clearSession(expired: boolean) {
    await this.kv.remove(KEYS.session);
    if (expired) await this.kv.set(KEYS.sessionExpired, true);
    else await this.kv.remove(KEYS.sessionExpired);
  }
  async isSessionExpired() {
    return (await this.kv.get<boolean>(KEYS.sessionExpired)) === true;
  }

  getPendingOtp() {
    return this.kv.get<PendingOtp>(KEYS.pendingOtp);
  }
  setPendingOtp(p: PendingOtp) {
    return this.kv.set(KEYS.pendingOtp, p);
  }
  clearPendingOtp() {
    return this.kv.remove(KEYS.pendingOtp);
  }

  async getLang(): Promise<Lang> {
    return (await this.kv.get<Lang>(KEYS.lang)) === 'ar' ? 'ar' : 'en';
  }
  setLang(l: Lang) {
    return this.kv.set(KEYS.lang, l);
  }

  async getImports(): Promise<Record<string, ImportRecord>> {
    return (await this.kv.get<Record<string, ImportRecord>>(KEYS.imports)) ?? {};
  }
  async getImport(sku: string): Promise<ImportRecord | undefined> {
    return (await this.getImports())[sku];
  }
  updateImports(fn: (all: Record<string, ImportRecord>) => void): Promise<Record<string, ImportRecord>> {
    return this.serialize(async () => {
      const all = await this.getImports();
      fn(all);
      await this.kv.set(KEYS.imports, all);
      return all;
    });
  }
  saveImport(rec: ImportRecord) {
    return this.updateImports((all) => {
      all[rec.product.sku] = rec;
    });
  }

  async getImportSettings(): Promise<ImportSettings> {
    return { ...DEFAULT_IMPORT_SETTINGS, ...((await this.kv.get<ImportSettings>(KEYS.importSettings)) ?? {}) };
  }
  setImportSettings(s: ImportSettings) {
    return this.kv.set(KEYS.importSettings, s);
  }
}
