import test from 'node:test';
import assert from 'node:assert/strict';
import { installation } from './harness.mjs';

async function stock(h, bins, quantities) {
  const item = await h.command('item.save', { sku: `synthetic-wave-${quantities.join('-')}`, name: 'Warehouse unit', unit: 'each', barcode: `synthetic-wave-code-${quantities.join('-')}`, packSize: '1' });
  const supplier = await h.command('party.save', { name: 'Warehouse supplier', kind: 'supplier' });
  let po = await h.command('po.draft', { supplierId: supplier.id, promiseDate: '2026-11-01', reason: 'Warehouse journey stock', lines: [{ itemId: item.id, quantity: String(quantities.reduce((a, b) => a + b, 0)), price: '1' }] });
  await h.command('po.approve', { poId: po.id, version: po.version });
  po = await h.command('po.commit', { poId: po.id, version: po.version });
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-wave-delivery', lines: bins.map((bin, index) => ({ poLineId: po.lines[0].id, locationId: bin.id, quantity: String(quantities[index]), cost: '1' })) });
  return item;
}
const customer = h => h.command('party.save', { name: 'Warehouse customer', kind: 'customer' });
const pickup = h => h.command('carrier.save', { name: 'Warehouse pickup', warehouse: 'Wave warehouse', dock: 'Dock A', cutoff: '23:59', timeZone: 'America/Chicago' });
const order = (h, party, lines) => h.command('order.create', { customerId: party.id, warehouse: 'Wave warehouse', lines: lines.map(([item, quantity]) => ({ itemId: item.id, quantity, price: '3' })) });
const measure = (h, payload, carton = 1) => h.command('pack.measure', { ...payload, carton, weight: '1', length: '8', width: '6', height: '4' });

test('a cycle count holds only its bin until a matching physical recount and directs picks to available stock', async t => {
  await verifyBinHoldAndRecount(t);
  await verifyShortPickSkipsHeldBin(t);
  await verifyResumedPickUsesCurrentReservation(t);
});

