import assert from 'node:assert/strict';
import test from 'node:test';
import { installation } from './harness.mjs';
import { valuedStockJourney } from './stock-fixtures.mjs';

test('PIER-012: valued stock card retains event-time balances and filters warehouses', async t => {
  let outbound = 0;
  // Commands sharing a clock tick still follow their posted movement frontiers.
  const h = await installation({ now: new Date().toISOString(), outboundService: () => { outbound++; return new Response('Unexpected outbound request', { status: 503 }); } });
  t.after(() => h.close());
  const b = await valuedStockJourney(h);
  const requestsAfterSetup = outbound;
  const path = `/api/pier/stock-card?itemId=${b.item.id}`;
  const read = async (warehouse) => {
    const response = await h.request(path + (warehouse ? `&warehouse=${encodeURIComponent(warehouse)}` : ''));
    assert.equal(response.status, 200);
    return response.json();
  };
  const balances = card => card.rows.map(({ source, change, quantity, value }) => [source.id, change, quantity, value]);
  const north = [
    [b.receipt.id, '10', '10', '40.000000000000'],
    [b.shipment.id, '-2', '8', '32.000000000000'],
    [b.count.id, '0', '8', '32.000000000000'],
    [b.bill.id, '0', '8', '40.000000000000'],
  ];
  const card = await read('North');
  assert.equal(card.method, 'fifo');
  assert.equal(card.currency, 'USD');
  assert.deepEqual(balances(card), north);
  assert.deepEqual(card.rows[2].source, { kind: 'count', id: b.count.id });
  assert.deepEqual(card.rows[3].source, { kind: 'bill', id: b.bill.id, reference: 'North freight' });
  assert.deepEqual(b.bill.impacts, { inventory: '8.000000000000', cogs: '2.000000000000', expense: '0.000000000000' });
  assert.deepEqual(balances(await read('South')), [[b.south.id, '2', '2', '14.000000000000']]);
  assert.deepEqual(balances(await read()), [...north, [b.south.id, '2', '10', '54.000000000000']]);
  assert.deepEqual((await read('Between warehouses')).rows, []);

  const method = await h.command('costing.method', { method: 'average', confirm: true, reason: 'Review moving-average balances' });
  assert.deepEqual(balances(await read('North')), [...north, [method.id, '0', '8', '43.200000000000']]);
  assert.deepEqual(balances(await read('South')).at(-1), [method.id, '0', '2', '10.800000000000']);

  assert.equal((await h.request(path, { as: '' })).status, 401);
  const entered = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.equal((await h.request(path, { as })).status, 403);
  assert.equal(outbound, requestsAfterSetup);
});
