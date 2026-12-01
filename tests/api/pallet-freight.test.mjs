import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { basics, buy, installation, receive } from './harness.mjs';
import { destination, packedOrder } from './shipping-fixtures.mjs';

const pdfText = createRequire(import.meta.url)('pdf-parse/lib/pdf-parse.js');
const inventory = state => ({
  positions: state.positions, movements: state.movements, reservations: state.reservations, shipments: state.shipments,
});

test('SHIP-002 saves and prints a two-pallet freight quote before confirming pickup exactly once', async t => {
  const h = await installation();
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '4'), '4');
  let rule = await h.command('routing.save', { source: 'manual', mode: 'fixed', shortage: 'hold', eligible: ['North'] });
  rule = await h.command('routing.preview', { ruleId: rule.id, version: rule.version });
  await h.command('routing.activate', { ruleId: rule.id, version: rule.version });
  const { order, pack, payload } = await packedOrder(h, 3, { b });
  const entered = await h.request('/auth/dev/enter?as=member', { as: '', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
  const { operator } = await (await h.request('/auth/session', { as })).json();
  const grant = warehouses => h.command('role.set', { operatorId: operator.id, role: 'warehouse', permissions: { warehouses, locationIds: [] } });
  await grant(['South']);
  const path = `/api/pier/packs/${pack.id}/bill-of-lading.pdf`;
  const pallets = [
    { cartons: [1, 2], weight: '55.25', length: '48', width: '40', height: '28' },
    { cartons: [3], weight: '52.5', length: '48', width: '40', height: '22' },
  ];
  const quote = {
    packId: pack.id, version: pack.version, pallets, carrier: 'Harbor Freight Lines', quoteUsd: '320.45',
    scac: 'HARB', proNumber: 'HARB-40872', pickupDate: '2026-12-07', terms: 'Prepaid',
    shipFrom: 'North Warehouse\n10 Dock Road\nOakland, CA 94607', shipTo: 'Workshop\n20 Market Street\nSan Francisco, CA 94104',
    commodity: 'Brass bolts', nmfc: '117400', freightClass: '77.5', accessorials: ['Liftgate'],
  };
  const before = inventory(await h.state());
  await h.command('shipping.freight.save', quote, { as, error: 'SCOPE' });
  assert.equal((await h.request(path, { as })).status, 403);
  assert.equal((await h.request(path, { as: '' })).status, 401);
  await grant(['North']);
  const act = (type, payload, opts) => h.command(`shipping.freight.${type}`, payload, { as, ...opts });
  await act('pickup', { packId: pack.id, version: pack.version }, { error: 'FREIGHT_STATE' });
  await act('save', { ...quote, pallets: [pallets[0], { ...pallets[1], cartons: [2] }] }, { error: 'PALLET_CARTONS' });
  await act('save', { ...quote, pallets: [pallets[0]] }, { error: 'PALLET_CARTONS' });
  await act('save', { ...quote, pallets: [{ ...pallets[0], weight: '4.99' }, pallets[1]] }, { error: 'PALLET_WEIGHT' });
  assert.deepEqual(inventory(await h.state()), before);

  const saved = await act('save', quote);
  assert.deepEqual(saved.palletFreight.pallets, pallets);
  assert.equal(saved.palletFreight.quoteUsd, '320.45');
  assert.equal(saved.palletFreight.grossWeight, '107.75');
  assert.equal(saved.palletFreight.cartonWeight, '7.5');
  assert.equal(saved.palletFreight.pickedUpAt, null);
  const freightPickup = { packId: pack.id, version: saved.version };
  await act('pickup', { ...freightPickup, version: pack.version }, { error: 'STALE' });
  await h.command('shipping.prepare', { packId: pack.id, carton: 1, address: destination, email: 'buyer@example.test' }, { error: 'FREIGHT_STATE' });
  await h.command('pack.dispatch', { ...payload, shipmentReference: 'DIRECT-PACK' }, { error: 'FREIGHT_PICKUP' });
  await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'DIRECT-ORDER', lines: [{ orderLineId: order.lines[0].id, quantity: '3' }] }, { error: 'FREIGHT_PICKUP' });
  await h.restart();
  for (let i = 0; i < 2; i++) {
    const response = await h.request(path, { as });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { text } = await pdfText(Buffer.from(await response.arrayBuffer()));
    for (const field of ['BILL OF LADING', 'Harbor Freight Lines', 'HARB-40872', '2026-12-07', '77.5', '117400', 'Liftgate', '10 Dock Road', '20 Market Street', 'Cartons 1, 2', 'Cartons 3', '107.75 lb', order.reference])
      assert.ok(text.includes(field), `VICS PDF includes ${field}`);
    assert.ok(!text.includes('320.45'), 'the carrier form keeps the recorded quote private');
  }
  assert.deepEqual(inventory(await h.state()), before, 'neither the quote nor printing changes stock, reservations or shipments');
  await grant(['South']);
  await act('pickup', freightPickup, { error: 'SCOPE' });
  await grant(['North']);
  const [first, second] = await Promise.all([
    act('pickup', freightPickup, { commandId: 'freight-pickup' }),
    act('pickup', freightPickup, { commandId: 'freight-pickup-duplicate' }),
  ]);
  assert.equal(first.shipmentId, second.shipmentId);
  assert.equal(first.palletFreight.pickedUpBy, operator.id);
  assert.equal((await act('pickup', freightPickup, { commandId: 'freight-pickup' })).shipmentId, first.shipmentId);
  const state = await h.invariant();
  assert.equal(state.shipments.length, 1);
  assert.equal(state.shipments[0].reference, quote.proNumber);
  assert.equal(state.shipments[0].palletFreight.palletCount, 2);
  assert.equal(state.shipments[0].lines[0].quantity, '3');
  assert.equal(state.movements.length, before.movements.length + 1);
  assert.equal(state.positions.find(position => position.locationId === b.source.id).quantity, '1');
  assert.equal(state.reservations.filter(reservation => reservation.orderId === order.id).length, 0);
});
