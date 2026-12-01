import { inboundNotice } from './inbound-asn-fixture.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { basics, buy, installation, parse, receive } from "./harness.mjs";
import { destination } from "./shipping-fixtures.mjs";

// The warehouse floor through the public command door: scan-to-receive with an
// over and a short line, a pick wave whose wrong scans are refused and whose
// empty bin sends the picker to overflow, cartons packed and measured, and the
// day's dispatch summary and close. Barcodes and names are synthetic.
const zone = "America/Chicago";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

test("external carton tracking survives a partial dispatch and a retry after restart", async (t) => {
  const h = await installation();
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, "3"), "3");
  const order = await h.command("order.create", { customerId: b.customer.id, warehouse: "North", lines: [{ itemId: b.item.id, quantity: "4" }] });
  const carrier = await h.command("carrier.save", { name: "Parcel pickup", warehouse: "North", dock: "Dock A", cutoff: "16:00", timeZone: zone });
  const wave = await h.command("wave.release", { carrierId: carrier.id, orderIds: [order.id] });
  const payload = { waveId: wave.id, orderId: order.id };
  await h.command("pick.scan", { waveId: wave.id, lineId: wave.lines[0].id, binCode: b.source.name, itemCode: b.item.barcode, quantity: "2" });
  for (const carton of [1, 2]) {
    if (carton > 1) await h.command("pack.carton", payload);
    await h.command("pack.scan", { ...payload, code: b.item.barcode });
    await h.command("pack.measure", { ...payload, carton, weight: "1", length: "8", width: "6", height: "4" });
  }
  const packed = await h.command("pack.close", payload);
  const first = { ...payload, version: packed.version, carton: 1, carrier: " USPS ", trackingCode: " 00001234 " };
  const before = await h.state();
  await h.command("pack.tracking", { ...first, carton: 3 }, { error: "CARTON" });
  await h.command("pack.tracking", { ...first, carrier: "" }, { error: "TRACKING" });
  await h.command("pack.tracking", { ...first, trackingCode: "123\n456" }, { error: "TRACKING" });
  assert.deepEqual((await h.state()).packs, before.packs);
  let pack = await h.command("pack.tracking", first);
  await h.command("shipping.freight.pack", { packId: pack.id, version: pack.version }, { error: "SHIPPING_EXISTS" });
  await h.command("pack.tracking", first, { error: "STALE" });
  await h.command("shipping.prepare", { packId: pack.id, carton: 2, address: destination, email: "buyer@example.test" }, { error: "LABELS" });
  const second = { ...payload, carton: 2, carrier: "Local Parcel", trackingCode: "XY-56" };
  pack = await h.command("pack.tracking", { ...second, version: pack.version });
  pack = await h.command("pack.tracking", { ...second, version: pack.version, carrier: "", trackingCode: "" });
  assert.equal(pack.cartons[1].externalTracking, undefined);
  pack = await h.command("pack.tracking", { ...second, version: pack.version });
  const labelled = await h.state();
  assert.deepEqual(labelled.movements, before.movements);
  assert.deepEqual(labelled.reservations, before.reservations);
  assert.deepEqual(labelled.shipments, []);
  assert.deepEqual(labelled.shippingJobs, []);

  const dispatch = { ...payload, shipmentReference: "Outside handoff" }, commandId = crypto.randomUUID();
  const shipped = await h.command("pack.dispatch", dispatch, { commandId });
  await h.restart();
  assert.deepEqual(await h.command("pack.dispatch", dispatch, { commandId }), shipped);
  await h.command("pack.dispatch", dispatch, { error: "PACK_STATE" });
  await h.command("pack.tracking", { ...first, version: shipped.version }, { error: "PACK_STATE" });
  const state = await h.invariant();
  assert.equal(state.shipments.length, 1);
  const shipment = state.shipments[0];
  assert.equal(shipment.id, shipped.shipmentId);
  assert.equal(shipment.lines[0].quantity, "2");
  assert.deepEqual(shipment.tracking, [
    { source: "external", carton: 1, carrier: "USPS", trackingCode: "00001234" },
    { source: "external", carton: 2, carrier: "Local Parcel", trackingCode: "XY-56" },
  ]);
  assert.equal(shipment.deliveryStatus, undefined);
  const line = state.orders.find(row => row.id === order.id).lines[0];
  assert.deepEqual([line.dispatched, line.reserved, line.backorder], ["2", "1", "1"]);
  assert.equal(state.positions.find(position => position.locationId === b.source.id).quantity, "1");
  assert.deepEqual(state.movements.filter(movement => movement.documentId === shipment.id).map(movement => movement.quantity), ["-2000000"]);
  const exit = await (await h.request('/api/pier/native-export')).json();
  assert.match(exit.filters, /shipment history \(including carton tracking\)/);
  const history = await (await h.request(exit.historyExport)).json();
  assert.deepEqual(history.shipments.find(row => row.id === shipment.id).tracking, shipment.tracking);
});

