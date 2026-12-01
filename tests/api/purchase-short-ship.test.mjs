import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { installation } from './harness.mjs';
import { shortShipScenario } from './purchase-short-ship-fixture.mjs';

test('supplier 856 review compares customer promises and commits exactly one dated follow-on', async t => {
  const h = await installation({ now: '2026-10-21T12:00:00Z' });
  t.after(() => h.close());
  const { po, upload, item, bin, customer, covered, risk } = await shortShipScenario(h, '2026-10-21');
  const entered = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const cookie = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const buyer = (await (await h.request('/auth/session', { as: cookie })).json()).operator.id;
  await h.command('role.set', { operatorId: buyer, role: 'agent' });
  await h.command('po.shortShip.prepare', upload, { as: cookie, error: 'FORBIDDEN' });
  await h.command('role.set', { operatorId: buyer, role: 'buyer', visibility: { costs: false } });
  await h.command('po.shortShip.prepare', upload, { as: cookie, error: 'VISIBILITY' });
  await h.command('role.set', { operatorId: buyer, role: 'buyer' });
  let floor = await h.command('receiving.start', { poId: po.id, locationId: bin.id });
  floor = await h.command('receiving.notice', { ...upload, receivingId: floor.id, version: floor.version });
  const before = await h.invariant();

  await h.command('po.shortShip.prepare', { ...upload, x12: upload.x12.replace(po.reference, 'OTHER-PO') }, { as: cookie, error: 'ASN_PO' });
  await h.command('po.shortShip.prepare', { ...upload, receiverId: 'OTHER' }, { as: cookie, error: 'ASN_IDS' });
  await h.command('po.shortShip.prepare', { ...upload, x12: 'not X12' }, { as: cookie, error: 'ASN' });
  await h.command('po.shortShip.prepare', { ...upload, promiseDate: '2026-11-31' }, { as: cookie, error: 'DATE' });
  await h.command('po.shortShip.prepare', { ...upload, x12: upload.x12.replace('SN1**480', 'SN1**481') }, { as: cookie, error: 'ASN_CONFLICT' });
  assert.deepEqual((await h.state()).purchaseOrders, before.purchaseOrders);

  const prepared = await h.command('po.shortShip.prepare', upload, { as: cookie });
  const review = prepared.shortShipReview;
  assert.equal(review.originalX12, undefined, 'only the owner can read retained originals');
  assert.equal(review.sha256, createHash('sha256').update(upload.x12).digest('hex'));
  assert.deepEqual(review.lines.map(line => [line.expected, line.noticed, line.short]), [['500', '480', '20']]);
  assert.deepEqual(review.promises.map(line => [line.orderId, line.reserved, line.previouslyAtRisk, line.atRisk, line.status]),
    [[covered.id, '40', '0', '0', 'stock'], [risk.id, '0', '0', '20', 'risk']]);
  const approve = { poId: po.id, version: prepared.version, reviewId: review.id, confirm: true };
  await h.command('po.shortShip.approve', { ...approve, confirm: false }, { as: cookie, error: 'APPROVAL' });
  const staged = await h.state();
  assert.equal(staged.purchaseOrders.find(order => order.id === po.id).shortShipReview.originalX12, upload.x12);
  const buyerState = await (await h.request('/api/pier/state', { as: cookie })).json();
  assert.equal(buyerState.purchaseOrders.find(order => order.id === po.id).shortShipReview.originalX12, undefined);
  assert.equal((await h.request('/api/pier/export', { as: cookie })).status, 403);
  assert.equal(staged.purchaseOrders.find(order => order.id === po.id).lines[0].quantity, '500');

  const changed = await h.command('po.reply', { poId: po.id, version: prepared.version, source: 'Supplier reply', body: 'Acknowledge our message.' });
  await h.command('po.shortShip.approve', { ...approve, version: changed.version }, { as: cookie, error: 'STALE' });
  const reviewedAgain = await h.command('po.shortShip.prepare', { ...upload, version: changed.version }, { as: cookie });
  await h.command('order.create', { customerId: customer.id, promiseDate: '2026-10-30', warehouse: bin.warehouse,
    lines: [{ itemId: item.id, quantity: '1' }] });
  await h.command('po.shortShip.approve', { ...approve, version: reviewedAgain.version, reviewId: reviewedAgain.shortShipReview.id }, { as: cookie, error: 'STALE' });
  assert.equal((await h.state()).purchaseOrders.length, before.purchaseOrders.length);
  const refreshed = await h.command('po.shortShip.prepare', { ...upload, version: reviewedAgain.version }, { as: cookie });
  const payload = { ...approve, version: refreshed.version, reviewId: refreshed.shortShipReview.id };
  const options = { as: cookie, commandId: crypto.randomUUID() };
  const [first, concurrent] = await Promise.all([
    h.command('po.shortShip.approve', payload, options),
    h.command('po.shortShip.approve', payload, { as: cookie }),
  ]);
  assert.deepEqual(first.shortShipReview.approval, concurrent.shortShipReview.approval);
  const followOnId = first.shortShipReview.approval.poId;
  const after = await h.invariant();
  const originals = after.purchaseOrders.filter(order => order.id === po.id);
  const followOns = after.purchaseOrders.filter(order => order.shortShipSource?.poId === po.id);
  assert.equal(originals[0].lines[0].quantity, '480');
  assert.equal(originals[0].supplierChanges[0].previous.lines[0].quantity, '500');
  assert.equal(followOns.length, 1);
  assert.deepEqual([followOns[0].id, followOns[0].status, followOns[0].promiseDate, followOns[0].lines[0].quantity, followOns[0].lines[0].price],
    [followOnId, 'committed', upload.promiseDate, '20', '4.2']);
  assert.equal(followOns[0].shortShipSource.reviewId, refreshed.shortShipReview.id);
  assert.equal(followOns[0].approval.actorId, buyer);
  assert.deepEqual(after.orders.find(order => order.id === risk.id).backorderPlan.lines[0].sources.map(source => [source.poId, source.quantity, source.date, source.basis]),
    [[po.id, '480', po.promiseDate, 'reviewed PO delivery date'], [followOnId, '20', upload.promiseDate, 'follow-on PO delivery date']]);
  for (const key of ['movements', 'reservations', 'receipts', 'correspondence']) assert.deepEqual(after[key], before[key]);

  await h.restart();
  assert.deepEqual(await h.command('po.shortShip.approve', payload, options), first);
  await h.command('po.shortShip.approve', { ...payload, version: first.version }, { as: cookie, error: 'ASN_REVIEW' });
  assert.equal((await h.command('po.shortShip.prepare', upload, { as: cookie })).shortShipReview.approval.poId, followOnId);
  await h.command('role.set', { operatorId: buyer, role: 'agent' });
  await h.command('po.shortShip.approve', payload, { ...options, error: 'FORBIDDEN' });

  const receipt = await h.command('receiving.scan', { receivingId: floor.id, code: '(00)006141411234567890', confirmSscc: true });
  assert.equal(receipt.lines[0].quantity, '480');
  const received = await h.invariant();
  assert.equal(received.purchaseOrders.find(order => order.id === po.id).lines[0].received, '480');
  assert.equal(received.purchaseOrders.filter(order => order.shortShipSource?.poId === po.id).length, 1);
});

