import assert from 'node:assert/strict';
import test from 'node:test';
import { installation } from './harness.mjs';

const clock = now => ({ headers: { 'x-pier-test-now': now } });

test('REPORT-001: open line quantities and due dates follow each warehouse midnight and are retained in CSV', async t => {
  const h = await installation({ now: '2026-10-31T12:00:00.000Z' });
  t.after(() => h.close());
  const command = h.command;
  const item = await command('item.save', { sku: 'REPORT-BOLT', name: 'Bolt stock', unit: 'each', packSize: '1', variantFamily: 'Fasteners' });
  const customer = await command('party.save', { name: 'Workshop', kind: 'customer' });
  const supplier = await command('party.save', { name: 'Foundry', kind: 'supplier' });
  const rows = [{ itemId: item.id, quantity: '5.125', price: '2' }, { itemId: item.id, quantity: '1', price: '2' }];
  const purchase = async (warehouse, promiseDate, draftOnly = false) => {
    const po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: warehouse, promiseDate, reason: 'Restock bin', lines: rows });
    if (draftOnly) return po;
    await command('po.approve', { poId: po.id, version: po.version });
    return command('po.commit', { poId: po.id, version: po.version });
  };
  const receive = (po, bin, quantities, at) => command('receipt.create', {
    poId: po.id, supplierReference: 'Report delivery', lines: quantities.map((quantity, index) => ({ poLineId: po.lines[index].id, locationId: bin.id, cost: '2', quantity })),
  }, at);
  const dispatch = (order, quantities, at = {}) => command('dispatch.create', {
    orderId: order.id, shipmentReference: `Shipment-${order.reference}-${quantities[0]}`,
    lines: quantities.map((quantity, index) => ({ orderLineId: order.lines[index].id, quantity })),
  }, at);
  const fixtures = [];
  for (const [warehouse, timeZone] of [['Tokyo', 'Asia/Tokyo'], ['Chicago', 'America/Chicago']]) {
    const bin = await command('location.save', { name: `${warehouse} A1`, warehouse, kind: 'bin' });
    await command('carrier.save', { name: `${warehouse} pickup`, warehouse, timeZone, cutoff: '16:00', dock: 'Dock A' });
    await receive(await purchase(warehouse, '2026-10-31'), bin, ['5.125', '1']);
    const requestedDate = warehouse === 'Tokyo' ? '2026-10-31' : '2026-11-01';
    const order = await command('order.create', { customerId: customer.id, warehouse, requestedDate, channel: 'wholesale',
      ...(warehouse === 'Tokyo' ? { promiseDate: '2026-11-01' } : {}), lines: rows });
    await dispatch(order, ['2.25', '1']);
    let po = await purchase(warehouse, warehouse === 'Tokyo' ? '2026-11-01' : '2026-10-31');
    if (warehouse === 'Chicago') po = await command('po.confirm', { poId: po.id, version: po.version,
      promiseDate: '2026-11-01', source: 'Supplier acknowledgment', body: 'Delivery is confirmed for November 1.', confirm: true });
    await receive(po, bin, ['1.005', '1']);
    fixtures.push({ order, po, warehouse, timeZone, bin });
  }
  await purchase('Tokyo', '2026-10-30', true);
  const cancelled = await command('order.create', { customerId: customer.id, warehouse: 'Tokyo', requestedDate: '2026-10-31', lines: rows });
  await command('order.cancel', { orderId: cancelled.id, reason: 'Customer cancelled' });

  const report = async (now, filters = {}) => {
    const response = await h.request(`/api/pier/reports?${new URLSearchParams(filters)}`, clock(now));
    assert.equal(response.status, 200);
    return (await response.json()).overdueLines.rows;
  };
  const expected = ({ order, po, warehouse, timeZone }) => [
    { kind: 'Sales', documentId: order.id, lineId: order.lines[0].id, sourceUrl: `/app#sales/${order.id}`, outstandingQuantity: '2.875', dateBasis: warehouse === 'Tokyo' ? 'Customer promise' : 'Customer request' },
    { kind: 'Purchase', documentId: po.id, lineId: po.lines[0].id, sourceUrl: `/app#purchasing/${po.id}`, outstandingQuantity: '4.12', dateBasis: warehouse === 'Tokyo' ? 'Expected delivery' : 'Supplier confirmation' },
  ].map(row => ({ ...row, warehouse, timeZone, dueDate: '2026-11-01', cutoffDate: '2026-11-02' }));
  const picked = rows => rows.map(({ reference, itemId, sku, unit, customerId, channel, ...row }) => row)
    .sort((a, b) => a.warehouse.localeCompare(b.warehouse) || a.kind.localeCompare(b.kind));
  const before = '2026-11-02T05:59:59.999Z', midnight = '2026-11-02T06:00:00.000Z';
  assert.deepEqual(picked(await report('2026-11-01T14:59:59.999Z')), [], 'Tokyo is still on the due day');
  assert.deepEqual(picked(await report('2026-11-01T15:00:00.000Z')), picked(expected(fixtures[0])), 'Tokyo crosses midnight while it is still November 1 in UTC');
  assert.deepEqual(await report('2026-11-01T15:00:00.000Z', { asOf: '2026-11-01' }), [], 'explicit November 1 remains historical in Tokyo even when UTC is still on November 1');
  assert.deepEqual(picked(await report(before)), picked(expected(fixtures[0])), 'Chicago is still on the due day after the fall clock change');
  assert.deepEqual(picked(await report(midnight)), picked(fixtures.flatMap(expected)));

  const parameters = { warehouse: 'Chicago', variantFamily: 'Fasteners', customerId: customer.id, channel: 'wholesale', asOf: '2026-11-02' };
  assert.deepEqual(picked(await report(midnight, parameters)), picked(expected(fixtures[1])));
  assert.deepEqual((await report(midnight, { ...parameters, channel: 'retail' })).map(row => row.kind), ['Purchase']);
  assert.deepEqual(await report(midnight, { ...parameters, variantFamily: 'Other' }), []);
  const saved = await command('report.save', { name: 'Chicago overdue lines', parameters }, clock(midnight));
  const snapshot = await command('report.run', { reportId: saved.id, version: saved.version }, clock(midnight));
  assert.deepEqual(picked(snapshot.result.overdueLines.rows), picked(expected(fixtures[1])));

  const beforeChicagoClose = clock('2026-11-03T05:59:59.999Z');
  const later = '2026-11-03T06:30:00.000Z';
  for (const { order, po, bin } of fixtures) {
    await dispatch(order, ['0.125'], beforeChicagoClose);
    await receive(po, bin, ['0.12'], beforeChicagoClose);
    await dispatch(order, ['2.75'], clock(later));
    await receive(po, bin, ['4'], clock(later));
  }
  assert.deepEqual(await report(later), []);
  const historical = [...expected(fixtures[0]), ...expected(fixtures[1]).map(row => ({ ...row, outstandingQuantity: row.kind === 'Sales' ? '2.75' : '4' }))];
  assert.deepEqual(picked(await report(later, { asOf: '2026-11-02' })), picked(historical), 'the same UTC dispatch and receipt count toward November 2 in Chicago, but not Tokyo');
  const csv = await h.request(`/api/pier/report-snapshots/${snapshot.id}.csv`, clock(later));
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  const contents = await csv.text();
  const lines = contents.split('\r\n').filter(line => line.startsWith('"overdue-lines"'));
  assert.equal(lines.length, 2);
  for (const row of expected(fixtures[1])) {
    const raw = lines.find(line => line.includes(`"${h.origin}${row.sourceUrl}"`));
    assert.ok(raw);
    for (const value of [row.outstandingQuantity, row.dateBasis, row.timeZone, row.dueDate]) assert.ok(raw.includes(`"${value}"`));
  }
  const path = `/api/pier/report-snapshots/${snapshot.id}.csv`;
  assert.equal((await h.request(path, { as: '' })).status, 401);
  assert.equal((await h.request('/api/pier/reports', { as: '' })).status, 401);

  const separate = await installation();
  t.after(() => separate.close());
  const foreign = await separate.request(path);
  assert.equal((await foreign.json()).error.code, 'NOT_FOUND', 'another installation cannot resolve a retained snapshot ID');
  assert.deepEqual((await (await separate.request('/api/pier/reports')).json()).overdueLines.rows, []);
});