test("warehouse floor: receive, wave pick, pack and dispatch summary", async (t) => {
  const h = await installation();
  t.after(() => h.close());
  const mug = await h.command("item.save", { sku: "MUG-12", name: "Blue Mug 12oz", unit: "each", barcode: "036000291452", caseBarcode: "10036000291459", packSize: "4" });
  const towel = await h.command("item.save", { sku: "TOWEL", name: "Tea towel", unit: "each", barcode: "4006381333931", packSize: "1" });
  const b03 = await h.command("location.save", { name: "B-03", warehouse: "Dallas", kind: "bin", barcode: "LOC-B03" });
  const b09 = await h.command("location.save", { name: "B-09", warehouse: "Dallas", kind: "bin" });
  const supplier = await h.command("party.save", { name: "Prairie Ceramics", kind: "supplier" });
  const [north, south] = [await h.command("party.save", { name: "North Cafe", kind: "customer" }), await h.command("party.save", { name: "South Deli", kind: "customer" })];
  await h.command("location.save", { name: "B-04", warehouse: "Dallas", kind: "bin", barcode: "036000291452" }, { error: "DUPLICATE" });
  let po = await h.command("po.draft", { supplierId: supplier.id, promiseDate: today, reason: "Restock", lines: [{ itemId: mug.id, quantity: "10", price: "2.5" }, { itemId: towel.id, quantity: "5", price: "1" }] });
  await h.command("po.approve", { poId: po.id, version: po.version });
  po = await h.command("po.commit", { poId: po.id, version: po.version });

  // scan-to-receive records an over and a short line.
  {
    let r = await h.command("receiving.start", { poId: po.id, locationId: b03.id });
    const scan = async (code, extra = {}) => (r = await h.command("receiving.scan", { receivingId: r.id, code, ...extra }));
    await scan("10036000291459"); // one case: 4
    await scan("0036000291452"); // the unit UPC read as EAN-13
    await scan("036000291452");
    await scan("4006381333931", { count: 3 });
    await h.command("receiving.scan", { receivingId: r.id, code: "999999" }, { error: "UNKNOWN_CODE" });
    const memberEntry = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
    assert.equal(memberEntry.status, 303);
    const memberCookie = memberEntry.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    await h.command('receiving.link', { receivingId: r.id, itemId: mug.id, version: mug.version, code: 'synthetic-pier-forbidden', quantity: '4', reason: 'Member cannot act as supervisor' }, { as: memberCookie, error: 'FORBIDDEN' });
    const beforeLink = await h.state();
    await h.command('receiving.link', { receivingId: r.id, itemId: mug.id, version: mug.version, code: 'synthetic-pier-unknown', quantity: '4', reason: 'Supervisor inspected supplier case' });
    const linked = (await h.state()).items.find(item => item.id === mug.id);
    assert.equal(linked.barcodes.at(-1).quantity, '4');
    assert.deepEqual((await h.state()).movements, beforeLink.movements, 'linking posts no stock');
    await h.command('receiving.link', { receivingId: r.id, itemId: towel.id, version: towel.version, code: 'synthetic-pier-unknown', quantity: '1', reason: 'Collision review' }, { error: 'DUPLICATE' });
    const linkAudit = await (await h.request('/api/pier/audit?itemId=' + mug.id)).json();
    const link = linkAudit.find(event => event.type === 'receiving.link' && event.outcome === 'accepted');
    assert.equal(link.code, 'synthetic-pier-unknown');
    assert.equal(link.reason, 'Supervisor inspected supplier case');
    assert.equal(link.resolution.itemId, mug.id);
    assert.equal(link.resolution.packQuantity, '4000000');
    assert.ok(link.changes.some(change => change.after?.barcodes?.some(barcode => barcode.code === 'synthetic-pier-unknown')));
    await scan("B-09"); // a bin label moves put-away to B-09
    await scan("10036000291459", { count: 2 });
    assert.equal(r.locationId, b09.id);
    await h.command("receiving.post", { receivingId: r.id, version: r.version, supplierReference: "ASN 7731" }, { error: "OVER_RECEIPT" });
    const receipt = await h.command("receiving.post", { receivingId: r.id, version: r.version, supplierReference: "ASN 7731", overReason: "Supplier shipped a spare case" });
    const v = Object.fromEntries(receipt.variance.map((x) => [x.itemId, x]));
    assert.deepEqual([v[mug.id].received, v[mug.id].over, v[towel.id].received, v[towel.id].short], ["14", "4", "3", "2"]);
    const s = await h.invariant(), at = (item, bin) => s.positions.find((p) => p.itemId === item.id && p.locationId === bin.id)?.quantity;
    assert.deepEqual([at(mug, b03), at(mug, b09), at(towel, b03)], ["6", "8", "3"]);
    assert.equal(s.purchaseOrders[0].lines.find((l) => l.itemId === towel.id).received, "3");
  }

  // confirmed SSCC receives every 856 pallet line once and invalid notices leave stock unchanged.
  {
    const items = [];
    for (let i = 1; i <= 2; i++) items.push(await h.command('item.save', {sku:`synthetic-pier-pallet-${i}`,name:`Pallet item ${i}`,unit:'each',packSize:'1'}));
    const bin = await h.command('location.save', {name:'Pallet receiving',warehouse:'Advance',kind:'bin'});
    let inbound = await h.command('po.draft', {supplierId:supplier.id,promiseDate:today,reason:'Supplier pallet',lines:items.map((item,index)=>({itemId:item.id,quantity:String(index+2),price:'1'}))});
    await h.command('po.approve',{poId:inbound.id,version:inbound.version}); inbound = await h.command('po.commit',{poId:inbound.id,version:inbound.version});
    let receiving = await h.command('receiving.start',{poId:inbound.id,locationId:bin.id});
    const x12 = inboundNotice(inbound.reference, items.map((item,index)=>({...item,quantity:String(index+2)})));
    const register = {receivingId:receiving.id,version:receiving.version,senderId:'SUPPLIER',receiverId:'PIER',x12};
    const original = await h.state();
    await h.command('receiving.notice',{...register,x12:x12.replace('SE*14*','SE*15*')},{error:'ASN'});
    assert.deepEqual((await h.state()).movements, original.movements);
    receiving = await h.command('receiving.notice',register);
    await h.command('item.save',{sku:'synthetic-pier-collision',name:'Collision',unit:'each',packSize:'1',barcode:'006141411234567890'},{error:'DUPLICATE'});
    await h.command('receiving.scan',{receivingId:receiving.id,code:']C100006141411234567890'},{error:'SSCC_CONFIRM'});
    assert.deepEqual((await h.state()).movements,original.movements);
    const payload = {receivingId:receiving.id,code:'(00)006141411234567890',confirmSscc:true}, commandId = crypto.randomUUID();
    const receipt = await h.command('receiving.scan',payload,{commandId});
    assert.equal(receipt.sscc,'006141411234567890');
    assert.deepEqual(receipt.lines.map(line=>line.quantity),['2','3']);
    assert.deepEqual(await h.command('receiving.scan',payload,{commandId}),receipt);
    await h.command('receiving.scan',payload,{error:'RECEIVING_STATE'});
    const exported = await (await h.request('/api/pier/export')).json();
    assert.equal(exported.receivings.find(row=>row.id===receiving.id).notices[0].x12,x12);
    assert.equal(exported.receipts.find(row=>row.id===receipt.id).advanceNotice.senderId,'SUPPLIER');
    await h.invariant();
  }

  let wave, so1, so2, ups;
  // a wave refuses wrong scans and sends a short pick to overflow.
  {
    ups = await h.command("carrier.save", { name: "UPS Ground", warehouse: "Dallas", dock: "Dock A", cutoff: "23:59", timeZone: zone });
    so1 = await h.command("order.create", { customerId: north.id, warehouse:"Dallas", promiseDate: today, lines: [{ itemId: mug.id, quantity: "5" }] });
    so2 = await h.command("order.create", { customerId: south.id, warehouse:"Dallas", promiseDate: today, lines: [{ itemId: mug.id, quantity: "3" }, { itemId: towel.id, quantity: "2" }] });
    for (const o of [so1, so2]) await h.command("order.carrier", { orderId: o.id, carrierId: ups.id });
    wave = await h.command("wave.release", { carrierId: ups.id, orderIds: [so1.id, so2.id] });
    assert.equal(wave.dock, "Dock A");
    const first = wave.lines[0];
    assert.equal(first.locationId, b03.id);
    const wrongBin = await h.command("pick.scan", { waveId: wave.id, lineId: first.id, binCode: "B-09", itemCode: "036000291452" }, { error: "WRONG_BIN" });
    assert.match(wrongBin.error.message, /B-03/);
    const wrongItem = await h.command("pick.scan", { waveId: wave.id, lineId: first.id, binCode: "LOC-B03", itemCode: "4006381333931" }, { error: "WRONG_ITEM" });
    assert.match(wrongItem.error.message, /TOWEL.*MUG-12/);
    const before = (await h.state()).reservations.filter((r) => r.orderId === so2.id);
    wave = await h.command("pick.scan", { waveId: wave.id, lineId: first.id, binCode: "LOC-B03", itemCode: "036000291452", quantity: "2" });
    wave = await h.command("pick.short", { waveId: wave.id, lineId: first.id, reason: "B-03 empty" });
    const reported = wave.lines.find((l) => l.id === first.id), overflow = wave.lines.find((l) => l.overflowFrom === b03.id);
    assert.deepEqual([reported.short.overflowLocationId, reported.short.moved, overflow.locationId, overflow.quantity], [b09.id, "3", b09.id, "3"]);
    const s = await h.invariant();
    assert.deepEqual(s.reservations.filter((r) => r.orderId === so2.id), before, "no other order's reservation moved");
    assert.ok(s.counts.some((c) => c.id === reported.short.countId && c.locationId === b03.id));
    for (const line of wave.lines.filter((l) => l.status === "open")) {
      const bin = line.locationId === b03.id ? "LOC-B03" : "B-09", code = line.itemId === mug.id ? "036000291452" : "4006381333931";
      wave = await h.command("pick.scan", { waveId: wave.id, lineId: line.id, binCode: bin, itemCode: code, quantity: line.quantity });
    }
    assert.equal(wave.status, "picked");
    assert.equal(wave.ordersPicked, 2);
    // Picked units stay reserved until they ship, but they never wait for or join a second wave.
    await h.command("wave.release", { carrierId: ups.id, orderIds: [so1.id, so2.id] }, { error: "ALREADY_PICKED" });
  }

  // cartons are packed, measured and dispatched; the day is summarized.
  {
    const pack = (type, payload, opts) => h.command(type, { waveId: wave.id, ...payload }, opts);
    for (const code of ["036000291452", "036000291452"]) await pack("pack.scan", { orderId: so1.id, code });
    await pack("pack.scan", { orderId: so1.id, code: "10036000291459" }, { error: "OVER_PACK" });
    for (let i = 0; i < 3; i++) await pack("pack.scan", { orderId: so1.id, code: "036000291452" });
    await pack("pack.close", { orderId: so1.id }, { error: "MEASURE" });
    await pack("pack.measure", { orderId: so1.id, carton: 1, weight: "6.5", length: "12", width: "10", height: "8" });
    assert.equal((await pack("pack.close", { orderId: so1.id })).status, "packed");
    const shipped = await pack("pack.dispatch", { orderId: so1.id, shipmentReference: "BOL 55120" });
    assert.equal(shipped.status, "shipped");
    await h.command("wave.release", { carrierId: ups.id, orderIds: [so1.id] }, { error: "NOTHING_TO_PICK" });
    for (let i = 0; i < 3; i++) await pack("pack.scan", { orderId: so2.id, code: "036000291452" });
    await pack("pack.carton", { orderId: so2.id });
    await pack("pack.scan", { orderId: so2.id, code: "4006381333931" });
    await pack("pack.close", { orderId: so2.id }, { error: "UNPACKED" });
    await pack("pack.scan", { orderId: so2.id, code: "4006381333931" });
    for (const carton of [1, 2]) await pack("pack.measure", { orderId: so2.id, carton, weight: "3", length: "10", width: "8", height: "6" });
    await pack("pack.close", { orderId: so2.id });

    const summary = async () => { const res = await h.request(`/api/pier/dispatch-summary?date=${today}&timeZone=${encodeURIComponent(zone)}`); assert.equal(res.status, 200); return res.json(); };
    let day = await summary();
    assert.deepEqual([day.ordersShipped, day.units, day.byCarrier[0].carrier, day.byCarrier[0].dock, day.allOut], [1, "5", "UPS Ground", "Dock A", false]);
    const kinds = day.exceptions.map((e) => `${e.kind}:${e.order ?? e.purchaseOrder}:${(e.kind === "short pick" ? e.overflow : e.reason) ?? ""}`);
    assert.deepEqual(kinds.sort(), [`not shipped:${so2.reference}:packed, not shipped`, `received over:${po.reference}:`, `received short:${po.reference}:`, `short pick:${so1.reference}:B-09`].sort());
    await pack("pack.dispatch", { orderId: so2.id, shipmentReference: "BOL 55121" });
    day = await summary();
    assert.deepEqual([day.ordersShipped, day.shipments, day.units, day.allOut], [2, 2, "10", true]);
    const s = await h.invariant(), at = (bin) => s.positions.find((p) => p.itemId === mug.id && p.locationId === bin.id).quantity;
    assert.deepEqual([at(b03), at(b09), s.reservations.length], ["3", "3", 0]);

    const closed = await h.command("dispatch.close", { date: today, timeZone: zone });
    assert.equal(closed.summary.ordersShipped, 2);
    assert.equal(closed.delivery.status, "not sent");
    await h.command("dispatch.delivered", { dayId: closed.id, version: closed.version, status: "sent" }, { error: "COMMAND" });
  }
  const priorItem = (await h.state()).items.find(r => r.id === mug.id);
  await h.command('item.save', { ...priorItem, name: 'Edited blue mug' });
  const exported = await (await h.request('/api/pier/export')).json();
  const events = await (await h.request('/api/pier/audit?itemId=' + mug.id)).json();
  assert.deepEqual(events, exported.auditEvents.filter(e => e.itemIds.includes(mug.id)));
  const refused = events.find(e => e.type === 'pick.scan' && e.reason === 'WRONG_ITEM');
  assert.equal(refused.outcome, 'refused'); assert.equal(refused.code, '4006381333931');
  assert.equal(refused.resolution.itemId, towel.id); assert.equal(refused.resolution.packQuantity, '1000000');
  assert.ok(events.some(e => e.type === 'receiving.scan' && e.outcome === 'accepted' && e.resolution?.itemId === mug.id));
  const edit = events.find(e => e.type === 'item.save' && e.changes.some(change => change.before?.name === 'Blue Mug 12oz'));
  assert.equal(edit.changes.find(change => change.id === mug.id).after.name, 'Edited blue mug');
  const actor = exported.auditEvents[0].actorId;
  const own = await (await h.request('/api/pier/audit?userId=' + actor)).json();
  assert.ok(own.every(e => e.actorId === actor));
  assert.ok((await (await h.request('/api/pier/audit?documentId=' + po.id)).json()).every(e => e.documentIds.includes(po.id)));
  await assert.rejects(h.db.prepare("UPDATE pier_audit SET outcome='accepted' WHERE id=?").bind(refused.id).run(), /AUDIT_APPEND_ONLY/);
  await assert.rejects(h.db.prepare('DELETE FROM pier_audit WHERE id=?').bind(refused.id).run(), /AUDIT_APPEND_ONLY/);
  await h.restartWithFreshSigningKey();
  assert.deepEqual(await (await h.request('/api/pier/audit?itemId=' + mug.id)).json(), events, 'audit survives Worker restart with fresh session');

});