async function verifyBinHoldAndRecount(t) {
  const h = await installation(); t.after(() => h.close());
  const warehouse = 'Wave warehouse';
  const held = await h.command('location.save', { name: 'A-01', kind: 'bin', warehouse });
  const open = await h.command('location.save', { name: 'B-01', kind: 'bin', warehouse });
  const target = await h.command('location.save', { name: 'C-01', kind: 'bin', warehouse });
  const transit = await h.command('location.save', { name: 'Transfer truck', kind: 'transit', warehouse });
  const item = await stock(h, [held, open], [4, 6]);
  const spare = await stock(h, [held], [2]);
  const party = await customer(h), carrier = await pickup(h);
  const so = await order(h, party, [[item, '5']]);
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [so.id] });
  const pick = bin => ({ waveId: wave.id, lineId: wave.lines.find(line => line.locationId === bin.id).id, binCode: bin.name, itemCode: item.barcode });
  const send = (from, to) => ({ itemId: item.id, fromLocationId: from.id, toLocationId: to.id, transitLocationId: transit.id, quantity: '1', reason: 'Bin replenishment' });
  const inbound = await h.command('transfer.send', send(open, held));
  const record = (count, lines, reason, opts) => h.command('count.record', { countId: count.id, version: count.version, lines, reason }, opts);
  const captured = await h.command('count.capture', { locationId: held.id });
  const discrepancy = await record(captured, captured.lines.map(line => ({ ...line, quantity: line.itemId === item.id ? '3' : line.quantity })), 'First shelf count');
  assert.equal(discrepancy.awaitingRecount, true);

  const snapshot = async () => {
    const state = await h.state();
    const { commands } = await (await h.request('/api/pier/export')).json();
    return { version: state.version, movements: state.movements, waves: state.waves, transfers: state.transfers, counts: state.counts, commands };
  };
  const before = await snapshot();
  const pickCommandId = crypto.randomUUID();
  const refused = await h.command('pick.scan', pick(held), { commandId: pickCommandId, error: 'BIN_AWAITING_RECOUNT' });
  assert.match(refused.error.message, /A-01 is awaiting recount/);
  await h.command('pick.short', pick(held), { error: 'BIN_AWAITING_RECOUNT' });
  await h.command('transfer.receive', { transferId: inbound.id }, { error: 'BIN_AWAITING_RECOUNT' });
  await h.command('transfer.send', send(open, held), { error: 'BIN_AWAITING_RECOUNT' });
  await h.command('transfer.send', { ...send(held, target), itemId: spare.id }, { error: 'BIN_AWAITING_RECOUNT' });
  await h.command('count.approve', { countId: discrepancy.id, version: discrepancy.version }, { error: 'COUNT_RECOUNT' });
  const exit = await h.request('/api/pier/native-export');
  assert.equal((await exit.json()).error.code, 'NATIVE_RECOUNT');
  assert.deepEqual(await snapshot(), before, 'refusals leave no physical effects or successful command results');

  const picked = await h.command('pick.scan', pick(open));
  assert.equal(picked.lines.find(line => line.locationId === open.id).status, 'picked');
  const transfer = await h.command('transfer.send', send(open, target));
  await h.command('transfer.receive', { transferId: transfer.id });
  const recount = await h.command('count.recount', { countId: discrepancy.id });
  await record(recount, [], 'Incomplete recount', { error: 'COUNT_LINES' });
  const beforeMatch = await h.state();
  const matched = await record(recount, recount.lines.map(line => ({ ...line, quantity: line.itemId === item.id ? '4.000000' : line.expected })), 'Rechecked shelf and found the last unit');
  assert.equal(matched.status, 'matched');
  const afterMatch = await h.state();
  assert.deepEqual(afterMatch.movements, beforeMatch.movements);
  assert.equal(afterMatch.counts.find(count => count.id === discrepancy.id).resolvedByCountId, matched.id);
  assert.equal(afterMatch.counts.find(count => count.id === discrepancy.id).awaitingRecount, false);
  assert.equal((await h.request('/api/pier/native-export')).status, 200);
  await h.command('pick.scan', pick(held), { commandId: pickCommandId });
  await h.command('transfer.receive', { transferId: inbound.id });
  await h.command('transfer.send', { ...send(held, target), quantity: '0.5' });
  await h.invariant();
}

async function verifyShortPickSkipsHeldBin(t) {
  const h = await installation(); t.after(() => h.close());
  const bins = [];
  for (const name of ['A-01', 'B-01', 'C-01']) {
    bins.push(await h.command('location.save', { name, kind: 'bin', warehouse: 'Wave warehouse' }));
  }
  const [source, held, overflow] = bins;
  const item = await stock(h, bins, [3, 3, 3]);
  const party = await customer(h), carrier = await pickup(h);
  const so = await order(h, party, [[item, '2']]);
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [so.id] });
  assert.equal(wave.lines[0].locationId, source.id);
  const count = await h.command('count.capture', { locationId: held.id });
  const hold = await h.command('count.record', {
    countId: count.id, version: count.version, reason: 'One unit missing',
    lines: count.lines.map(line => ({ ...line, quantity: '2' })),
  });
  assert.equal(hold.awaitingRecount, true);

  const short = await h.command('pick.short', { waveId: wave.id, lineId: wave.lines[0].id, reason: 'Source bin is short' });
  const rerouted = short.lines.find(line => line.overflowFrom === source.id);
  assert.equal(rerouted.locationId, overflow.id);
  assert.equal(rerouted.quantity, '2');
  await h.command('pick.scan', {
    waveId: wave.id, lineId: rerouted.id, binCode: overflow.name, itemCode: item.barcode, quantity: '2',
  });
  const state = await h.invariant();
  assert.equal(state.reservations.find(reservation => reservation.orderId === so.id).locationId, overflow.id);
  assert.equal(state.counts.find(count => count.id === hold.id).awaitingRecount, true);
}

test('zone picks merge only completed totes and shared walks retain each order’s short and overflow quantities', async t => {
  await verifyZoneToteMerge(t);
  await verifyTenOrderWave(t);
});

