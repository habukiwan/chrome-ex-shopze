/**
 * QA suite for the Riya → Shopsze send flow (SKU linking, category append, SKU uniqueness, payload parity,
 * preflight, runtime robustness, sanitizer). Uses a stateful fake Shopsze server built on tests/helpers.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeFetch, ok, type Call } from './helpers';
import { createBackground } from '../src/background/handlers';
import { Store, memoryKV } from '../src/shared/storage';
import { scrapeHtml } from '../src/shared/riya/parse';
import { variantRows } from '../src/shared/riya/sync';
import { sanitizeHtml } from '../src/shared/sanitize';
import { buildCreatePayload, buildUpdatePayload, buildPricePayload, emptyDetails, forgetHashedIds } from '../src/shared/api/products';

const product = scrapeHtml(readFileSync(resolve(__dirname, 'fixtures/riya-product.html'), 'utf8'), 'https://uat-new.riya.com.sa').product!;
const SKU = product.sku;
const simple = { ...product, sizes: [] };
const DIMS = { weight: 0.3, length: 30, width: 20, height: 3 };
const PID = 321;

interface ServerOpts {
  /** Product search results; array of arrays = pages. Mutable: create adds the product here. */
  remote?: any[] | any[][];
  remoteVariants?: any[];
  /** Product 321 as stored on Shopsze. */
  categories?: any[];
  media?: any[];
  isCharity?: boolean;
  variants?: any[];
  status?: string;
  /** Create answers 422 sku taken and the next lookup returns `afterTaken`. */
  createSkuTaken?: { afterTaken: any[] };
  /** Called before a request is answered (to simulate concurrent actions); may return a response override. */
  hook?: (c: Call) => Promise<{ status?: number; json?: unknown } | void> | { status?: number; json?: unknown } | void;
}