// Added to the existing warehouse journey budget: every business effect uses
// the real authenticated Worker; only WooCommerce's network edge is synthetic.
test('KIT-001: concurrent channel kits, whole shortages, versioned picks, assembly, returns and exact cost', async t => {
  const { kitStock, kitFloor, kitExport, kitStockChange, kitMovementLinks } = await import('./kits-fixture.mjs');
  const incoming = [], publications = [];
  const h = await installation({ async outboundService(request) {
    const url = new URL(request.url);
    assert.equal(url.hostname,'kits.example.test');
    if (request.method === 'PUT') { const body=await request.json(); publications.push(body.stock_quantity); return Response.json({ id:1,...body }); }
    if (url.pathname.endsWith('/products')) return Response.json([{ id:1, type:'simple', name:'Case assortment', sku:'synthetic-pier-4' }]);
    if (url.pathname.endsWith('/orders')) return Response.json(incoming);
    throw new Error('Unexpected kit network request');
  } }); t.after(()=>h.close());
  const b = await kitStock(h);
  await h.command('channel.save', { name:'Kit shop', provider:'woocommerce', baseUrl:'https://kits.example.test', warehouse:'North', buffer:'1', credentials:{consumerKey:'synthetic-pier-6',consumerSecret:'synthetic-pier-7'} });
  assert.equal((await h.state()).channelListings[0].available,'14');
  incoming.push({ id:1,number:'1',status:'processing',currency:'USD',billing:{first_name:'Synthetic',last_name:'Buyer'},refunds:[],line_items:[{id:1,sku:b.assortment.sku,quantity:2,price:10}] });
  const [manual] = await Promise.all([
    h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.assortment.id,quantity:'2',price:'10'}]}),
    h.command('channel.sync',{}),
  ]);
  let s=await h.state();
  assert.equal(s.orders.length,2);
  assert.ok(s.orders.every(order=>order.lines[0].reserved==='2'));
  assert.equal(s.reservations.filter(r=>r.itemId===b.components[0].id).reduce((n,r)=>n+BigInt(r.quantity),0n),8000000n);
  assert.equal(s.reservations.filter(r=>r.itemId===b.components[1].id).reduce((n,r)=>n+BigInt(r.quantity),0n),4000000n);
  assert.equal(s.channelListings[0].available,'10');
  assert.ok(!s.forecasts.some(f=>f.itemId===b.assortment.id), 'A virtual kit is not purchased as independent stock');
  assert.equal(s.forecasts.find(f=>f.itemId===b.components[0].id&&f.warehouse==='North').reserved,'8');
  assert.equal(publications.at(-1),10);
  await h.command('kit.define',{itemId:b.assortment.id,version:b.definition.version,components:b.components.slice(0,2).map(part=>({itemId:part.id,quantity:'1',unit:'each'})),shortagePolicy:'block',reason:'Next version'});
  assert.equal((await h.state()).orders.find(o=>o.id===manual.id).lines[0].kit.revision,1);
  await kitFloor(h,b,manual);
  let report=await (await h.request('/api/pier/reports')).json();
  const margin=report.margin.bySku.find(row=>row.key===b.assortment.id);
  assert.deepEqual([Number(margin.revenue),Number(margin.cost),Number(margin.margin)],[20,8,12]);
  assert.equal(Number(report.valuation.reconciliation.difference),0);
  // A component drain leaves no partially reserved kit set.
  const drain=await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.components[0].id,quantity:'100',price:'1'}]});
  s=await h.state(); assert.equal(s.channelListings[0].available,'0');
  const before=await (await h.request('/api/pier/export')).json();
  await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.assortment.id,quantity:'1',price:'10'}]},{error:'KIT_SHORTAGE'});
  assert.equal((await h.state()).version,before.version);
  const currentDefinition=(await h.state()).kitDefinitions.filter(k=>k.itemId===b.assortment.id).sort((a,b)=>b.revision-a.revision)[0];
  await h.command('kit.define',{itemId:b.assortment.id,version:currentDefinition.version,components:b.definition.components,shortagePolicy:'backorder',reason:'Retain whole-kit backorders'});
  const short=await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.assortment.id,quantity:'1',price:'10'}]});
  assert.deepEqual([short.lines[0].reserved,short.lines[0].backorder],['0','1']);
  assert.equal((await h.state()).reservations.filter(r=>r.orderId===short.id).length,0);
  // Cancel only the drain: existing manual/channel reservations survive.
  await h.command('order.cancel',{orderId:drain.id,reason:'End shortage probe'});
  await h.command('sales.taxTable',{state:'IL',rate:'0',reason:'Owner reviewed synthetic kit quote tax'});
  let quote=await h.command('quote.create',{customerId:b.customer.id,warehouse:'North',shipTo:{state:'IL',country:'US'},lines:[{itemId:b.assortment.id,quantity:'1',price:'10'}]});
  assert.equal(quote.lines[0].kit.revision,3);
  assert.equal(quote.lines[0].reserved,'1');
  await h.command('dispatch.create',{orderId:quote.id,shipmentReference:'synthetic-pier-quote-1',lines:[{orderLineId:quote.lines[0].id,quantity:'1'}]},{error:'QUOTE_STATE'});
  const quoteDocument=await h.request(`/api/pier/orders/${quote.id}/packing-slip`);
  assert.equal(quoteDocument.status,200); assert.match(await quoteDocument.text(),/Quote.*Kit definition 3/s);
  quote=await h.command('quote.approve',{orderId:quote.id,version:quote.version,reason:'Reviewed exact kit quote price and margin'});
  await h.command('quote.accept',{orderId:quote.id,version:quote.version});
  await h.command('order.cancel',{orderId:quote.id,reason:'Quote lifecycle proof'});
  const packingSlip=await h.request(`/api/pier/orders/${manual.id}/packing-slip`);
  assert.match(await packingSlip.text(),/Kit definition 1.*Component picks and bins.*Kit bench/s);
  const movement=(itemId,quantity,status='sellable')=>({itemId,locationId:b.bin.id,status,quantity:String(quantity*1000000)});
  const reservation=(orderId,itemId,quantity)=>({orderId,itemId,locationId:b.bin.id,quantity:String(quantity*1000000)});
  const replay=async(type,payload,commandId)=>{
    const before=await kitExport(h);
    const result=await h.command(type,payload,{commandId});
    assert.deepEqual(await kitExport(h),before,'Replay changes no business record or successful command result');
    return result;
  };
  // Pause provider polling after its concurrent-order proof; its allocations remain protected.
  const channel=(await h.state()).channels[0];
  await h.command('channel.save',{...channel,enabled:false});
  const initial=await kitExport(h);
  const componentReservations=structuredClone(initial.reservations);
  let task=await h.command('kitting.plan' ,{itemId:b.display.id,quantity:'5',locationId:b.bin.id,bins:Object.fromEntries(b.components.map(part=>[part.id,b.bin.id])),direction:'assemble',reason:'Preassemble five displays'});
  const unapproved=await kitExport(h);
  await h.command('kitting.post',{taskId:task.id,version:task.version},{error:'APPROVAL'});
  assert.deepEqual(await kitExport(h),unapproved);
  await h.command('kitting.approve',{taskId:task.id,version:task.version});
  const taskCommand='synthetic-pier-assembly-1',taskPayload={taskId:task.id,version:task.version};
  task=await h.command('kitting.post',taskPayload,{commandId:taskCommand});
  const assembled=await kitExport(h);
  const assemblyMoves=[...b.components.map(part=>movement(part.id,-5)),movement(b.display.id,5)];
  kitStockChange(initial,assembled,{movements:assemblyMoves});
  kitMovementLinks(initial,assembled,task.id,assemblyMoves);
  assert.deepEqual(assembled.reservations,componentReservations,'Assembly preserves concurrent channel reservations');
  report=await (await h.request('/api/pier/reports')).json();
  const assemblyValue=report.valuation.rows.find(row=>row.itemId===b.display.id&&row.status==='sellable');
  assert.deepEqual([assemblyValue.quantity,Number(assemblyValue.value)],['5',30]);
  assert.deepEqual(assemblyValue.layers[0].parts.map(part=>[part.itemId,part.quantity,Number(part.value)]).sort(),b.components.map((part,n)=>[part.id,'5',5*(n+1)]).sort());
  await replay('kitting.post',taskPayload,taskCommand);
  const orderPayload={customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.display.id,quantity:'2',price:'12'}]};
  const displays=await h.command('order.create',orderPayload,{commandId:'synthetic-pier-display-order'});
  assert.equal(displays.lines[0].reserved,'2');
  const reserved=await kitExport(h);
  kitStockChange(assembled,reserved,{reservations:[reservation(displays.id,b.display.id,2)]});
  assert.deepEqual(reserved.reservations.filter(row=>row.itemId!==b.display.id),componentReservations,'Assembled kit orders reserve no components again');
  await replay('order.create',orderPayload,'synthetic-pier-display-order');
  await h.command('kit.define',{itemId:b.display.id,version:b.displayDefinition.version,components:b.components.map((part,n)=>({itemId:part.id,quantity:n===0?'2':'1',unit:'each'})),shortagePolicy:'backorder',reason:'New display composition while old kits remain'});
  const revised=await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.display.id,quantity:'1',price:'12'}]});
  assert.equal((await h.state()).reservations.filter(r=>r.orderId===revised.id&&r.itemId===b.display.id).length,0,'An old pre-assembled composition cannot satisfy a newer definition');
  await h.command('order.cancel',{orderId:revised.id,reason:'End versioned-stock probe'});
  const beforeShip=await kitExport(h);
  kitStockChange(reserved,beforeShip);
  const dispatchPayload={orderId:displays.id,shipmentReference:'synthetic-pier-shipment-5',lines:[{orderLineId:displays.lines[0].id,quantity:'2'}]};
  const shipment=await h.command('dispatch.create',dispatchPayload,{commandId:'synthetic-pier-display-dispatch'});
  const shipped=await kitExport(h),shipMoves=[movement(b.display.id,-2)];
  kitStockChange(beforeShip,shipped,{movements:shipMoves,reservations:[reservation(displays.id,b.display.id,-2)]});
  kitMovementLinks(beforeShip,shipped,shipment.id,shipMoves);
  assert.deepEqual(shipment.lines[0].components,[{itemId:b.display.id,quantity:'2'}]);
  const link=shipment.lines[0].reservations[0];
  assert.equal(link.reservationId,reserved.reservations.find(row=>row.orderId===displays.id).id);
  assert.equal(link.movementId,shipped.movements.at(-1).id);
  assert.equal(link.quantity,'2');
  assert.deepEqual(shipped.reservations,componentReservations,'Dispatch preserves every other order allocation');
  await replay('dispatch.create',dispatchPayload,'synthetic-pier-display-dispatch');
  const payload={shipmentId:shipment.id,shipmentLineId:shipment.lines[0].id,locationId:b.bin.id,quantity:'1',reason:'Inspect each returned component'};
  await h.command('return.create',payload,{error:'KIT_INSPECTION'});
  assert.deepEqual(await kitExport(h),shipped);
  const returnPayload={...payload,inspection:b.components.map(part=>({itemId:part.id,condition:'sellable',reason:'Checked intact'}))};
  const returned=await h.command('return.create',returnPayload,{commandId:'synthetic-pier-display-return'});
  const quarantined=await kitExport(h),returnMoves=[movement(b.display.id,1,'quarantine')];
  kitStockChange(shipped,quarantined,{movements:returnMoves});
  kitMovementLinks(shipped,quarantined,returned.id,returnMoves);
  assert.deepEqual([returned.shipmentId,returned.shipmentLineId,returned.kit.id],[shipment.id,shipment.lines[0].id,b.displayDefinition.id]);
  report=await (await h.request('/api/pier/reports')).json();
  assert.equal(Number(report.valuation.rows.find(row=>row.itemId===b.display.id&&row.status==='quarantine').value),6);
  await replay('return.create',returnPayload,'synthetic-pier-display-return');
  await h.command('return.approve',{returnId:returned.id,version:returned.version});
  const restockPayload={returnId:returned.id,version:returned.version};
  await h.command('return.restock',restockPayload,{commandId:'synthetic-pier-display-restock'});
  const restocked=await kitExport(h),restockMoves=[movement(b.display.id,-1,'quarantine'),movement(b.display.id,1)];
  kitStockChange(quarantined,restocked,{movements:restockMoves});
  kitMovementLinks(quarantined,restocked,returned.id,restockMoves);
  await replay('return.restock',restockPayload,'synthetic-pier-display-restock');
  let disassembly=await h.command('kitting.plan',{itemId:b.display.id,definitionId:b.displayDefinition.id,quantity:'1',locationId:b.bin.id,bins:Object.fromEntries(b.components.map(part=>[part.id,b.bin.id])),direction:'disassemble',reason:'Recover returned display components'});
  await h.command('kitting.approve',{taskId:disassembly.id,version:disassembly.version});
  const disassemblyPayload={taskId:disassembly.id,version:disassembly.version};
  await h.command('kitting.post',disassemblyPayload,{commandId:'synthetic-pier-display-disassembly'});
  const disassembled=await kitExport(h),disassemblyMoves=[movement(b.display.id,-1),...b.components.map(part=>movement(part.id,1))];
  kitStockChange(restocked,disassembled,{movements:disassemblyMoves});
  kitMovementLinks(restocked,disassembled,disassembly.id,disassemblyMoves);
  assert.deepEqual(disassembled.reservations,componentReservations);
  await replay('kitting.post',disassemblyPayload,'synthetic-pier-display-disassembly');
  report=await (await h.request('/api/pier/reports')).json();
  for(const [n,part] of b.components.entries()) {
    const position=report.valuation.rows.find(row=>row.itemId===part.id&&row.locationId===b.bin.id&&row.status==='sellable');
    const quantity=[22,24,26][n];
    assert.deepEqual([position.quantity,Number(position.value)],[String(quantity),quantity*(n+1)]);
    const recovered=position.layers.filter(layer=>layer.quantity==='1');
    assert.equal(recovered.reduce((sum,layer)=>sum+Number(layer.value),0),n+1,'Disassembly recovers the actual component cost');
    assert.deepEqual(recovered.map(layer=>layer.sourceId),[initial.receipts[0].lines.find(line=>line.itemId===part.id).movementId],'Recovered components keep their original receipt source');
  }
  const displayMargin=report.margin.bySku.find(row=>row.key===b.display.id);
  assert.deepEqual([Number(displayMargin.revenue),Number(displayMargin.cost),Number(displayMargin.margin)],[24,12,12]);
  assert.equal(Number(report.valuation.reconciliation.difference),0);
  const net=report.kitMargins.find(row=>row.key===b.display.id);
  assert.deepEqual([net.quantity,net.returned,Number(net.revenue),Number(net.cost),Number(net.margin)],['1','1',12,6,6]);
  assert.equal(disassembled.kittingTasks.filter(task=>task.status==='posted').length,2);
  assert.equal(disassembled.returns[0].inspection.length,3);
  s=await h.state();
  for(const position of s.positions) assert.ok(Number(position.available)>=0);
  assert.equal(s.positions.find(p=>p.itemId===b.display.id&&p.status==='sellable').quantity,'3');
  await h.restart();
  assert.deepEqual(await kitExport(h),disassembled,'Restart retains exact movements, allocations and command results');
  await replay('kitting.post',taskPayload,taskCommand);
  await replay('order.create',orderPayload,'synthetic-pier-display-order');
  await replay('dispatch.create',dispatchPayload,'synthetic-pier-display-dispatch');
  await replay('return.create',returnPayload,'synthetic-pier-display-return');
  await replay('return.restock',restockPayload,'synthetic-pier-display-restock');
  await replay('kitting.post',disassemblyPayload,'synthetic-pier-display-disassembly');

  // Isolated scarce stock makes an accidental second component claim visible.
  const scarce=await h.command('item.save',{sku:'synthetic-pier-950',name:'Scarce component',unit:'each',packSize:'1'});
  const scarceKit=await h.command('item.save',{sku:'synthetic-pier-951',name:'Scarce display',unit:'kit',packSize:'1'});
  let scarcePo=await h.command('po.draft',{supplierId:b.supplier.id,destinationWarehouse:'North',promiseDate:'2026-11-01',reason:'Exact scarce stock',lines:[{itemId:scarce.id,quantity:'1',price:'7'}]});
  await h.command('po.approve',{poId:scarcePo.id,version:scarcePo.version});
  scarcePo=await h.command('po.commit',{poId:scarcePo.id,version:scarcePo.version});
  await h.command('receipt.create',{poId:scarcePo.id,supplierReference:'synthetic-pier-952',lines:[{poLineId:scarcePo.lines[0].id,locationId:b.bin.id,quantity:'1',cost:'7'}]});
  // The first component is available, so a refusal on the second also proves rollback.
  await h.command('kit.define',{itemId:scarceKit.id,components:[{itemId:b.components[2].id,quantity:'1',unit:'each'},{itemId:scarce.id,quantity:'1',unit:'each'}],shortagePolicy:'backorder',reason:'Protected reservation probe'});
  const owner=await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:scarce.id,quantity:'1',price:'10'}]});
  const blocked=await h.command('kitting.plan',{itemId:scarceKit.id,quantity:'1',locationId:b.bin.id,bins:{[b.components[2].id]:b.bin.id,[scarce.id]:b.bin.id},direction:'assemble',reason:'Cannot steal another order allocation'});
  await h.command('kitting.approve',{taskId:blocked.id,version:blocked.version});
  const protectedStock=await kitExport(h);
  await h.command('kitting.post',{taskId:blocked.id,version:blocked.version},{commandId:'synthetic-pier-scarce-assembly',error:'KIT_STOCK'});
  assert.deepEqual(await kitExport(h),protectedStock,'Refused assembly changes no business exports or successful commands');
  await h.command('order.cancel',{orderId:owner.id,reason:'Release scarce component for assembly'});
  const released=await kitExport(h);
  await h.command('kitting.post',{taskId:blocked.id,version:blocked.version},{commandId:'synthetic-pier-scarce-assembly'});
  const scarceAssembled=await kitExport(h);
  kitStockChange(released,scarceAssembled,{movements:[movement(b.components[2].id,-1),movement(scarce.id,-1),movement(scarceKit.id,1)]});
  const scarceOrder=await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:scarceKit.id,quantity:'1',price:'15'}]});
  assert.deepEqual([scarceOrder.lines[0].reserved,scarceOrder.lines[0].backorder],['1','0']);
  const scarceReserved=await kitExport(h);
  kitStockChange(scarceAssembled,scarceReserved,{reservations:[reservation(scarceOrder.id,scarceKit.id,1)]});
  const scarceShipment=await h.command('dispatch.create',{orderId:scarceOrder.id,shipmentReference:'synthetic-pier-953',lines:[{orderLineId:scarceOrder.lines[0].id,quantity:'1'}]});
  kitStockChange(scarceReserved,await kitExport(h),{movements:[movement(scarceKit.id,-1)],reservations:[reservation(scarceOrder.id,scarceKit.id,-1)]});
  assert.deepEqual(scarceShipment.lines[0].components,[{itemId:scarceKit.id,quantity:'1'}]);

});

