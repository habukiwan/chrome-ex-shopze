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