function server(opts: ServerOpts = {}) {
  forgetHashedIds();
  let uploads = 0;
  const state = {
    remote: opts.remote ?? ([] as any[] | any[][]),
    variants: [...(opts.variants ?? [])] as any[],
    created: false,
  };
  const kv = memoryKV({ session: { token: 'T', user: {}, type: null, storeId: 1, hashedStoreId: null, savedAt: '' } });
  const productBody = () => ({
    id: PID,
    product_type: 'physical',
    name: { en: 'old', ar: 'قديم' },
    short_description: { en: '', ar: '' },
    description: { en: '', ar: '' },
    status: opts.status ?? 'draft',
    is_charity: opts.isCharity ?? false,
    categories: opts.categories ?? [{ id: 77 }],
    collections: [{ id: 5 }],
    media: opts.media ?? [{ file_path: 'product/img1.webp', is_default: true, sort_order: 0 }],
    variants: state.variants,
    variant_combinations: [],
    sku: SKU,
    weight: 0.4,
  });
  const routes: Parameters<typeof fakeFetch>[0] = [
    {
      method: 'GET',
      match: /\/api\/merchant\/products\?/,
      respond: (c) => {
        const r = state.remote;
        const pages: any[][] = Array.isArray(r[0]) ? (r as any[][]) : [r as any[]];
        const page = Number(new URL(c.url).searchParams.get('page') ?? 1);
        return ok({ items: pages[page - 1] ?? [], meta: { lastPage: pages.length } });
      },
    },
    { method: 'GET', match: /\/api\/merchant\/variants\?/, respond: () => ok({ items: opts.remoteVariants ?? [], meta: { lastPage: 1 } }) },
    {
      method: 'GET',
      match: '/api/merchant/attributes',
      respond: () => ok({ items: [{ id: 3, key: 'color', name: 'Color', type: 'color', is_color: true }, { id: 4, key: 'size', name: 'Size', type: 'select' }], meta: { lastPage: 1 } }),
    },
    { method: 'GET', match: '/api/merchant/attribute-options', respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    { method: 'POST', match: '/api/merchant/attribute-options', respond: (c) => ({ status: 201, json: { success: true, payload: { data: { id: 90, attribute_id: c.body.attribute_id } } } }) },
    { method: 'GET', match: '/api/merchant/warehouses', respond: () => ok({ items: [{ id: 9, name: 'Main' }], meta: { lastPage: 1 } }) },
    {
      method: 'POST',
      match: `/api/merchant/products/${PID}/variants`,
      respond: (c) => {
        const made = (c.body as any[]).map((v, i) => ({ id: 500 + state.variants.length + i, sku: v.sku }));
        state.variants.push(...made.map((m) => ({ ...m, values: [{ id: 1 }] })));
        return ok(made);
      },
    },
    { method: 'GET', match: /oraclecloud\.com/, respond: () => ({ body: new Blob(['img'], { type: 'image/webp' }) }) },
    { method: 'POST', match: '/api/files/upload', respond: () => ok({ path: `product/img${++uploads}.webp`, url: `https://cdn/img${uploads}.webp` }) },
    {
      method: 'POST',
      match: '/api/merchant/products/physical',
      respond: () => {
        if (opts.createSkuTaken) {
          state.remote = opts.createSkuTaken.afterTaken;
          return { status: 422, json: { message: 'api.product.sku_unique', errors: { sku: ['taken'] } } };
        }
        state.created = true;
        // From now on the SKU lookup finds it (another browser / cleared storage).
        state.remote = [{ id: PID, sku: SKU, product_type: 'physical' }];
        return { status: 201, json: { success: true, payload: { data: { id: PID } } } };
      },
    },
    { method: 'PUT', match: `/api/merchant/products/${PID}/price`, respond: () => ok({}) },
    { method: 'PUT', match: `/api/merchant/products/${PID}/inventory`, respond: () => ok({}) },
    { method: 'PUT', match: /\/api\/merchant\/product-variants\/\d+$/, respond: () => ok({}) },
    { method: 'GET', match: `/api/merchant/products/${PID}`, respond: () => ok(productBody()) },
    { method: 'PUT', match: `/api/merchant/products/${PID}`, respond: () => ok({}) },
  ];
  const base = fakeFetch(routes);
  const fetch: typeof base.fetch = async (input, init) => {
    if (opts.hook) {
      const method = (init?.method ?? 'GET').toUpperCase();
      let body: any = init?.body;
      if (typeof body === 'string') body = JSON.parse(body);
      const over = await opts.hook({ url: input, method, headers: (init?.headers ?? {}) as any, body });
      if (over) {
        base.calls.push({ url: input, method, headers: (init?.headers ?? {}) as any, body });
        return new Response(JSON.stringify(over.json ?? {}), { status: over.status ?? 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return base.fetch(input, init);
  };
  const bg = createBackground({ store: new Store(kv), fetch });
  const call = async (type: string, req: unknown = {}) => (await bg.handle({ type, req })) as any;
  const calls = base.calls;
  return { kv, calls, call, bg, state };
}

const path = (c: Call) => new URL(c.url).pathname;
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');
const creates = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && path(c) === '/api/merchant/products/physical');
const detailPuts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT' && path(c) === `/api/merchant/products/${PID}`);
/** Only lookup GETs (product/variant search) are allowed before preflight passes. */
const onlyLookups = (calls: Call[]) =>
  calls.every((c) => c.method === 'GET' && ['/api/merchant/products', '/api/merchant/variants'].includes(path(c)));

async function prepare(s: ReturnType<typeof server>, p: any = simple, settings: any = { categoryIds: [77], status: 'draft' }) {
  await s.call('imports/save', { products: [p] });
  await s.call('imports/settings/set', { settings });
}

// ---------------------------------------------------------------------------------------------
describe('1. existing SKU on Shopsze → UPDATE, never POST /products/physical', () => {
  it('local link exists (re-send of a synced product)', async () => {
    const s = server();
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    const before = s.calls.length;
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(creates(s.calls.slice(before))).toHaveLength(0);
    expect(detailPuts(s.calls.slice(before))).toHaveLength(1);
  });

  it('storage cleared after the first send → second send finds it by SKU and updates', async () => {
    const s = server();
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    await s.kv.remove('riyaImports');
    await s.call('imports/save', { products: [simple] });
    const before = s.calls.length;
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.shopszeId).toBe(PID);
    expect(creates(s.calls)).toHaveLength(1);
    expect(creates(s.calls.slice(before))).toHaveLength(0);
    expect(s.calls.slice(before).some((c) => path(c) === '/api/files/upload')).toBe(false);
  });

  it('match only on page 2 of the search results', async () => {
    const partial = Array.from({ length: 100 }, (_, i) => ({ id: 1000 + i, sku: `${SKU}-${i}` }));
    const s = server({ remote: [partial, [{ id: PID, sku: SKU, product_type: 'physical' }]] });
    await prepare(s);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.shopszeId).toBe(PID);
    expect(creates(s.calls)).toHaveLength(0);
    expect(s.calls.some((c) => /products\?/.test(c.url) && new URL(c.url).searchParams.get('page') === '2')).toBe(true);
  });

  it('remote SKU differs only by case and surrounding whitespace', async () => {
    const s = server({ remote: [{ id: PID, sku: `  ${SKU.toLowerCase()} \t` }] });
    await prepare(s);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.shopszeId).toBe(PID);
    expect(creates(s.calls)).toHaveLength(0);
  });

  it('local SKU differs only by case / whitespace from the Shopsze one', async () => {
    const local = { ...simple, sku: ` ${SKU.toLowerCase()} ` };
    const s = server({ remote: [{ id: PID, sku: SKU }] });
    await prepare(s, local);
    const r = await s.call('imports/sync', { skus: [local.sku] });
    expect(r.data[local.sku].sync.shopszeId).toBe(PID);
    expect(creates(s.calls)).toHaveLength(0);
    // Search term is trimmed.
    expect(new URL(s.calls.find((c) => /products\?/.test(c.url))!.url).searchParams.get('search')).toBe(SKU.toLowerCase());
  });
});

// ---------------------------------------------------------------------------------------------
describe('2. categories are APPENDED on update (details PUT and publish PUT)', () => {
  it('default categories: existing kept, new added, no duplicates, order preserved', async () => {
    const s = server({ remote: [{ id: PID, sku: SKU }], categories: [{ id: 77 }, { id: 30 }] });
    await prepare(s, simple, { categoryIds: [12, 77, 40], status: 'published' });
    await s.call('imports/assign', { skus: [SKU], set: { dimensions: DIMS } });
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(r.data[SKU].sync.error).toBeNull();
    const puts = detailPuts(s.calls);
    expect(puts).toHaveLength(2); // details + publish
    expect(puts[0].body.category_ids).toEqual([77, 30, 12, 40]);
    expect(puts[1].body.status).toBe('published');
    expect(puts[1].body.category_ids).toEqual([77, 30, 12, 40]);
  });

  it('per-product chosen categories are appended too (publish resumed after a failed publish)', async () => {
    let failPublish = true;
    const s = server({
      remote: [{ id: PID, sku: SKU }],
      categories: [{ id: 77 }, { id: 30 }],
      hook: (c) => {
        if (c.method === 'PUT' && path(c) === `/api/merchant/products/${PID}` && c.body?.status === 'published' && failPublish) {
          failPublish = false;
          return { status: 500, json: { message: 'boom' } };
        }
      },
    });
    await prepare(s);
    await s.call('imports/assign', { skus: [SKU], set: { categoryIds: [30, 15], status: 'published', dimensions: DIMS } });
    const r1 = await s.call('imports/sync', { skus: [SKU] });
    expect(r1.data[SKU].sync.failedStep).toBe('publish');
    const before = s.calls.length;
    const r2 = await s.call('imports/sync', { skus: [SKU] });
    expect(r2.data[SKU].sync.status).toBe('synced');
    const all = detailPuts(s.calls);
    expect(all.every((c) => JSON.stringify(c.body.category_ids) === JSON.stringify([77, 30, 15]))).toBe(true);
    expect(detailPuts(s.calls.slice(before)).at(-1)!.body.status).toBe('published');
  });
});

// ---------------------------------------------------------------------------------------------
describe('3. SKU uniqueness', () => {
  it('create 422 sku taken → links and updates (exactly one POST)', async () => {
    const s = server({ createSkuTaken: { afterTaken: [{ id: PID, sku: SKU, product_type: 'physical' }] } });
    await prepare(s);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(creates(s.calls)).toHaveLength(1);
    expect(detailPuts(s.calls)).toHaveLength(1);
  });

  it('create 422 sku taken but the owner is soft-deleted → error, no PUT, one POST only', async () => {
    const s = server({ createSkuTaken: { afterTaken: [{ id: PID, sku: SKU, deleted_at: '2026-01-01' }] } });
    await prepare(s);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(creates(s.calls)).toHaveLength(1);
    expect(s.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it.each([
    ['soft-deleted', { remote: [{ id: PID, sku: SKU, deleted_at: '2026-01-01' }] }, /deleted/],
    ['non-physical', { remote: [{ id: PID, sku: SKU, product_type: 'digital' }] }, /digital/],
    ['foreign variant (search)', { remote: [{ id: PID, sku: 'PARENT', variants: [{ sku: SKU.toLowerCase() }] }] }, /variant SKU/],
  ])('%s match → error, no PUT/POST/upload', async (_n, opts, msg) => {
    const s = server(opts as ServerOpts);
    await prepare(s);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.error.message).toMatch(msg);
    expect(writes(s.calls)).toHaveLength(0);
  });

  it('variant SKUs are unique case-insensitively (Arabic-only, look-alike, case, symbol-only names)', () => {
    const sizes = ['صغير', 'كبير', 'S/M', 'S M', 'S-M', 'SM', 's', 'S', '?', '*', 'S-M-2', ' صغير '].map((n) => ({
      name: /[a-z?*]/i.test(n) ? { en: n, ar: '' } : { en: '', ar: n },
      stock: 1,
      barcode: null,
    }));
    const rows = variantRows({ ...product, sizes } as any);
    const keys = rows.map((r) => r.sku.trim().toUpperCase());
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => k.startsWith(SKU.toUpperCase() + '-'))).toBe(true);
    // Arabic survives (not collapsed to X).
    expect(rows[0].sku).toContain('صغير');
  });

  it('re-send updates existing variants by PUT /product-variants/{id}; bulk POST only new ones, never with ids', async () => {
    const s = server({ remote: [{ id: PID, sku: SKU }], variants: [{ id: 700, sku: `${SKU}-S`, is_default: true, values: [{ id: 1 }] }] });
    await prepare(s, product);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    const puts = s.calls.filter((c) => c.method === 'PUT' && path(c).startsWith('/api/merchant/product-variants/'));
    expect(puts.map(path)).toEqual(['/api/merchant/product-variants/700']);
    const post = s.calls.find((c) => c.method === 'POST' && path(c) === `/api/merchant/products/${PID}/variants`)!;
    expect(post.body).toHaveLength(product.sizes!.length - 1);
    expect((post.body as any[]).every((v) => !('id' in v))).toBe(true);
    expect((post.body as any[]).some((v) => v.sku === `${SKU}-S`)).toBe(false);
    // Second re-send: everything is PUT, nothing POSTed.
    const before = s.calls.length;
    await s.call('imports/sync', { skus: [SKU] });
    const after = s.calls.slice(before);
    expect(after.filter((c) => c.method === 'PUT' && path(c).startsWith('/api/merchant/product-variants/'))).toHaveLength(product.sizes!.length);
    expect(after.some((c) => c.method === 'POST')).toBe(false);
  });

  it('re-send after storage cleared matches Shopsze variant SKUs case-insensitively (no duplicate bulk POST)', async () => {
    // Shopsze stored the variant SKUs in lower case (e.g. created by hand in the dashboard).
    const rows = variantRows(product);
    const s = server({
      remote: [{ id: PID, sku: SKU }],
      variants: rows.map((r, i) => ({ id: 800 + i, sku: r.sku.toLowerCase(), is_default: i === 0, values: [{ id: 1 }] })),
    });
    await prepare(s, product);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    expect(s.calls.some((c) => c.method === 'POST' && path(c) === `/api/merchant/products/${PID}/variants`)).toBe(false);
    expect(s.calls.filter((c) => c.method === 'PUT' && path(c).startsWith('/api/merchant/product-variants/'))).toHaveLength(rows.length);
  });
});

// ---------------------------------------------------------------------------------------------
describe('4. payload parity with the dashboard', () => {
  it.each([
    ['compare == price', 50, 50],
    ['compare < price', 50, 40],
  ])('compare_at_price is present and null when Riya %s', async (_n, price, cmp) => {
    const s = server();
    await prepare(s, { ...simple, price, compareAtPrice: cmp });
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
    const body = s.calls.find((c) => path(c) === `/api/merchant/products/${PID}/price`)!.body;
    expect(body).toEqual({ price, compare_at_price: null });
    expect('compare_at_price' in body).toBe(true);
  });

  it('price payload always has the compare_at_price key', () => {
    expect(buildPricePayload({ price: 5, compare_at_price: null })).toEqual({ price: 5, compare_at_price: null });
  });

  it('create body: first media is_default (exactly one default), is_charity false, sku, draft', async () => {
    const s = server();
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    const body = creates(s.calls)[0].body;
    expect(body.media[0].is_default).toBe(true);
    expect(body.media.filter((m: any) => m.is_default)).toHaveLength(1);
    expect(body.is_charity).toBe(false);
    expect(body.sku).toBe(SKU);
    expect(body.status).toBe('draft');
  });

  it('upload form sends visibility=public, folder/context=product', async () => {
    const s = server();
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    const up = s.calls.find((c) => path(c) === '/api/files/upload')!;
    expect(up.body).toBeInstanceOf(FormData);
    expect((up.body as FormData).get('visibility')).toBe('public');
    expect((up.body as FormData).get('folder')).toBe('product');
    expect((up.body as FormData).get('context')).toBe('product');
  });

  it('update body: product_type physical, no sku / inner_product_type, keeps the current is_charity', async () => {
    const s = server({ remote: [{ id: PID, sku: SKU }], isCharity: true });
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    const body = detailPuts(s.calls)[0].body;
    expect(body.product_type).toBe('physical');
    expect('sku' in body).toBe(false);
    expect('inner_product_type' in body).toBe(false);
    // Decision: create forces false (dashboard); update keeps the product's current value.
    expect(body.is_charity).toBe(true);
    expect(body.media[0].is_default).toBe(true);
  });

  it('payload builders: multiple defaults collapse to one; none → first', () => {
    const none = buildCreatePayload({ ...emptyDetails(), media: [{ file_path: 'a', is_default: false, sort_order: 0 }, { file_path: 'b', is_default: false, sort_order: 1 }] });
    expect((none.media as any[]).map((m) => m.is_default)).toEqual([true, false]);
    const many = buildUpdatePayload({ ...emptyDetails(), media: [{ file_path: 'a', is_default: true, sort_order: 0 }, { file_path: 'b', is_default: true, sort_order: 1 }] });
    expect((many.media as any[]).filter((m) => m.is_default)).toHaveLength(1);
  });

  it.todo('update with Shopsze media whose default is not the first item: keep Shopsze cover, or force media[0].is_default? (product decision)');
});

// ---------------------------------------------------------------------------------------------
describe('5. validation preflight blocks bad data before any write', () => {
  const cases: [string, any, string][] = [
    ['compare-at edited below price', { compareAtPrice: 10, price: 50 }, 'compare_at_price'],
    ['name longer than 255', { name: { en: 'x'.repeat(256), ar: 'ي' } }, 'name.en'],
    ['negative stock', { totalStock: -1 }, 'total_stock'],
    ['fractional stock', { totalStock: 2.5 }, 'total_stock'],
  ];
  it.each(cases)('new product: %s', async (_n, edits, field) => {
    const s = server();
    await prepare(s);
    await s.call('imports/edit', { sku: SKU, edits });
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('error');
    expect(r.data[SKU].sync.error?.kind).toBe('validation');
    expect(Object.keys(r.data[SKU].sync.error?.fieldErrors ?? {})).toContain(field);
    expect(onlyLookups(s.calls)).toBe(true);
  });

  it.each(cases)('already-linked product: %s', async (_n, edits, field) => {
    const s = server();
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    await s.call('imports/edit', { sku: SKU, edits });
    const before = s.calls.length;
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error?.kind).toBe('validation');
    expect(Object.keys(r.data[SKU].sync.error?.fieldErrors ?? {})).toContain(field);
    expect(writes(s.calls.slice(before))).toHaveLength(0);
  });

  it('alternative product: fractional size stock blocks before any write', async () => {
    const s = server();
    const sizes = product.sizes!.map((z, i) => ({ ...z, stock: i === 0 ? 1.5 : z.stock }));
    await prepare(s, { ...product, sizes });
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error?.kind).toBe('validation');
    expect(Object.keys(r.data[SKU].sync.error.fieldErrors)).toContain('variants.0.quantity');
    expect(onlyLookups(s.calls)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe('6. runtime robustness', () => {
  it('startup recovers stuck "syncing" records (linked → partial, unlinked → error), others untouched', async () => {
    const s = server();
    const other = { ...simple, sku: 'OTHER-1' };
    await s.call('imports/save', { products: [simple, other, { ...simple, sku: 'OK-1' }] });
    const all: any = await s.kv.get('riyaImports');
    all[SKU].sync.status = 'syncing';
    all[SKU].sync.shopszeId = PID;
    all['OTHER-1'].sync.status = 'syncing';
    await s.kv.set('riyaImports', all);
    expect(await s.bg.recoverInterrupted()).toBe(2);
    const list = (await s.call('imports/list')).data;
    expect(list[SKU].sync.status).toBe('partial');
    expect(list['OTHER-1'].sync.status).toBe('error');
    expect(list['OK-1'].sync.status).toBe('new');
    // Can be sent again afterwards.
    await s.call('imports/settings/set', { settings: { categoryIds: [77], status: 'draft' } });
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.status).toBe('synced');
  });

  it('re-grab during image upload (before create) keeps new data and marks dirty', async () => {
    let s!: ReturnType<typeof server>;
    let regrabbed = false;
    s = server({
      hook: async (c) => {
        if (!regrabbed && path(c) === '/api/files/upload') {
          regrabbed = true;
          await s.call('imports/save', { products: [{ ...simple, price: 999 }] });
        }
      },
    });
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    const rec = (await s.call('imports/list')).data[SKU];
    expect(rec.product.price).toBe(999);
    expect(rec.sync.status).toBe('synced');
    expect(rec.sync.dirty).toBe(true);
  });

  it('401 from a request made with an old token does not clear a newer session', async () => {
    let s!: ReturnType<typeof server>;
    s = server({
      hook: async (c) => {
        if (path(c) === `/api/merchant/products/${PID}/price`) {
          // User re-logged in (new token) while this request was in flight.
          await s.kv.set('session', { token: 'NEW', user: {}, type: null, storeId: 1, hashedStoreId: null, savedAt: '' });
          return { status: 401, json: { message: 'Unauthenticated' } };
        }
      },
    });
    await prepare(s);
    const r = await s.call('imports/sync', { skus: [SKU] });
    expect(r.data[SKU].sync.error.kind).toBe('unauthorized');
    expect(((await s.kv.get('session')) as any)?.token).toBe('NEW');
    expect(await s.kv.get('sessionExpired')).toBeUndefined();
  });

  it('401 with the current token clears the session (sanity)', async () => {
    const s = server({ hook: (c) => (path(c) === `/api/merchant/products/${PID}/price` ? { status: 401, json: {} } : undefined) });
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    expect(await s.kv.get('session')).toBeUndefined();
    expect(await s.kv.get('sessionExpired')).toBe(true);
  });

  it('editing a product while it is being sent is rejected and nothing changes', async () => {
    let s!: ReturnType<typeof server>;
    let editReply: any;
    s = server({
      hook: async (c) => {
        if (!editReply && path(c) === '/api/merchant/products/physical') {
          editReply = await s.call('imports/edit', { sku: SKU, edits: { price: 1 } });
        }
      },
    });
    await prepare(s);
    await s.call('imports/sync', { skus: [SKU] });
    expect(editReply.ok).toBe(false);
    expect(editReply.error.message).toMatch(/being sent/);
    expect((await s.call('imports/list')).data[SKU].edits).toBeUndefined();
  });

  it.todo('imports/assign during a send is silently ignored (returns ok, change dropped) — should it reject like imports/edit? (product decision)');
});

// ---------------------------------------------------------------------------------------------
const ALLOWED = 'a|b|strong|i|em|u|s|strike|p|br|span|div|ul|ol|li|h[1-6]|blockquote|hr|table|thead|tbody|tr|th|td';
/** Every "<" opens an allowed tag; no event handlers; hrefs only http(s)/mailto/tel/#/relative. */
function assertSafe(html: string) {
  const out = sanitizeHtml(html);
  const lt = [...out.matchAll(/</g)].map((m) => out.slice(m.index!));
  for (const rest of lt) expect(rest, out).toMatch(new RegExp(`^</?(${ALLOWED})[\\s>]`));
  expect(out, out).not.toMatch(/<[^>]*\son\w+\s*=/i);
  for (const m of out.matchAll(/href="([^"]*)"/g)) expect(m[1].replace(/[\s\u0000-\u001f]/g, ''), out).toMatch(/^(https?:|mailto:|tel:|#|\/)/i);
  expect(out, out).not.toMatch(/javascript:|data:text|<svg|<img|<script/i);
  return out;
}

describe('7. sanitizer neutralises XSS vectors', () => {
  it.each([
    '<img src=x onerror=alert(1)>',
    '<IMG SRC=x ONERROR=alert(1)>',
    '<a href=" javascript:alert(1)">x</a>',
    '<a href="java\tscript:alert(1)">x</a>',
    '<a href="&#106;avascript:alert(1)">x</a>',
    '<a href="jav&#x61;script&colon;alert(1)">x</a>',
    '<A HREF="JaVaScRiPt:alert(1)">x</A>',
    '<svg onload=alert(1)>',
    '<svg><script>alert(1)</script></svg>',
    '<SVG/ONLOAD=alert(1)>',
    '<scr<script>ipt>alert(1)</script>',
    '<<script>script>alert(1)<</script>/script>',
    '<p onclick="alert(1)" onmouseover=alert(1)>x</p>',
    '<a href="https://ok"onmouseover=alert(1)>x</a>',
    '<a/onclick=alert(1)>x</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
    '<iframe src="data:text/html,<script>alert(1)</script>"></iframe>',
    '<object data="data:text/html,x"></object>',
    '<p style="background:url(javascript:alert(1))">x</p>',
    '<!--<img src=x onerror=alert(1)>-->',
    '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
  ])('%s', (v) => {
    assertSafe(v);
  });

  it('broken/nested tags cannot reassemble a dangerous tag: "<<x>img src=x onerror=alert(1)>"', () => {
    assertSafe('<<x>img src=x onerror=alert(1)>');
  });

  it('broken/nested tags cannot reassemble a dangerous tag (uppercase): "<<X>IMG SRC=x ONERROR=alert(1)>"', () => {
    assertSafe('<<X>IMG SRC=x ONERROR=alert(1)>');
  });

  it('keeps safe formatting', () => {
    expect(sanitizeHtml('<P DIR="rtl"><A HREF="https://x.y/a?b=1">l</A></P>')).toBe('<p dir="rtl"><a href="https://x.y/a?b=1">l</a></p>');
  });
});