test('KIT-001: splitting and disassembling cent-valued kits conserves every cost layer', async t => {
  const { kitStock }=await import('./kits-fixture.mjs');
  const h=await installation();t.after(()=>h.close());
  const b=await kitStock(h,{prices:['0.01','0.01','0.01']});
  let task=await h.command('kitting.plan',{itemId:b.display.id,quantity:'2',locationId:b.bin.id,bins:Object.fromEntries(b.components.map(part=>[part.id,b.bin.id])),direction:'assemble',reason:'Cent-valued kit batch'});
  await h.command('kitting.approve',{taskId:task.id,version:task.version});await h.command('kitting.post',{taskId:task.id,version:task.version});
  const order=await h.command('order.create',{customerId:b.customer.id,warehouse:'North',lines:[{itemId:b.display.id,quantity:'1',price:'1'}]});
  const shipment=await h.command('dispatch.create',{orderId:order.id,shipmentReference:'synthetic-pier-901',lines:[{orderLineId:order.lines[0].id,quantity:'1'}]});
  const returned=await h.command('return.create',{shipmentId:shipment.id,shipmentLineId:shipment.lines[0].id,locationId:b.bin.id,quantity:'1',reason:'Checked cent-valued kit',inspection:b.components.map(part=>({itemId:part.id,condition:'sellable',reason:'Intact'}))});
  await h.command('return.approve',{returnId:returned.id,version:returned.version});await h.command('return.restock',{returnId:returned.id,version:returned.version});
  task=await h.command('kitting.plan',{itemId:b.display.id,quantity:'1',locationId:b.bin.id,bins:Object.fromEntries(b.components.map(part=>[part.id,b.bin.id])),direction:'disassemble',reason:'Recover original pennies'});
  await h.command('kitting.approve',{taskId:task.id,version:task.version});await h.command('kitting.post',{taskId:task.id,version:task.version});
  const response=await h.request('/api/pier/reports');assert.equal(response.status,200);const report=await response.json();
  assert.equal(Number(report.valuation.total),0.9);assert.equal(Number(report.valuation.reconciliation.difference),0);
  assert.equal(Number(report.margin.bySku.find(row=>row.key===b.display.id).cost),0.03);
});

