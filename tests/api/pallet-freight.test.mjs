import assert from 'node:assert/strict';
import test from 'node:test';
import { basics, buy, installation, receive } from './harness.mjs';
import { pdfText } from './pdf-text.mjs';
import { destination, packedOrder } from './shipping-fixtures.mjs';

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
  const draft = { packId: pack.id, version: pack.version, pallets };
  await h.command('shipping.freight.pack', draft, { as, error: 'SCOPE' });
  assert.equal((await h.request(path, { as })).status, 403);
  assert.equal((await h.request(path, { as: '' })).status, 401);
  await grant(['North']);
  const act = (type, payload, opts) => h.command(`shipping.freight.${type}`, payload, { as, ...opts });
  await act('pickup', { packId: pack.id, version: pack.version }, { error: 'FREIGHT_STATE' });
  await act('pack', { ...draft, pallets: [pallets[0], { ...pallets[1], cartons: [2] }] }, { error: 'PALLET_CARTONS' });
  await act('pack', { ...draft, pallets: [pallets[0]] }, { error: 'PALLET_CARTONS' });
  await act('pack', { ...draft, pallets: [{ ...pallets[0], weight: '4.99' }, pallets[1]] }, { error: 'PALLET_WEIGHT' });
  const withDraft = await act('pack', draft);
  await act('discardDraft', { packId: pack.id, version: pack.version }, { error: 'STALE' });
  const discarded = await act('discardDraft', { packId: pack.id, version: withDraft.version });
  assert.equal(discarded.palletManifest, undefined);
  const planned = await act('pack', { ...draft, version: discarded.version }, { commandId: 'freight-manifest' });
  assert.deepEqual(planned.palletManifest.pallets, pallets);
  await act('pickup', { packId: pack.id, version: planned.version }, { error: 'FREIGHT_STATE' });
  const ownerSave = (parts, opts) => h.command('shipping.freight.save', { ...quote, version: planned.version, ...parts }, opts);
  await act('save', { ...quote, version: planned.version }, { error: 'SCOPE' });
  await ownerSave({ commodity: 'Brass bolts 🦄' }, { error: 'DOCUMENT_TEXT' });
  assert.deepEqual((await h.state()).packs.find(value => value.id === pack.id).palletManifest, planned.palletManifest);
  assert.deepEqual(inventory(await h.state()), before);

  const saved = await ownerSave();
  assert.deepEqual(saved.palletFreight.pallets, pallets);
  assert.equal(saved.palletFreight.quoteUsd, '320.45');
  assert.equal(saved.palletFreight.grossWeight, '107.75');
  assert.equal(saved.palletFreight.cartonWeight, '7.5');
  assert.equal(saved.palletFreight.pickedUpAt, null);
  assert.equal(saved.palletManifest, undefined);
  await act('discardDraft', { packId: pack.id, version: saved.version }, { error: 'FREIGHT_STATE' });
  for (const door of ['/api/pier/state', '/api/pier/scope-export']) {
    const response = await h.request(door, { as });
    assert.equal(response.status, 200);
    const { packs } = await response.json();
    const freight = packs.find(row => row.id === pack.id);
    assert.deepEqual(freight.palletFreight.pallets, pallets);
    for (const key of ['quoteUsd', 'shipFrom', 'shipTo', 'billTo', 'terms', 'commodity', 'nmfc'])
      assert.equal(freight.palletFreight[key], undefined, `${door} excludes ${key}`);
    assert.equal(freight.freightBolId, undefined);
  }
  assert.equal((await h.request(path, { as })).status, 403);
  assert.equal((await h.request(`/api/pier/sales-documents/${saved.freightBolId}.pdf`, { as })).status, 403);
  const freightPickup = { packId: pack.id, version: saved.version };
  const other = await installation();
  t.after(() => other.close());
  assert.equal((await other.request(path)).status, 404, 'another installation cannot read this bill of lading');
  await other.command('shipping.freight.pickup', freightPickup, { error: 'NOT_FOUND' });
  await act('pickup', { ...freightPickup, version: pack.version }, { error: 'STALE' });
  await h.command('shipping.prepare', { packId: pack.id, carton: 1, address: destination, email: 'buyer@example.test' }, { error: 'FREIGHT_STATE' });
  await h.command('pack.dispatch', { ...payload, shipmentReference: 'DIRECT-PACK' }, { error: 'FREIGHT_PICKUP' });
  await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'DIRECT-ORDER', lines: [{ orderLineId: order.lines[0].id, quantity: '3' }] }, { error: 'FREIGHT_PICKUP' });
  await h.restart();
  const initialPdf = await (await h.request(path)).arrayBuffer();
  const template = (await h.state()).businessTemplates.find(row => row.kind === 'bill-of-lading');
  await h.command('print.template.save', { ...template, title: 'Future bill of lading', terms: 'Future carrier terms' });
  for (let i = 0; i < 2; i++) {
    const response = await h.request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const bytes = await response.arrayBuffer();
    assert.deepEqual(bytes, initialPdf, 'reprinting uses the saved pack and template versions');
    const text = await pdfText(new Uint8Array(bytes));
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
  assert.equal(first.palletFreight.quoteUsd, undefined);
  assert.equal(first.freightBolId, undefined);
  assert.equal((await act('pickup', freightPickup, { commandId: 'freight-pickup' })).shipmentId, first.shipmentId);
  const state = await h.invariant();
  assert.equal(state.shipments.length, 1);
  assert.equal(state.shipments[0].reference, quote.proNumber);
  assert.equal(state.shipments[0].palletFreight.palletCount, 2);
  assert.equal(state.shipments[0].lines[0].quantity, '3');
  assert.equal(state.movements.length, before.movements.length + 1);
  assert.equal(state.positions.find(position => position.locationId === b.source.id).quantity, '1');
  assert.equal(state.reservations.filter(reservation => reservation.orderId === order.id).length, 0);
  const date = state.shipments[0].createdAt.slice(0, 10);
  const report = await h.request(`/api/pier/dispatch-summary?date=${date}&timeZone=UTC&warehouse=North`);
  assert.equal(report.status, 200);
  assert.deepEqual((await report.json()).byCarrier.map(row => [row.carrier, row.shipments, row.cutoff]), [[quote.carrier, 1, null]]);
  assert.deepEqual(await (await h.request(path)).arrayBuffer(), initialPdf);
  const preview = await (await h.request(`/api/pier/privacy?kind=customer&subjectId=${b.customer.id}`)).json();
  assert.equal(preview.allowed, true);
  await h.command('privacy.eraseSubject', { kind: 'customer', subjectId: b.customer.id, planHash: preview.planHash, confirm: true });
  assert.equal((await h.request(path)).status, 410);
  assert.equal((await h.request(`/api/pier/sales-documents/${saved.freightBolId}.pdf`)).status, 410);
  const erased = await (await h.request('/api/pier/export')).json();
  assert.ok(!JSON.stringify(erased).includes('20 Market Street'));
  assert.ok(!JSON.stringify(erased).includes('10 Dock Road'));
  assert.deepEqual(erased.movements, state.movements);
  assert.equal(erased.shipments[0].id, first.shipmentId);
});