async function verifyZoneToteMerge(t) {
  const h = await installation(); t.after(() => h.close());
  const bins = [];
  for (const [name, zone] of [['A-01', 'East'], ['C-01', 'West']]) bins.push(await h.command('location.save', { name, zone, kind: 'bin', warehouse: 'Wave warehouse' }));
  const a = await stock(h, [bins[0]], [2]), b = await stock(h, [bins[1]], [3]);
  const party = await customer(h), carrier = await pickup(h), so = await order(h, party, [[a, '1'], [b, '1']]);
  let wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [so.id], pickMode: 'zone' });
  assert.deepEqual(wave.zones.map(z => [z.name, z.linesOpen]), [['East', 1], ['West', 1]]);
  const first = wave.lines[0], last = wave.lines[1], payload = { waveId: wave.id, orderId: so.id };
  await h.command('pick.scan', { waveId: wave.id, lineId: first.id, zone: 'West', binCode: bins[0].name, itemCode: a.barcode }, { error: 'PICK_ZONE' });
  wave = await h.command('pick.scan', { waveId: wave.id, lineId: first.id, zone: 'East', binCode: bins[0].name, itemCode: a.barcode });
  await h.command('pack.scan', { ...payload, code: a.barcode }); await measure(h, payload);
  const before = await h.state();
  await h.command('pack.close', payload, { error: 'ZONE_INCOMPLETE' });
  assert.equal((await h.state()).version, before.version, 'unfinished zone close is atomic');
  wave = await h.command('pick.scan', { waveId: wave.id, lineId: last.id, zone: 'West', binCode: bins[1].name, itemCode: b.barcode });
  assert.ok(wave.zones.every(z => z.linesOpen === 0));
  await h.command('pack.scan', { ...payload, code: b.barcode });
  const pack = await h.command('pack.close', payload);
  assert.deepEqual(pack.mergedZones, ['East', 'West']); assert.equal(pack.tote, wave.orders[0].tote);
  assert.equal((await h.state()).shipments.length, 0, 'merging and packing do not ship');
  await h.command('pack.dispatch', { ...payload, shipmentReference: 'synthetic-wave-merge' });
  const state = await h.invariant(); assert.equal(state.shipments[0].orderId, so.id);
}