async function approvedTraceOrder(h, b) {
  const {tracePolicyStock}=await import('./trace-fixture.mjs');
  const owner=(await h.state()).actor.id;
  const stock=await tracePolicyStock(h,b);
  const exported=async()=>{
    const response=await h.request('/api/pier/export');assert.equal(response.status,200);
    const {exportedAt,auditEvents,...business}=await response.json();return business;
  };
  const refuses=async(type,payload,options={})=>{
    const before=await exported();
    await h.command(type,payload,{error:'DUPLICATE',...options});
    assert.deepEqual(await exported(),before,`${type} refusal retains the entire business export and successful command results`);
  };
  const member=await h.request('/auth/dev/enter?as=member',{headers:{'x-rer-dev-key':h.devKey}});
  assert.equal(member.status,303);
  const as=member.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const memberSession=await(await h.request('/auth/session',{as})).json();
  await h.command('role.set',{operatorId:memberSession.operator.id,role:'warehouse'});
  await refuses('trace.configure',{itemId:stock.fifo.id,version:stock.fifo.version,mode:'lot',allocation:'fefo',reason:'Unauthorized policy change'},{as,error:'FORBIDDEN'});
  let current=await exported();
  const approvals=current.items.filter(item=>[stock.fifo.id,stock.fefo.id,stock.other.id].includes(item.id)).map(item=>[item.id,item.tracePolicy]);
  assert.deepEqual(stock.fifo.tracePolicy,{mode:'lot',allocation:'fifo',expiryRequired:false,approvedBy:owner,approvedAt:stock.fifo.tracePolicy.approvedAt,reason:'Owner approved first receipt and original arrival order',version:1});
  assert.deepEqual(stock.fefo.tracePolicy,{mode:'lot',allocation:'fefo',expiryRequired:false,approvedBy:owner,approvedAt:stock.fefo.tracePolicy.approvedAt,reason:'Owner approved expiry first with undated stock last',version:2});
  assert.ok(Number.isFinite(Date.parse(stock.fifo.tracePolicy.approvedAt)));
  const original=current.commands.map(command=>command.result.result).find(result=>result?.id===stock.fefo.id&&result?.tracePolicy?.version===1);
  assert.equal(original.tracePolicy.approvedBy,owner);
  assert.equal(original.tracePolicy.reason,'Initial owner receipt policy');
  assert.equal(original.tracePolicy.allocation,'fifo');
  const identity=(sku,lot)=>current.traceIdentities.find(row=>row.itemId===sku.id&&row.lot===lot);
  const early=identity(stock.fifo,'synthetic-pier-348');
  assert.equal(early.createdAt,stock.firstAt,'Re-receiving a lot retains its first receipt time');
  const sameReceipt=['synthetic-pier-348','synthetic-pier-349','synthetic-pier-347'].map(lot=>identity(stock.fifo,lot));
  assert.ok(sameReceipt.every(row=>row.createdAt===stock.firstAt));
  assert.ok(sameReceipt[0].arrivalSequence<sameReceipt[1].arrivalSequence&&sameReceipt[1].arrivalSequence<sameReceipt[2].arrivalSequence,'FIFO retains scan arrival order even when receipt movements group interleaved bins');
  const exact=current.traceIdentities.filter(row=>row.itemId===stock.other.id);
  assert.deepEqual(exact.map(row=>row.lot).sort(),['SYNTHETIC-PIER-348','synthetic-pier-348']);
  assert.notEqual(exact.find(row=>row.lot===early.lot).id,early.id,'The same supplier lot text on another SKU is a separate identity');
  const receiptProof=[
    [stock.first,[[stock.fifo.id,b.destination.id,'synthetic-pier-348',1],[stock.fifo.id,b.source.id,'synthetic-pier-349',1],[stock.fifo.id,b.destination.id,'synthetic-pier-347',1]]],
    [stock.later,[[stock.fifo.id,b.source.id,'synthetic-pier-346',1]]],
    [stock.repeated,[[stock.fifo.id,b.destination.id,'synthetic-pier-348',1]]],
    [stock.undated,[[stock.fefo.id,b.source.id,'synthetic-pier-350',1]]],
    [stock.dated,[[stock.fefo.id,b.destination.id,'synthetic-pier-351',1],[stock.fefo.id,b.source.id,'synthetic-pier-352',1],[stock.fefo.id,b.destination.id,'synthetic-pier-353',1]]],
    [stock.exact,[[stock.other.id,b.source.id,'synthetic-pier-348',1],[stock.other.id,b.source.id,'SYNTHETIC-PIER-348',1]]],
  ];
  for(const [receipt,expected] of receiptProof) {
    assert.deepEqual(current.traceEvents.filter(event=>event.documentId===receipt.id).map(event=>[event.itemId,event.locationId,current.traceIdentities.find(row=>row.id===event.identityId).lot,Number(event.quantity)/1000000]).sort(),expected.sort(),'Exact source-linked receipt identities, bins and quantities');
    const retained=current.receipts.find(row=>row.id===receipt.id);
    assert.equal(retained.poId,stock.po.id);
    for(const line of retained.lines) {
      assert.equal(stock.po.lines.find(row=>row.id===line.poLineId).itemId,line.itemId);
      const movement=current.movements.find(row=>row.id===line.movementId);
      assert.equal(movement.documentId,receipt.id);assert.equal(movement.itemId,line.itemId);
      const events=current.traceEvents.filter(row=>row.movementId===movement.id);
      assert.equal(events.reduce((n,event)=>n+BigInt(event.quantity),0n),BigInt(movement.quantity));
      for(const part of (Array.isArray(line.trace)?line.trace:[line.trace])) assert.equal(events.find(event=>event.identityId===identity({id:line.itemId},part.lot).id).quantity,parse(part.quantity??line.quantity).toString());
    }
  }
  // Every refusal is measured against a fresh, complete business export. The
  // first receipt line is valid so a later code collision also proves rollback.
  let collisionPo=await h.command('po.draft',{supplierId:b.supplier.id,promiseDate:'2026-11-04',reason:'Namespace refusal proof',lines:[{itemId:b.serial.id,quantity:'2',price:'3'}]});
  await h.command('po.approve',{poId:collisionPo.id,version:collisionPo.version});collisionPo=await h.command('po.commit',{poId:collisionPo.id,version:collisionPo.version});
  const unit=current.traceIdentities.find(row=>row.serial==='synthetic-pier-307');
  for(const serial of [b.lot.sku.toUpperCase(),b.lot.barcode,b.source.barcode.toUpperCase(),b.source.name,early.code]) await refuses('receipt.create',{poId:collisionPo.id,supplierReference:'synthetic-pier-357',lines:[
    {poLineId:collisionPo.lines[0].id,locationId:b.source.id,quantity:'1',cost:'3',trace:{serial:'synthetic-pier-358'}},
    {poLineId:collisionPo.lines[0].id,locationId:b.source.id,quantity:'1',cost:'3',trace:{serial}},
  ]});
  await refuses('receipt.create',{poId:collisionPo.id,supplierReference:'synthetic-pier-359',lines:[{poLineId:collisionPo.lines[0].id,locationId:b.source.id,quantity:'1',cost:'3',trace:{serial:unit.serial.toUpperCase()}}]},{error:'DUPLICATE_SERIAL'});
  for(const code of [unit.serial.toUpperCase(),early.code.toUpperCase()]) {
    for(const fields of [{sku:code},{barcode:code},{caseBarcode:code},{barcodes:[{code,quantity:'1'}]}]) await refuses('item.save',{sku:'synthetic-pier-360',name:'Refused namespace collision',unit:'each',packSize:'2',...fields});
    for(const fields of [{name:code},{barcode:code}]) await refuses('location.save',{name:'synthetic-pier-361',warehouse:'Trace North',kind:'bin',...fields});
  }
  await h.restart();current=await exported();
  assert.deepEqual(current.items.filter(item=>approvals.some(([id])=>item.id===id)).map(item=>[item.id,item.tracePolicy]),approvals,'Owner, reason and policy versions survive restart and export');
  assert.deepEqual(current.traceIdentities.filter(row=>[early.id,...exact.map(row=>row.id)].includes(row.id)).map(row=>[row.id,row.itemId,row.lot]).sort(),[early,...exact].map(row=>[row.id,row.itemId,row.lot]).sort(),'Exact case and per-SKU supplier references survive restart');
  const allocate=async(item,expected,dispatches,prefix)=>{
    const reservations=business=>business.reservations.filter(row=>row.orderId===order.id).flatMap(reservation=>business.traceReservations.find(row=>row.reservationId===reservation.id).parts.map(part=>[business.traceIdentities.find(row=>row.id===part.identityId).lot,Number(part.quantity)/1000000]));
    let order=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:item.id,quantity:String(prefix.reduce((n,[,quantity])=>n+quantity,0)),price:'5'}]});
    assert.deepEqual(reservations(await exported()).sort(),[...prefix].sort(),'Partial demand takes the exact first identities before later arrivals');
    await h.command('order.cancel',{orderId:order.id,reason:'Release prefix probe for the split-dispatch journey'});
    order=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:item.id,quantity:String(expected.reduce((n,[,quantity])=>n+quantity,0)),price:'5'}]});
    current=await exported();
    assert.deepEqual(reservations(current).sort(),[...expected].sort(),`${item.tracePolicy.allocation} exact identity reservation order from exported receipts`);
    for(const [index,parts] of dispatches.entries()) {
      const shipment=await h.command('dispatch.create',{orderId:order.id,shipmentReference:`synthetic-pier-${item.sku.endsWith('340')?370:380}-${index}`,lines:[{orderLineId:order.lines[0].id,quantity:String(parts.reduce((n,[,quantity])=>n+quantity,0))}]});
      current=await exported();
      const issued=shipment.lines.flatMap(line=>line.reservations.flatMap(link=>current.traceEvents.filter(event=>event.movementId===link.movementId).map(event=>{
        assert.equal(event.documentId,shipment.id);assert.equal(event.itemId,item.id);assert.equal(event.locationId,link.locationId);
        assert.ok(current.traceEvents.some(source=>source.identityId===event.identityId&&[stock.first.id,stock.later.id,stock.repeated.id,stock.undated.id,stock.dated.id].includes(source.documentId)&&BigInt(source.quantity)>0n));
        return [current.traceIdentities.find(row=>row.id===event.identityId).lot,-Number(event.quantity)/1000000];
      })));
      assert.deepEqual(issued,parts,'Split dispatch consumes the independently expected identity order');
    }
    assert.equal(current.reservations.filter(row=>row.orderId===order.id).length,0);
  };
  await allocate(stock.fifo,[['synthetic-pier-348',2],['synthetic-pier-349',1],['synthetic-pier-347',1],['synthetic-pier-346',1]],[[['synthetic-pier-348',1]],[['synthetic-pier-348',1],['synthetic-pier-349',1]],[['synthetic-pier-347',1],['synthetic-pier-346',1]]],[['synthetic-pier-348',2],['synthetic-pier-349',1]]);
  await allocate(stock.fefo,[['synthetic-pier-352',1],['synthetic-pier-353',1],['synthetic-pier-351',1],['synthetic-pier-350',1]],[[['synthetic-pier-352',1],['synthetic-pier-353',1]],[['synthetic-pier-351',1],['synthetic-pier-350',1]]],[['synthetic-pier-352',1]]);
}