test('short-shipment reviews isolate installations and require warehouse-bound supply', async t => {
  const h = await installation({ now: '2026-10-21T12:00:00Z' });
  t.after(() => h.close());
  const other = await installation({ now: '2026-10-21T12:00:00Z' });
  t.after(() => other.close());
  const { po, upload, item, bin, supplier, customer, risk } = await shortShipScenario(h, '2026-10-21');
  const unassigned = await h.command('po.draft', { supplierId: supplier.id, promiseDate: po.promiseDate,
    reason: 'Awaiting warehouse assignment', lines: [{ itemId: item.id, quantity: '20', price: '4.20' }] });
  await h.command('po.approve', { poId: unassigned.id, version: unassigned.version });
  const committed = await h.command('po.commit', { poId: unassigned.id, version: unassigned.version });
  await h.command('po.shortShip.prepare', { ...upload, poId: committed.id, version: committed.version }, { error: 'WAREHOUSE' });
  const otherBin = await h.command('location.save', { name: 'Other bay', warehouse: 'Dayton', kind: 'bin' });
  const foreignOrder = await h.command('order.create', { customerId: customer.id, promiseDate: risk.promiseDate,
    warehouse: otherBin.warehouse, lines: [{ itemId: item.id, quantity: '20' }] });
  await other.command('po.shortShip.prepare', upload, { error: 'NOT_FOUND' });

  let floor = await h.command('receiving.start', { poId: po.id, locationId: bin.id });
  floor = await h.command('receiving.notice', { ...upload, receivingId: floor.id, version: floor.version });
  await h.command('receiving.scan', { receivingId: floor.id, code: '(00)006141411234567890', confirmSscc: true });
  const current = (await h.state()).purchaseOrders.find(order => order.id === po.id);
  const { shortShipReview: review } = await h.command('po.shortShip.prepare', { ...upload, version: current.version });
  assert.deepEqual(review.lines.map(line => [line.expected, line.noticed, line.alreadyReceived, line.shipping, line.short]), [['20', '480', '480', '0', '20']]);
  assert.equal(review.promises.find(line => line.orderId === risk.id).atRisk, '500');
  assert.ok(!review.promises.some(line => line.orderId === foreignOrder.id));
  assert.deepEqual((await other.state()).purchaseOrders, []);

  const privacy = await (await h.request('/api/pier/privacy?kind=supplier&subjectId=' + supplier.id)).json();
  assert.equal(privacy.allowed, false);
  assert.equal(privacy.counts.originals, 2);
  assert.deepEqual(new Set(privacy.blockers.map(blocker => blocker.id)), new Set([po.id, floor.id]));
  await h.command('privacy.eraseSubject', { kind: 'supplier', subjectId: supplier.id, planHash: privacy.planHash, confirm: true }, { error: 'PRIVACY_DEPENDENCY' });
  assert.equal((await h.state()).purchaseOrders.find(order => order.id === po.id).shortShipReview.originalX12, upload.x12);
});

