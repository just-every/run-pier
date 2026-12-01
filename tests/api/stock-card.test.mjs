import assert from 'node:assert/strict';
import test from 'node:test';
import { installation } from './harness.mjs';
import { matchingStocktake, valuedStockJourney } from './stock-fixtures.mjs';

test('PIER-012: valued stock card retains event-time balances and filters warehouses', async t => {
  let outbound = 0;
  // Commands sharing a clock tick still follow their posted movement frontiers.
  const h = await installation({ now: new Date().toISOString(), outboundService: () => { outbound++; return new Response('Unexpected outbound request', { status: 503 }); } });
  t.after(() => h.close());
  const b = await valuedStockJourney(h);
  const { warehouse } = b.source;
  const destination = b.destination.warehouse;
  const requestsAfterSetup = outbound;
  const path = `/api/pier/stock-card?itemId=${b.item.id}`;
  const read = async (warehouse) => {
    const response = await h.request(path + (warehouse ? `&warehouse=${encodeURIComponent(warehouse)}` : ''));
    assert.equal(response.status, 200);
    return response.json();
  };
  const balances = card => card.rows.map(({ source, change, quantity, value }) => [source.id, change, quantity, value]);
  const expected = [
    [b.receipt.id, '10', '10', '40.000000000000'],
    [b.shipment.id, '-2', '8', '32.000000000000'],
    [b.count.id, '0', '8', '32.000000000000'],
    [b.bill.id, '0', '8', '40.000000000000'],
  ];
  const card = await read(warehouse);
  assert.equal(card.method, 'fifo');
  assert.equal(card.currency, 'USD');
  assert.deepEqual(balances(card), expected);
  assert.deepEqual(card.rows[2].source, { kind: 'count', id: b.count.id });
  assert.deepEqual(card.rows[3].source, { kind: 'bill', id: b.bill.id, reference: b.bill.reference });
  assert.deepEqual(b.bill.impacts, { inventory: '8.000000000000', cogs: '2.000000000000', expense: '0.000000000000' });
  assert.deepEqual(balances(await read(destination)), [[b.destinationReceipt.id, '2', '2', '14.000000000000']]);
  const company = [...expected, [b.destinationReceipt.id, '2', '10', '54.000000000000']];
  assert.deepEqual(balances(await read()), company);
  assert.deepEqual((await read(b.transit.warehouse)).rows, []);

  const stocktake = await matchingStocktake(h, b);
  const counted = [...expected, [stocktake.id, '0', '8', '40.000000000000']];
  assert.deepEqual(balances(await read(warehouse)), counted);
  assert.deepEqual((await read(warehouse)).rows.at(-1).source, { kind: 'count', id: stocktake.id });
  assert.ok(!(await read(destination)).rows.some(row => row.source.id === stocktake.id));

  const method = await h.command('costing.method', { method: 'average', confirm: true, reason: 'Review moving-average balances' });
  const averaged = [...counted, [method.id, '0', '8', '43.200000000000']];
  assert.deepEqual(balances(await read(warehouse)), averaged);
  assert.deepEqual(balances(await read(destination)).at(-1), [method.id, '0', '2', '10.800000000000']);

  // Older archives have the same approved records, but no ledger ordering fields.
  await h.db.batch([
    h.db.prepare("UPDATE pier_records SET data=json_remove(data,'$.ledgerFrontier','$.ledgerVersion') WHERE id IN (?,?,?)").bind(b.count.id, stocktake.id, method.id),
    h.db.prepare("UPDATE pier_records SET data=json_remove(data,'$.lateBills[0].ledgerFrontier','$.lateBills[0].ledgerVersion') WHERE id=?").bind(b.receipt.id),
  ]);
  assert.deepEqual(balances(await read(warehouse)), averaged);
  assert.deepEqual(balances(await read()), [...company, [stocktake.id, '0', '10', '54.000000000000']]);

  assert.equal((await h.request(path, { as: '' })).status, 401);
  const entered = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.equal((await h.request(path, { as })).status, 403);
  assert.equal(outbound, requestsAfterSetup);

  const other = await installation();
  t.after(() => other.close());
  const foreign = await other.request(path);
  assert.equal(foreign.status, 409);
  assert.equal((await foreign.json()).error.code, 'NOT_FOUND');
});