test('SCAN-002: a mixed SSCC pallet posts exact lot quantities once and refuses any expired or blocked lot atomically', async t => {
  const h = await installation({ now: '2026-12-01T12:00:00.000Z' });
  t.after(() => h.close());
  const supplier = await h.command('party.save', { name: 'Pallet supplier', kind: 'supplier' });
  const bin = await h.command('location.save', { name: 'Pallet dock', warehouse: 'Advance', kind: 'bin' });
  const foreignBin = await h.command('location.save', { name: 'Foreign dock', warehouse: 'Other', kind: 'bin' });
  const entry = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entry.status, 303);
  const as = entry.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const { operator } = await (await h.request('/auth/session', { as })).json();
  const receiver = permissions => h.command('role.set', { operatorId: operator.id, role: 'warehouse', permissions });
  const tracked = await h.command('item.save', { sku: 'PALLET-LOT', name: 'Lot-tracked item', unit: 'each', packSize: '1' });
  const loose = await h.command('item.save', { sku: 'PALLET-EACH', name: 'Untracked item', unit: 'each', packSize: '1' });
  const other = await h.command('item.save', { sku: 'PALLET-OTHER', name: 'Second lot-tracked item', unit: 'each', packSize: '1' });
  for (const item of [tracked, other]) {
    await h.command('trace.configure', { itemId: item.id, version: item.version, mode: 'lot', allocation: 'fifo', expiryRequired: true, reason: 'Keep supplier lot and expiry' });
  }
  let po = await h.command('po.draft', { supplierId: supplier.id, destinationWarehouse: bin.warehouse, promiseDate: '2026-12-01', reason: 'Receive supplier pallets', lines: [tracked, loose, other].map(item => ({ itemId: item.id, quantity: '10', price: '1' })) });
  await h.command('po.approve', { poId: po.id, version: po.version });
  po = await h.command('po.commit', { poId: po.id, version: po.version });
  const expiry = '2027-06-30';
  const trackedLine = (lot, quantity, date = expiry) => ({ sku: tracked.sku, lot, quantity, expiry: date });
  await h.command('receipt.create', { poId: po.id, supplierReference: 'Earlier delivery', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity: '1', cost: '1', trace: { lot: 'PALLET-HOLD', expiry } }] });
  const held = (await h.state()).traceIdentities.find(identity => identity.lot === 'PALLET-HOLD');

  let receiving = await h.command('receiving.start', { poId: po.id, locationId: bin.id });
  const untrackedLine = { sku: loose.sku, quantity: '3' };
  const firstSscc = '006141411234567890', expiredSscc = '006141411234567906', blockedSscc = '006141411234567913';
  const untrackedSscc = '006141411234567920';
  const firstNotice = inboundNotice(po.reference, [
    trackedLine('PALLET-A', '1.250001'), untrackedLine, { sku: other.sku, lot: 'PALLET-C', quantity: '1', expiry },
    trackedLine('PALLET-B', '2.499999', '2027-04-30'),
  ], firstSscc);
  const register = async x12 => {
    receiving = await h.command('receiving.notice', { receivingId: receiving.id, version: receiving.version, senderId: 'SUPPLIER', receiverId: 'PIER', x12 });
  };
  await register(firstNotice);
  const firstReviewVersion = receiving.version;
  await register(inboundNotice(po.reference, [untrackedLine, trackedLine('PALLET-NEW', '0.25'), trackedLine('PALLET-EXPIRED', '1', '2026-11-30')], expiredSscc));
  await register(inboundNotice(po.reference, [untrackedLine, trackedLine('PALLET-NEW', '0.25'), trackedLine(held.lot, '1')], blockedSscc));
  await register(inboundNotice(po.reference, [trackedLine('PALLET-NEW', '0.25'), { ...untrackedLine, lot: 'UNTRACKED-EXPIRED', expiry: '2026-11-30' }], untrackedSscc));
  await h.command('receiving.notice', {
    receivingId: receiving.id, version: receiving.version, senderId: 'SUPPLIER', receiverId: 'PIER',
    x12: firstNotice.replace('~DTM*036*20270630~', '~DTM*036*20270630*1230~'),
  }, { error: 'ASN' });
  // A lot can be put on hold after the notice was registered.
  await h.command('trace.quarantine', { identityId: held.id, reason: 'Supplier placed this lot on hold' });
  const scan = sscc => ({ receivingId: receiving.id, code: `]C100${sscc}`, confirmSscc: true, version: receiving.version });
  await receiver({ warehouses: [foreignBin.warehouse], locationIds: [foreignBin.id] });
  const warehouseState = async () => (await h.request('/api/pier/state', { as })).json();
  assert.ok(!(await warehouseState()).receivings.some(row => row.id === receiving.id));
  await h.command('receiving.scan', scan(firstSscc), { as, error: 'SCOPE' });
  await receiver({ warehouses: [bin.warehouse], locationIds: [bin.id] });
  const projected = (await warehouseState()).receivings.find(row => row.id === receiving.id).notices[0];
  assert.deepEqual(Object.keys(projected).sort(), ['cartons', 'consumedLines']);
  const reviewed = projected.cartons[0];
  assert.deepEqual(reviewed.lines.map(line => [line.itemId, line.quantity, line.trace?.lot, line.trace?.expiry]), [
    [tracked.id, '1.250001', 'PALLET-A', expiry],
    [loose.id, '3', undefined, undefined],
    [other.id, '1', 'PALLET-C', expiry],
    [tracked.id, '2.499999', 'PALLET-B', '2027-04-30'],
  ]);

  const before = await h.state();
  await h.command('receiving.scan', { ...scan(firstSscc), confirmSscc: false }, { as, error: 'SSCC_CONFIRM' });
  await h.command('receiving.scan', { ...scan(firstSscc), version: firstReviewVersion }, { as, error: 'STALE' });
  await h.command('receiving.scan', { ...scan(firstSscc), version: undefined }, { as, error: 'STALE' });
  await h.command('receiving.scan', { receivingId: receiving.id, code: foreignBin.name }, { as, error: 'SCOPE' });
  assert.equal((await h.state()).version, before.version);
  const commandId = crypto.randomUUID();
  const receipt = await h.command('receiving.scan', scan(firstSscc), { as, commandId });
  assert.equal(receipt.sscc, firstSscc);
  assert.deepEqual(receipt.lines.map(line => [line.itemId, line.quantity, line.locationId]), [[tracked.id, '3.75', bin.id], [loose.id, '3', bin.id], [other.id, '1', bin.id]]);
  assert.deepEqual(await h.command('receiving.scan', scan(firstSscc), { as, commandId }), receipt);
  assert.ok(!Object.hasOwn(receipt, 'advanceNotice'));
  assert.ok(receipt.lines.every(line => !Object.hasOwn(line, 'cost')));
  const posted = await h.state();
  const retained = posted.receivings.find(row => row.id === receiving.id);
  receiving = retained;
  await h.command('receiving.scan', scan(firstSscc), { error: 'SSCC_RECEIVED' });
  assert.equal(posted.receipts.length, before.receipts.length + 1);
  assert.deepEqual(posted.purchaseOrders.find(row => row.id === po.id).lines.map(line => line.received), ['4.75', '3', '1']);
  const identities = new Map(posted.traceIdentities.map(identity => [identity.id, identity]));
  assert.deepEqual(posted.traceEvents.filter(event => event.documentId === receipt.id).map(event => {
    const identity = identities.get(event.identityId);
    return [identity.lot, identity.expiry, event.quantity, event.locationId];
  }).sort((a, b) => a[0].localeCompare(b[0])), [
    ['PALLET-A', expiry, '1250001', bin.id],
    ['PALLET-B', '2027-04-30', '2499999', bin.id],
    ['PALLET-C', expiry, '1000000', bin.id],
  ]);
  assert.deepEqual(posted.traceIdentities.filter(identity => identity.id !== held.id)
    .sort((a, b) => a.arrivalSequence - b.arrivalSequence).map(identity => identity.lot), ['PALLET-A', 'PALLET-C', 'PALLET-B']);
  assert.equal(retained.notices[0].x12, firstNotice);
  assert.deepEqual(retained.notices.map(notice => notice.consumedLines), [['4', '5', '6', '7'], [], [], []]);

  for (const [sscc, error] of [[expiredSscc, 'TRACE_EXPIRED'], [blockedSscc, 'TRACE_BLOCKED'], [untrackedSscc, 'ASN_TRACE']]) {
    await h.command('receiving.scan', scan(sscc), { as, error });
    const after = await h.state();
    for (const key of ['version', 'receivings', 'purchaseOrders', 'receipts', 'movements', 'traceIdentities', 'traceEvents']) {
      assert.deepEqual(after[key], posted[key], `${error} preserves ${key} for the whole pallet`);
    }
  }
});