test('the promise comparison stays available when a supplier minimum blocks the exact follow-on', async t => {
  const h = await installation({ now: '2026-10-21T12:00:00Z' });
  t.after(() => h.close());
  const { po, upload, item, bin, supplier, risk } = await shortShipScenario(h, '2026-10-21');
  await h.command('supplierItem.save', { supplierId: supplier.id, itemId: item.id, code: 'BLUE-MUG',
    minimum: '25', packSize: '1', price: '4.20', leadDays: 4 });
  const prepared = await h.command('po.shortShip.prepare', upload);
  const review = prepared.shortShipReview;
  assert.equal(review.promises.find(line => line.orderId === risk.id).atRisk, '20');
  assert.equal(review.purchase, null);
  assert.equal(review.purchaseBlock.code, 'MINIMUM');
  const floor = await h.command('receiving.start', { poId: po.id, locationId: bin.id });
  await h.command('receiving.notice', { ...upload, receivingId: floor.id, version: floor.version,
    x12: upload.x12.replace('SN1**480', 'SN1**481') }, { error: 'ASN_CONFLICT' });
  const before = await h.state();
  await h.command('po.shortShip.approve', { poId: po.id, version: prepared.version, reviewId: review.id, confirm: true }, { error: 'MINIMUM' });
  assert.deepEqual((await h.state()).purchaseOrders, before.purchaseOrders);
});

test('a refused short-shipment purchase approval leaves both commitments untouched', async t => {
  const h = await installation({ now: '2026-10-21T12:00:00Z' });
  t.after(() => h.close());
  const { po, upload } = await shortShipScenario(h, '2026-10-21');
  const owner = (await h.state()).actor.id;
  // The $84 follow-on fits this ceiling. The $2,016 revised original does not.
  await h.command('purchaseApproval.save', { limits: [{ maxSpend: '100', approverId: owner, escalationId: owner, exceptionType: 'any' }] });
  const current = (await h.state()).purchaseOrders.find(order => order.id === po.id);
  const prepared = await h.command('po.shortShip.prepare', { ...upload, version: current.version });
  const before = await h.state();
  await h.command('po.shortShip.approve', { poId: po.id, version: prepared.version, reviewId: prepared.shortShipReview.id, confirm: true }, { error: 'SPEND_LIMIT' });
  const after = await h.state();
  for (const key of ['purchaseOrders', 'movements', 'reservations', 'receipts', 'correspondence', 'commands']) assert.deepEqual(after[key], before[key]);
});