async function verifyTenOrderWave(t) {
  const h = await installation(); t.after(() => h.close());
  const bins = [];
  for (const name of ['B-03', 'B-09']) bins.push(await h.command('location.save', { name, kind: 'bin', warehouse: 'Wave warehouse' }));
  const item = await stock(h, bins, [20, 2]), party = await customer(h), carrier = await pickup(h), orders = [];
  for (let n = 0; n < 10; n++) orders.push(await order(h, party, [[item, '2']]));
  let wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: orders.map(o => o.id) });
  assert.equal(new Set(wave.orders.map(o => o.tote)).size, 10);
  assert.ok(wave.lines.every(l => l.locationId === bins[0].id));
  const original = (await h.state()).reservations, first = wave.lines[0];
  await h.command('pick.scan', { waveId: wave.id, lineId: first.id, binCode: bins[1].name, itemCode: item.barcode }, { error: 'WRONG_BIN' });
  await h.command('pick.scan', { waveId: wave.id, lineId: first.id, binCode: bins[0].name, itemCode: bins[1].name }, { error: 'SCAN_BIN' });
  wave = await h.command('pick.short', { waveId: wave.id, lineId: first.id, reason: 'B-03 physically empty for this line' });
  let state = await h.state();
  assert.deepEqual(state.reservations.filter(r => r.orderId !== first.orderId), original.filter(r => r.orderId !== first.orderId));
  const overflow = wave.lines.find(l => l.overflowFrom === bins[0].id);
  assert.equal(overflow.locationId, bins[1].id);
  assert.ok(state.counts.some(count => count.locationId === bins[0].id));
  const short = wave.lines.find(l => l.orderId === orders[9].id);
  wave = await h.command('pick.scan', { waveId: wave.id, lineId: short.id, binCode: bins[0].name, itemCode: item.barcode });
  wave = await h.command('pick.short', { waveId: wave.id, lineId: short.id, reason: 'One physical unit missing' });
  assert.equal(wave.lines.find(l => l.id === short.id).short.unfilled, '1');
  for (const line of wave.lines.filter(l => l.status === 'open')) wave = await h.command('pick.scan', { waveId: wave.id, lineId: line.id, binCode: bins.find(b => b.id === line.locationId).name, itemCode: item.barcode, quantity: line.quantity });
  assert.equal(wave.status, 'picked');
  const allocations = (await h.state()).reservations;
  for (const [index, so] of orders.entries()) {
    const payload = { waveId: wave.id, orderId: so.id }, units = index === 9 ? 1 : 2;
    for (let unit = 0; unit < units; unit++) {
      await h.command('pack.scan', { ...payload, code: item.barcode });
      if (index === 0 && unit === 0) await h.command('pack.carton', payload);
    }
    await measure(h, payload); if (index === 0) await measure(h, payload, 2);
    await h.command('pack.close', payload);
    await h.command('pack.dispatch', { ...payload, shipmentReference: `synthetic-wave-shipment-${index}` });
  }
  state = await h.invariant();
  for (const shipment of state.shipments) for (const line of shipment.lines) {
    assert.ok(orders.find(o => o.id === shipment.orderId).lines.some(l => l.id === line.orderLineId));
    for (const link of line.reservations) assert.equal(allocations.find(r => r.id === link.reservationId).orderId, shipment.orderId);
  }
  assert.equal(state.shipments.length, 10);
  assert.deepEqual(state.orders.filter(o => o.lines.some(l => l.dispatched !== l.quantity)).map(o => o.id), [orders[9].id]);
  assert.equal(state.orders.find(o => o.id === orders[9].id).lines[0].backorder, '1');
}

async function verifyResumedPickUsesCurrentReservation(t) {
  const h = await installation(); t.after(() => h.close());
  const bins = [];
  for (const name of ['A-01', 'B-01']) bins.push(await h.command('location.save', { name, kind: 'bin', warehouse: 'Wave warehouse' }));
  const item = await stock(h, [bins[0]], [1]), party = await customer(h), carrier = await pickup(h);
  const first = await order(h, party, [[item, '1']]), second = await order(h, party, [[item, '1']]);
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [first.id] });
  const proposal = await h.command('proposal.prepare', { kind: 'reallocation', assumptions: 'Reviewed customer priority', evidence: [first.id, second.id], plan: { fromOrderId: first.id, toOrderId: second.id, itemId: item.id, quantity: '1' } });
  await h.command('proposal.approve', { proposalId: proposal.id, version: proposal.version });
  await h.command('proposal.execute', { proposalId: proposal.id, version: proposal.version });
  let po = await h.command('po.draft', { supplierId: (await h.state()).parties.find(p => p.kind === 'supplier').id, promiseDate: '2026-11-01', reason: 'Replacement stock', lines: [{ itemId: item.id, quantity: '1', price: '1' }] });
  await h.command('po.approve', { poId: po.id, version: po.version }); po = await h.command('po.commit', { poId: po.id, version: po.version });
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-wave-replacement', lines: [{ poLineId: po.lines[0].id, locationId: bins[1].id, quantity: '1', cost: '1' }] });
  await h.command('order.reserve', { orderId: first.id });
  const before = await h.state();
  assert.equal(before.reservations.find(r => r.orderId === first.id).locationId, bins[1].id);
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: bins[0].name, itemCode: item.barcode }, { error: 'STALE_ALLOCATION' });
  await h.command('pick.short', { waveId: wave.id, lineId: wave.lines[0].id, reason: 'Stale task' }, { error: 'STALE_ALLOCATION' });
  const after = await h.state();
  assert.equal(after.version, before.version); assert.deepEqual(after.movements, before.movements); assert.deepEqual(after.reservations, before.reservations);
}