test('TRACE-001: dated lots and serials survive receiving, transfer, exact picks, split dispatch, quarantine and return tracing', async t=>{
  const {traceStock,gs1Lot}=await import('./trace-fixture.mjs');
  let outbound=0;
  const h=await installation({now:'2026-11-04T10:00:00.000Z',outboundService:()=>{outbound++;throw new Error('Traceability must make no outbound requests');}});t.after(()=>h.close());const b=await traceStock(h);
  let receiving=await h.command('receiving.start',{poId:b.po.id,locationId:b.source.id});
  receiving=await h.command('receiving.scan',{receivingId:receiving.id,code:gs1Lot('synthetic-pier-305','281231'),count:3});
  receiving=await h.command('receiving.scan',{receivingId:receiving.id,code:b.lot.barcode,count:3,trace:{lot:'synthetic-pier-306',expiry:'2027-06-30'}});
  receiving=await h.command('receiving.scan',{receivingId:receiving.id,code:b.serial.barcode,trace:{serial:'synthetic-pier-307'}});
  receiving=await h.command('receiving.scan',{receivingId:receiving.id,code:'(01)12345678901248(11)260101(21)synthetic-pier-308'});
  await h.command('receiving.scan',{receivingId:receiving.id,code:b.serial.barcode,trace:{serial:'synthetic-pier-307'}},{error:'DUPLICATE_SERIAL'});
  await h.command('receiving.scan',{receivingId:receiving.id,code:gs1Lot('synthetic-pier-309','200101')},{error:'TRACE_EXPIRED'});
  const receipt=await h.command('receiving.post',{receivingId:receiving.id,version:receiving.version,supplierReference:'synthetic-pier-310'});
  let duplicatePo=await h.command('po.draft',{supplierId:b.supplier.id,promiseDate:'2026-11-01',reason:'Duplicate identity refusal',lines:[{itemId:b.serial.id,quantity:'1',price:'3'}]});
  await h.command('po.approve',{poId:duplicatePo.id,version:duplicatePo.version});duplicatePo=await h.command('po.commit',{poId:duplicatePo.id,version:duplicatePo.version});
  const duplicateBefore=(await h.state()).version;
  await h.command('receipt.create',{poId:duplicatePo.id,supplierReference:'synthetic-pier-323',lines:[{poLineId:duplicatePo.lines[0].id,locationId:b.source.id,quantity:'1',cost:'3',trace:{serial:'synthetic-pier-307'}}]},{error:'DUPLICATE_SERIAL'});
  assert.equal((await h.state()).version,duplicateBefore,'A duplicate serial cannot leave a second receipt or successful command result');
  let s=await h.state();const near=s.traceIdentities.find(i=>i.lot==='synthetic-pier-306'),far=s.traceIdentities.find(i=>i.lot==='synthetic-pier-305'),unit=s.traceIdentities.find(i=>i.serial==='synthetic-pier-307');
  assert.equal(far.expiry,'2028-12-31');assert.equal(near.expiry,'2027-06-30');
  const transfer=await h.command('transfer.send',{itemId:b.lot.id,fromLocationId:b.source.id,toLocationId:b.destination.id,transitLocationId:b.transit.id,quantity:'2',reason:'Identity-preserving bin move',trace:[{identityId:near.id,quantity:'2'}]});
  await h.command('transfer.receive',{transferId:transfer.id});
  s=await h.state();assert.equal(s.tracePositions.find(p=>p.identityId===near.id&&p.locationId===b.destination.id&&p.status==='sellable').quantity,'2');
  const serialTransfer=await h.command('transfer.send',{itemId:b.serial.id,fromLocationId:b.source.id,toLocationId:b.destination.id,transitLocationId:b.transit.id,quantity:'1',reason:'Move exact serialized unit',trace:{identityId:unit.id}});
  await h.command('transfer.receive',{transferId:serialTransfer.id});
  const order=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:b.lot.id,quantity:'2',price:'5'},{itemId:b.serial.id,quantity:'1',price:'7'}]});
  s=await h.state();
  const lotReservations=s.reservations.filter(r=>r.orderLineId===order.lines[0].id);
  assert.ok(lotReservations.flatMap(r=>s.traceReservations.find(a=>a.reservationId===r.id).parts).every(part=>part.identityId===near.id),'FEFO allocates the later-received, earlier-expiring lot');
  const carrier=await h.command('carrier.save',{name:'Trace pickup',warehouse:'Trace North',dock:'Trace dock',cutoff:'23:59',timeZone:'America/Chicago'});
  let wave=await h.command('wave.release',{carrierId:carrier.id,orderIds:[order.id]});
  const lotPick=wave.lines.find(line=>line.itemId===b.lot.id);
  await h.command('pick.scan',{waveId:wave.id,lineId:lotPick.id,binCode:lotPick.locationId===b.source.id?b.source.barcode:b.destination.barcode,itemCode:gs1Lot(far.lot,'281231')},{error:'TRACE_STOCK'});
  for(const line of wave.lines){const location=line.locationId===b.source.id?b.source:b.destination;const code=line.itemId===b.lot.id?gs1Lot(near.lot,'270630'):unit.code;wave=await h.command('pick.scan',{waveId:wave.id,lineId:line.id,binCode:location.barcode,itemCode:code,quantity:line.quantity});}
  await h.command('pack.scan',{waveId:wave.id,orderId:order.id,code:gs1Lot(far.lot,'281231')},{error:'TRACE_STOCK'});
  // The direct public dispatch door also preserves each selected identity on split shipments.
  const first=await h.command('dispatch.create',{orderId:order.id,shipmentReference:'synthetic-pier-311',lines:[{orderLineId:order.lines[0].id,quantity:'1'}],trace:[{identityId:near.id,quantity:'1'}]});
  const second=await h.command('dispatch.create',{orderId:order.id,shipmentReference:'synthetic-pier-312',lines:[{orderLineId:order.lines[0].id,quantity:'1'},{orderLineId:order.lines[1].id,quantity:'1'}],trace:[{identityId:near.id,quantity:'1'},{identityId:unit.id,quantity:'1'}]});
  const returned=await h.command('return.create',{shipmentId:second.id,shipmentLineId:second.lines.find(line=>line.itemId===b.serial.id).id,locationId:b.source.id,quantity:'1',reason:'Inspect returned serial',trace:{identityId:unit.id}});
  assert.equal(returned.costTotal,'3.000000000000');
  await h.command('return.approve',{returnId:returned.id,version:returned.version});await h.command('return.restock',{returnId:returned.id,version:returned.version});
  const heldOrder=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:b.lot.id,quantity:'2',price:'5'}]});
  await h.command('trace.quarantine',{identityId:far.id,reason:'Supplier lot hold'});
  const heldAfter=(await h.state()).orders.find(order=>order.id===heldOrder.id);
  assert.deepEqual([heldAfter.lines[0].reserved,heldAfter.lines[0].backorder],['0','2']);
  s=await h.state();assert.equal(s.tracePositions.find(p=>p.identityId===far.id&&p.status==='quarantine').quantity,'3');
  const unavailable=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:b.lot.id,quantity:'100',price:'5'}]});
  assert.equal(unavailable.lines[0].reserved,'1','Quarantined lot never satisfies an order');
  const trace=await (await h.request(`/api/pier/trace?identityId=${near.id}`)).json();
  assert.deepEqual(trace.receipts.map(r=>r.id),[receipt.id]);assert.deepEqual(trace.customers.map(p=>p.id),[b.customer.id]);assert.deepEqual(trace.shipments.map(sh=>sh.id).sort(),[first.id,second.id].sort());assert.deepEqual(trace.suppliers.map(p=>p.id),[b.supplier.id]);
  const serialTrace=await (await h.request(`/api/pier/trace?identityId=${unit.id}`)).json();assert.deepEqual(serialTrace.returns.map(r=>r.id),[returned.id]);
  await approvedTraceOrder(h,b);
  await h.command('location.policy',{locationId:b.destination.id,version:(await h.state()).locations.find(l=>l.id===b.destination.id).version,capacityCm3:'20',lengthCm:'10',widthCm:'10',heightCm:'10',aisleMetres:'1',bayMetres:'1',pickSequence:'1',allowedItemIds:[b.serial.id]});
  let plan=await h.command('slotting.plan',{warehouse:'Trace North',sourceLocationId:b.source.id});
  assert.equal(plan.tasks.length,2);assert.ok(plan.tasks.every(task=>task.trace?.length===1&&task.quantity==='1'));
  plan=await h.command('slotting.approve',{planId:plan.id,version:plan.version});
  await h.command('slotting.scan',{planId:plan.id,version:plan.version,taskIndex:0,fromCode:b.source.barcode,toCode:b.destination.barcode,itemCode:b.serial.barcode,quantity:'1',device:'Synthetic warehouse scanner'},{error:'TRACE_SCAN'});
  for(let index=0;index<plan.tasks.length;index++){const identity=(await h.state()).traceIdentities.find(i=>i.id===plan.tasks[index].trace[0].identityId);plan=await h.command('slotting.scan',{planId:plan.id,version:plan.version,taskIndex:index,fromCode:b.source.barcode,toCode:b.destination.barcode,itemCode:identity.code,quantity:'1',device:'Synthetic warehouse scanner'});}
  assert.equal(plan.status,'completed');
  const exportResponse=await h.request('/api/pier/export');assert.equal(exportResponse.status,200);const exported=await exportResponse.json();assert.ok(exported.traceEvents.every(event=>exported.movements.some(m=>m.id===event.movementId)));
  const reportResponse=await h.request('/api/pier/reports');assert.equal(reportResponse.status,200);const report=await reportResponse.json();assert.equal(Number(report.valuation.reconciliation.difference),0);
  assert.equal(outbound,0,'All trace policy and identity operations stay within the authenticated installation');
});

