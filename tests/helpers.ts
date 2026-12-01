import { ApiClient, type FetchLike } from '../src/shared/api/client';

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

type Route = { method: string; match: RegExp | string; respond: (call: Call) => { status?: number; json?: unknown; body?: Blob } };

/** Scriptable fake fetch that records every call. */
export function fakeFetch(routes: Route[]) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = (init.headers ?? {}) as Record<string, string>;
    let body: any = init.body;
    if (typeof body === 'string') body = JSON.parse(body);
    const call: Call = { url: input, method, headers, body };
    calls.push(call);
    const route = routes.find(
      (r) => r.method === method && (typeof r.match === 'string' ? new URL(input).pathname === r.match : r.match.test(input)),
    );
    if (!route) return new Response(JSON.stringify({ message: 'not found' }), { status: 404 });
    const out = route.respond(call);
    if (out.body) return new Response(out.body, { status: out.status ?? 200 });
    return new Response(JSON.stringify(out.json ?? {}), { status: out.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch, calls };
}

export function makeClient(fetch: FetchLike, token: string | null = 'TKN', onUnauthorized?: () => Promise<void>) {
  return new ApiClient({
    baseUrl: 'https://app.dev-v2.shopsze.com',
    fetch,
    getToken: async () => token,
    getLang: async () => 'en',
    onUnauthorized,
  });
}

export const ok = (data: unknown, extra: Record<string, unknown> = {}) => ({ json: { success: true, message: 'ok', payload: { data, ...extra } } });
