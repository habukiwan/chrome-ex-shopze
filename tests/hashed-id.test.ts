import { describe, it, expect } from 'vitest';
import { fakeFetch, ok, makeClient } from './helpers';
import { createPhysical, emptyDetails, findProductBySku, productIdOf } from '../src/shared/api/products';

/** Real backend ProductResource: `id` is an encrypted hashed id, `product_id` is the numeric one. */
const HASHED = 'eyJpdiI6IjVGM2xxV1hYIiwidmFsdWUiOiJhYmMifQ==';

describe('hashed product ids (backend ProductResource)', () => {
  it('productIdOf prefers numeric product_id and never returns NaN', () => {
    expect(productIdOf({ id: HASHED, product_id: 321 })).toBe(321);
    expect(productIdOf({ id: 321 })).toBe(321);
    expect(productIdOf({ id: '321' })).toBe(321);
    expect(productIdOf({ id: HASHED })).toBeNull();
    expect(productIdOf(null)).toBeNull();
  });

  it('create reads the numeric id from a 201 with a hashed id', async () => {
    const { fetch } = fakeFetch([
      { method: 'POST', match: '/api/merchant/products/physical', respond: () => ({ status: 201, json: { success: true, payload: { data: { id: HASHED, product_id: 321 }, meta: [] } } }) },
    ]);
    const client = makeClient(fetch);
    expect(await createPhysical(client, { ...emptyDetails(), category_ids: [1] })).toBe(321);
  });

  it('SKU lookup matches list items that carry hashed ids', async () => {
    const { fetch } = fakeFetch([
      { method: 'GET', match: /\/api\/merchant\/products\?/, respond: () => ok({ items: [{ id: HASHED, product_id: 321, sku: 'ABC-1', product_type: 'physical' }], meta: { lastPage: 1 } }) },
      { method: 'GET', match: /\/api\/merchant\/variants\?/, respond: () => ok({ items: [], meta: { lastPage: 1 } }) },
    ]);
    const hit = await findProductBySku(makeClient(fetch), 'abc-1');
    expect(hit?.id).toBe(321);
    expect(hit?.via).toBe('product');
  });
});

describe('product URLs use the hashed id (inventory SKU check only decodes hashed ids)', () => {
  it('after create, price / inventory / details / variants PUTs go to /products/{hashed}', async () => {
    const { forgetHashedIds, updateInventory, updatePrice, updateDetails, emptyInventory } = await import('../src/shared/api/products');
    const { saveVariants } = await import('../src/shared/api/variants');
    forgetHashedIds();
    const enc = encodeURIComponent(HASHED);
    const { fetch, calls } = fakeFetch([
      { method: 'POST', match: '/api/merchant/products/physical', respond: () => ({ status: 201, json: { success: true, payload: { data: { id: HASHED, product_id: 321 } } } }) },
      { method: 'PUT', match: /\/api\/merchant\/products\//, respond: () => ok({}) },
      { method: 'POST', match: /\/variants$/, respond: () => ok([]) },
    ]);
    const client = makeClient(fetch);
    const id = await createPhysical(client, { ...emptyDetails(), category_ids: [1] });
    await updatePrice(client, id, { price: 10, compare_at_price: null });
    await updateInventory(client, id, { ...emptyInventory(), sku: 'ABC-1' }, false);
    await updateDetails(client, id, { ...emptyDetails(), category_ids: [1] });
    await saveVariants(client, id, []);
    const paths = calls.slice(1).map((c) => c.url);
    expect(paths.every((u) => u.includes(`/api/merchant/products/${enc}`))).toBe(true);
    expect(paths.some((u) => u.includes('/products/321'))).toBe(false);
  });

  it('unknown hashed id (e.g. after a browser restart) is fetched once before the inventory PUT', async () => {
    const { forgetHashedIds, updateInventory, emptyInventory } = await import('../src/shared/api/products');
    forgetHashedIds();
    const { fetch, calls } = fakeFetch([
      { method: 'GET', match: '/api/merchant/products/321', respond: () => ok({ id: HASHED, product_id: 321, product_type: 'physical' }) },
      { method: 'PUT', match: /\/inventory$/, respond: () => ok({}) },
    ]);
    const client = makeClient(fetch);
    await updateInventory(client, 321, { ...emptyInventory(), sku: 'ABC-1' }, false);
    await updateInventory(client, 321, { ...emptyInventory(), sku: 'ABC-1' }, false);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'PUT').every((c) => c.url.includes(encodeURIComponent(HASHED)))).toBe(true);
  });
});

describe('inventory sends sku / barcode only when they change', () => {
  it('product already has this SKU and barcode (e.g. product 1340) -> neither is sent, even with a numeric URL', async () => {
    const { forgetHashedIds, updateInventory, emptyInventory } = await import('../src/shared/api/products');
    forgetHashedIds();
    const { fetch, calls } = fakeFetch([
      // A server that never returns hashed ids: the URL stays numeric, the body must still not clash.
      { method: 'GET', match: '/api/merchant/products/1340', respond: () => ok({ id: 1340, sku: 'ABC-1', barcode: '123' }) },
      { method: 'PUT', match: '/api/merchant/products/1340/inventory', respond: (c) => ('sku' in c.body ? { status: 422, json: { message: 'invalid', errors: { sku: ['This SKU is already in use.'] } } } : ok({})) },
    ]);
    const client = makeClient(fetch);
    await updateInventory(client, 1340, { ...emptyInventory(), sku: ' abc-1 ', barcode: '123', total_stock: 5 }, false);
    const put = calls.find((c) => c.method === 'PUT')!;
    expect('sku' in put.body).toBe(false);
    expect('barcode' in put.body).toBe(false);
    expect(put.body.total_stock).toBe(5);
  });

  it('a changed SKU or a product without one -> sent', async () => {
    const { forgetHashedIds, updateInventory, emptyInventory } = await import('../src/shared/api/products');
    forgetHashedIds();
    const { fetch, calls } = fakeFetch([
      { method: 'GET', match: '/api/merchant/products/7', respond: () => ok({ id: HASHED, product_id: 7, sku: null, barcode: 'OLD' }) },
      { method: 'PUT', match: /\/inventory$/, respond: () => ok({}) },
    ]);
    const client = makeClient(fetch);
    await updateInventory(client, 7, { ...emptyInventory(), sku: 'NEW-1', barcode: 'NEW' }, false);
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.body.sku).toBe('NEW-1');
    expect(put.body.barcode).toBe('NEW');
    // Next save with the same values: nothing to re-check.
    await updateInventory(client, 7, { ...emptyInventory(), sku: 'NEW-1', barcode: 'NEW' }, false);
    const second = calls.filter((c) => c.method === 'PUT')[1];
    expect('sku' in second.body).toBe(false);
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(1);
  });
});