test('TRACE-001: an already-reserved lot becomes unavailable for pick and dispatch after its expiry day', async t=>{
  const {traceStock}=await import('./trace-fixture.mjs');const h=await installation({now:'2026-11-05T00:00:00.000Z'});t.after(()=>h.close());const b=await traceStock(h);
  const expiry='2026-11-04',at={headers:{'x-pier-test-now':'2026-11-04T23:59:59.999Z'}};
  const receipt=await h.command('receipt.create',{poId:b.po.id,supplierReference:'synthetic-pier-320',lines:[{poLineId:b.po.lines[0].id,locationId:b.source.id,quantity:'1',cost:'2',trace:{lot:'synthetic-pier-321',expiry}}]},at);
  const order=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:b.lot.id,quantity:'1',price:'5'}]},at);
  const carrier=await h.command('carrier.save',{name:'Expiry pickup',warehouse:'Trace North',dock:'Trace dock',cutoff:'23:59',timeZone:'America/Chicago'},at);
  const wave=await h.command('wave.release',{carrierId:carrier.id,orderIds:[order.id]},at);
  const identity=(await h.state()).traceIdentities.find(i=>i.lot==='synthetic-pier-321');
  const before=await h.state();
  await h.command('pick.scan',{waveId:wave.id,lineId:wave.lines[0].id,binCode:b.source.barcode,itemCode:b.lot.barcode,trace:{identityId:identity.id}},{error:'TRACE_BLOCKED'});
  await h.command('dispatch.create',{orderId:order.id,shipmentReference:'synthetic-pier-322',lines:[{orderLineId:order.lines[0].id,quantity:'1'}]},{error:'TRACE_BLOCKED'});
  const after=await h.state();assert.equal(after.version,before.version);assert.equal(after.shipments.length,0);assert.equal(after.tracePositions.find(p=>p.identityId===identity.id).expired,true);assert.equal(after.positions.find(p=>p.itemId===b.lot.id).available,'0');
  await h.command('order.cancel',{orderId:order.id,reason:'Review expired stock'});const unreserved=await h.state();assert.equal(unreserved.warehouseStocks.find(p=>p.itemId===b.lot.id).available,'0');assert.equal(unreserved.stockPositions.find(p=>p.itemId===b.lot.id).expiredOrBlocked,'1');
  const report=await(await h.request(`/api/pier/trace?identityId=${identity.id}`)).json();assert.deepEqual(report.receipts.map(r=>r.id),[receipt.id]);
});

test('TRACE-001: assembled and virtual kit returns retain component lineage and a component lot hold blocks its kits', async t=>{
  const {traceStock}=await import('./trace-fixture.mjs');const h=await installation();t.after(()=>h.close());const b=await traceStock(h);
  await h.command('receipt.create',{poId:b.po.id,supplierReference:'synthetic-pier-330',lines:[{poLineId:b.po.lines[0].id,locationId:b.source.id,quantity:'4',cost:'2',trace:{lot:'synthetic-pier-331',expiry:'2027-06-30'}}]});
  const kit=await h.command('item.save',{sku:'synthetic-pier-332',name:'Traced assortment',unit:'kit',barcode:'synthetic-pier-333',packSize:'1'});
  await h.command('trace.configure',{itemId:kit.id,version:kit.version,mode:'lot',allocation:'fefo',expiryRequired:true,reason:'Track assembled and returned kit lots'});
  const definition=await h.command('kit.define',{itemId:kit.id,components:[{itemId:b.lot.id,quantity:'1',unit:'each'}],shortagePolicy:'backorder',reason:'Stocked component kit'});
  let task=await h.command('kitting.plan',{itemId:kit.id,quantity:'2',locationId:b.source.id,bins:{[b.lot.id]:b.source.id},direction:'assemble',reason:'Prepare traceable kit batch',trace:{lot:'synthetic-pier-334',expiry:'2027-06-30',quantity:'2'}});
  await h.command('kitting.approve',{taskId:task.id,version:task.version});await h.command('kitting.post',{taskId:task.id,version:task.version});
  let current=await h.state();const component=current.traceIdentities.find(i=>i.lot==='synthetic-pier-331'),assembled=current.traceIdentities.find(i=>i.lot==='synthetic-pier-334');assert.deepEqual(assembled.parentIdentityIds,[component.id]);
  const order=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:kit.id,quantity:'2',price:'5'}]});
  const shipped=await h.command('dispatch.create',{orderId:order.id,shipmentReference:'synthetic-pier-335',lines:[{orderLineId:order.lines[0].id,quantity:'2'}]});
  const inspection=[{itemId:b.lot.id,condition:'sellable',reason:'Component intact'}];
  const returned=await h.command('return.create',{shipmentId:shipped.id,shipmentLineId:shipped.lines[0].id,locationId:b.source.id,quantity:'1',reason:'Inspect assembled kit',inspection,trace:{identityId:assembled.id}});
  await h.command('return.approve',{returnId:returned.id,version:returned.version});await h.command('return.restock',{returnId:returned.id,version:returned.version});
  task=await h.command('kitting.plan',{itemId:kit.id,definitionId:definition.id,quantity:'1',locationId:b.source.id,bins:{[b.lot.id]:b.source.id},direction:'disassemble',reason:'Recover original component identity'});
  await h.command('kitting.approve',{taskId:task.id,version:task.version});await h.command('kitting.post',{taskId:task.id,version:task.version});
  const virtual=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:kit.id,quantity:'1',price:'5'}]});
  const virtualShipment=await h.command('dispatch.create',{orderId:virtual.id,shipmentReference:'synthetic-pier-336',lines:[{orderLineId:virtual.lines[0].id,quantity:'1'}]});
  const virtualReturn=await h.command('return.create',{shipmentId:virtualShipment.id,shipmentLineId:virtualShipment.lines[0].id,locationId:b.source.id,quantity:'1',reason:'Inspect virtual kit components',inspection,trace:{lot:'synthetic-pier-337',expiry:'2027-06-30'}});
  assert.equal(virtualReturn.traceNewKit,true);await h.command('return.approve',{returnId:virtualReturn.id,version:virtualReturn.version});await h.command('return.restock',{returnId:virtualReturn.id,version:virtualReturn.version});
  const held=await h.command('order.create',{customerId:b.customer.id,warehouse:'Trace North',lines:[{itemId:kit.id,quantity:'1',price:'5'}]});
  await h.command('trace.quarantine',{identityId:component.id,reason:'Hold supplier lot and its assembled descendants'});
  current=await h.state();assert.equal(current.traceIdentities.find(i=>i.lot==='synthetic-pier-337').blocked,true);assert.equal(current.kitAvailability.find(k=>k.itemId===kit.id&&k.warehouse==='Trace North').available,'0');assert.equal(current.orders.find(o=>o.id===held.id).lines[0].reserved,'0');
  const traceResponse=await h.request(`/api/pier/trace?identityId=${component.id}`);assert.equal(traceResponse.status,200);const traced=await traceResponse.json();assert.deepEqual(traced.shipments.map(sh=>sh.id).sort(),[shipped.id,virtualShipment.id].sort());
  const reportResponse=await h.request('/api/pier/reports');assert.equal(reportResponse.status,200);const report=await reportResponse.json();assert.equal(Number(report.valuation.reconciliation.difference),0);
});
