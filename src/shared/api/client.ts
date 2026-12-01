import { ApiError, extractFieldErrors, kindForStatus } from './errors';
import type { Lang } from '../config';

export interface Envelope<T = any> {
  success?: boolean;
  message?: string;
  payload?: { data?: T; meta?: any; errors?: any } & Record<string, any>;
  [k: string]: any;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  baseUrl: string;
  fetch: FetchLike;
  getToken: () => Promise<string | null>;
  getLang: () => Promise<Lang>;
  /** Called on any 401 from an authenticated call, before the error is thrown. */
  /** Called on 401 with the token that was used (null = none), so a stale request cannot log out a newer session. */
  onUnauthorized?: (usedToken: string | null) => Promise<void>;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  form?: FormData;
  /** Send the bearer token (default true). */
  auth?: boolean;
  /** Override Accept-Language for this call. */
  lang?: Lang;
  /** Abort after this many ms (default REQUEST_TIMEOUT_MS). */
  timeoutMs?: number;
}

export const REQUEST_TIMEOUT_MS = 60_000;
export const UPLOAD_TIMEOUT_MS = 300_000;

/** The one HTTP client used for every Shopsze call (runs in the background service worker). */
export class ApiClient {
  constructor(private readonly opts: ApiClientOptions) {}

  buildUrl(path: string, query?: RequestOptions['query']): string {
    const url = new URL(path, this.opts.baseUrl);
    if (url.protocol !== 'https:') throw new Error('Only HTTPS requests are allowed');
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === '') continue;
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  async request<T = any>(method: string, path: string, options: RequestOptions = {}): Promise<Envelope<T>> {
    const auth = options.auth !== false;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Language': options.lang ?? (await this.opts.getLang()),
    };
    let usedToken: string | null = null;
    if (auth) {
      const token = await this.opts.getToken();
      usedToken = token;
      if (!token) {
        if (this.opts.onUnauthorized) await this.opts.onUnauthorized(null);
        throw new ApiError({ kind: 'unauthorized', status: 401, message: 'Not logged in', fieldErrors: {} });
      }
      headers.Authorization = `Bearer ${token}`;
    }
    let body: BodyInit | undefined;
    if (options.form) {
      body = options.form; // browser sets multipart Content-Type with boundary
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }

    let res: Response;
    try {
      // Like the dashboard's axios timeout: a hung request must not keep the worker (and the row) busy forever.
      res = await this.opts.fetch(this.buildUrl(path, options.query), { method, headers, body, signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS) });
    } catch (e) {
      throw new ApiError({
        kind: 'network',
        status: null,
        message: e instanceof Error && e.message ? e.message : 'Network error',
        fieldErrors: {},
      });
    }

    let json: any = null;
    const text = await res.text();
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }

    if (!res.ok || (json && json.success === false)) {
      const status = res.ok ? 422 : res.status;
      if (status === 401 && auth && this.opts.onUnauthorized) await this.opts.onUnauthorized(usedToken);
      throw new ApiError({
        kind: res.ok ? 'validation' : kindForStatus(status),
        status,
        message: (json && typeof json.message === 'string' && json.message) || res.statusText || `HTTP ${status}`,
        fieldErrors: extractFieldErrors(json),
      });
    }
    return (json ?? {}) as Envelope<T>;
  }

  get<T = any>(path: string, opts?: RequestOptions) {
    return this.request<T>('GET', path, opts);
  }
  post<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.request<T>('POST', path, { ...opts, body });
  }
  put<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.request<T>('PUT', path, { ...opts, body });
  }
  delete<T = any>(path: string, body?: unknown, opts?: RequestOptions) {
    return this.request<T>('DELETE', path, { ...opts, body });
  }
  upload<T = any>(path: string, form: FormData, opts?: RequestOptions) {
    // Big images on slow links: allow much longer than a JSON call.
    return this.request<T>('POST', path, { timeoutMs: UPLOAD_TIMEOUT_MS, ...opts, form });
  }
}

/** payload.data, falling back to payload (some endpoints return the resource directly in payload). */
export function dataOf<T = any>(env: Envelope): T {
  const p = env.payload as any;
  if (p && p.data !== undefined) return p.data as T;
  return (p ?? env.data ?? env) as T;
}

export interface ListMeta {
  total: number;
  count: number;
  perPage: number;
  page: number;
  lastPage: number;
}

/** Normalizes the various list shapes: payload.data.items / payload.data[] / payload.items / items. */
export function listOf<T = any>(env: Envelope): { items: T[]; meta: ListMeta } {
  const p: any = env.payload ?? {};
  const d: any = p.data;
  let items: any[] = [];
  if (Array.isArray(d?.items)) items = d.items;
  else if (Array.isArray(d)) items = d;
  else if (Array.isArray(p.items)) items = p.items;
  else if (Array.isArray((env as any).items)) items = (env as any).items;
  const m: any = d?.meta ?? p.meta ?? (env as any).meta ?? {};
  const num = (...vals: any[]) => {
    for (const v of vals) if (v !== undefined && v !== null && !Number.isNaN(Number(v))) return Number(v);
    return undefined;
  };
  const count = num(m.count) ?? items.length;
  const perPage = num(m.perPage, m.per_page) ?? count;
  const page = num(m.page, m.current_page) ?? 1;
  const total = num(m.total) ?? items.length;
  const lastPage = num(m.lastPage, m.last_page, m.total_pages) ?? Math.max(1, Math.ceil(total / Math.max(1, perPage)));
  return { items, meta: { total, count, perPage, page, lastPage } };
}
