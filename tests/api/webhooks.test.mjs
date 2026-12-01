import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { inactiveRecord } from '../../scripts/installer/archive-policy.mjs';
import { installation, basics, buy, receive } from './harness.mjs';

import { receiver, signingSecret, rotatedSecret, orderSubscription, orderPayload } from './webhook-fixture.mjs';
const business = s => ({ positions: s.positions, movements: s.movements, reservations: s.reservations, orders: s.orders, purchases: s.purchaseOrders, receipts: s.receipts, shipments: s.shipments });
function signature(request, secret) {
  return 'v1=' + createHmac('sha256', secret).update(request.headers['x-pier-timestamp'] + '.' + request.body).digest('hex');
}
async function schedule(h) { assert.equal((await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(), cron: '* * * * *' })).outcome, 'ok'); }

const stockScope = { name: 'Stock receiver', destination: 'https://receiver.example.com/stock', events: ['stock.changed'], fields: ['quantity', 'available'], secret: signingSecret };
const subscriptionVersion = s => ({ subscriptionId: s.id, version: s.version });
const approval = s => ({ ...subscriptionVersion(s), destination: s.destination, fields: s.fields, previewDigest: s.preview.digest, confirm: true });
const previewStock = (h, s, b) => h.command('webhook.preview', { ...subscriptionVersion(s), itemId: b.item.id, locationId: b.source.id, status: 'sellable' });

test('signed stock notifications share committed bin events, project quantities and stop on revocation', async t => {
  await verifyStockNotifications(t);
  await verifyStockSubscriptionReplacement(t);
});

async function verifyStockNotifications(t) {
  const edge = receiver('/stock'), h = await installation(edge); t.after(() => h.close());
  const b = await basics(h), po = await buy(h, b, '20');
  let subscription = await h.command('webhook.save', stockScope);
  await h.command('webhook.preview', { ...subscriptionVersion(subscription), itemId: b.item.id, locationId: b.transit.id, status: 'sellable' }, { error: 'WEBHOOK_STOCK' });
  subscription = await previewStock(h, subscription, b);
  const labels = { sku: 'BOLT', bin: 'A1', warehouse: 'North', unit: 'each' };
  assert.deepEqual(subscription.preview.payload.data, { ...labels, quantity: '0', available: '0' });
  await receive(h, b, po, '12.5');
  await h.command('webhook.approve', approval(subscription), { error: 'WEBHOOK_APPROVAL' });
  subscription = await previewStock(h, subscription, b);
  assert.deepEqual(subscription.preview.payload.data, { ...labels, quantity: '12.5', available: '12.5' });
  await h.command('webhook.approve', { ...approval(subscription), fields: ['quantity', 'available', 'reserved'] }, { error: 'WEBHOOK_APPROVAL' });
  subscription = await h.command('webhook.approve', approval(subscription));
  assert.deepEqual((await h.state()).webhookEvents, []);
  assert.equal(edge.requests.length, 0);

  const commandId = randomUUID(), payload = orderPayload(b);
  await h.command('order.create', payload, { commandId });
  const replay = await h.request('/api/pier/commands', { method: 'POST', body: { commandId, type: 'order.create', payload } });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true);
  let state = await h.state();
  assert.equal(state.webhookEvents.length, 1);
  assert.equal(state.webhookDeliveries.length, 1);
  const queued = state.webhookDeliveries[0];
  assert.equal(queued.status, 'queued');
  const feedResponse = await h.request('/api/pier/stock-changes?consumer=webhook-test');
  assert.equal(feedResponse.status, 200);
  const feed = (await feedResponse.json()).events.find(event => event.eventId === queued.eventId);
  assert.ok(feed);
  assert.equal(feed.reserved, '2');
  await h.restart(); await schedule(h); await h.command('webhook.process', {});
  assert.equal(edge.requests.length, 1);
  const request = edge.requests[0];
  assert.equal(request.headers['x-pier-signature'], signature(request, signingSecret));
  assert.equal(request.headers['x-pier-event-id'], feed.eventId);
  assert.equal(request.body, queued.body);
  assert.deepEqual(JSON.parse(request.body), {
    id: feed.eventId, schema: 'pier-stock-webhook-v1', type: 'stock.changed', occurredAt: feed.at,
    source: { itemId: b.item.id, locationId: b.source.id, status: 'sellable', commandId, stateVersion: state.version },
    data: { ...labels, quantity: '12.5', available: '10.5' },
  });
  const delivered = (await h.state()).webhookDeliveries.find(row => row.id === queued.id);
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.attempts[0].httpStatus, 204);

  edge.outcome = 'failed';
  await h.command('order.create', orderPayload(b));
  await h.command('webhook.process', {});
  const failed = (await h.state()).webhookDeliveries.find(row => row.status === 'failed');
  assert.equal(failed.attempts[0].httpStatus, 422);
  const archived = inactiveRecord('webhookDeliveries', failed);
  assert.deepEqual(archived, { ...failed, status: 'restore-paused', problem: 'Restored deliveries never resume. Review a fresh subscription.', preRestoreOutcome: { status: failed.status, problem: failed.problem } });
  assert.deepEqual(inactiveRecord('webhookDeliveries', archived), archived);
  const recovered = await h.command('webhook.recover', { deliveryId: failed.id, version: failed.version, resolution: 'receiver-confirmed-not-accepted', reason: 'Fixture receiver confirmed rejection', confirm: true });
  assert.equal(recovered.status, 'queued');
  await h.command('order.create', orderPayload(b));
  const pending = (await h.state()).webhookDeliveries.filter(row => row.status === 'queued');
  assert.equal(pending.length, 2);
  subscription = await h.command('webhook.revoke', subscriptionVersion(subscription));
  await h.command('webhook.approve', approval(subscription), { error: 'WEBHOOK_REVOKED' });
  await h.command('webhook.save', { ...subscriptionVersion(subscription), ...stockScope }, { error: 'WEBHOOK_SECRET' });
  await h.command('order.create', orderPayload(b));
  await h.command('webhook.process', {}); await schedule(h);
  assert.equal(edge.requests.length, 2);
  state = await h.state();
  assert.equal(state.webhookEvents.length, 3);
  for (const delivery of pending) assert.equal(state.webhookDeliveries.find(row => row.id === delivery.id).status, 'revoked');
}

async function verifyStockSubscriptionReplacement(t) {
  const edge = receiver('/stock'), h = await installation(edge); t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '10'), '10');
  const approveStock = async scope => h.command('webhook.approve', approval(await previewStock(h, scope, b)));
  const original = await approveStock(await h.command('webhook.save', stockScope));
  const other = await approveStock(await h.command('webhook.save', { ...stockScope, name: 'Second receiver', fields: ['reserved'] }));
  const order = await h.command('order.create', orderPayload(b));
  const { webhookDeliveries: queued, webhookEvents: events } = await h.state();
  assert.equal(events.length, 1);
  assert.equal(queued.length, 2);

  let replacement = await h.command('webhook.save', { ...subscriptionVersion(original), name: original.name, destination: 'https://receiver.example.com/orders', events: ['order.changed'], fields: ['status'], secret: rotatedSecret });
  const superseded = queued.find(delivery => delivery.subscriptionId === original.id);
  const untouched = queued.find(delivery => delivery.subscriptionId === other.id);
  const changed = await h.state();
  assert.deepEqual(changed.webhookDeliveries.find(delivery => delivery.id === superseded.id), {
    ...superseded, version: superseded.version + 1, status: 'superseded', problem: 'Subscription scope replaced before transmission.',
  });
  assert.deepEqual(changed.webhookDeliveries.find(delivery => delivery.id === untouched.id), untouched);
  assert.deepEqual(changed.webhookEvents, events);
  replacement = await h.command('webhook.preview', { ...subscriptionVersion(replacement), orderId: order.id });
  await h.command('webhook.approve', approval(replacement));
  await h.command('webhook.process', {});
  assert.equal(edge.requests.length, 1);
  assert.equal(edge.requests[0].body, untouched.body);
  assert.equal(JSON.parse(edge.requests[0].body).data.reserved, '2');
}

test('signed order notifications retain exact source bytes through rotation, replay, restart and revocation', async t => {
  const edge = receiver(), h = await installation(edge); t.after(() => h.close());
  const b = await basics(h); await receive(h, b, await buy(h, b, '10'), '10');
  const baselineOrder = await h.command('order.create', orderPayload(b));
  let subscription = await orderSubscription(h, baselineOrder);
  const commandId = randomUUID(), payload = orderPayload(b);
  const order = await h.command('order.create', payload, { commandId });
  await h.command('order.create', payload, { commandId });
  let state = await h.state();
  assert.equal(state.webhookEvents.length, 1); assert.equal(state.webhookDeliveries.length, 1);
  const expectedEvent = createHash('sha256').update(`pier-order-event\0${commandId}\0${order.id}`).digest('hex');
  const beforeDelivery = business(state);
  await h.command('webhook.process', {}); await schedule(h); await h.command('webhook.process', {});
  assert.equal(edge.requests.length, 1);
  const first = edge.requests[0], event = JSON.parse(first.body);
  assert.equal(first.headers['x-pier-signature'], signature(first, signingSecret));
  assert.equal(first.headers['x-pier-event-id'], expectedEvent); assert.equal(first.headers['x-pier-key-version'], '1');
  assert.equal(event.id, expectedEvent); assert.equal(event.schema, 'pier-order-webhook-v1'); assert.equal(event.type, 'order.changed');
  assert.deepEqual(event.source, { orderId: order.id, orderVersion: order.version, commandId, channelId: null, importId: null });
  assert.deepEqual(event.data, { status: 'open', lines: [{ id: order.lines[0].id, itemId: b.item.id, quantity: '2', dispatched: '0', cancelled: '0' }] });
  assert.equal(first.body, state.webhookDeliveries[0].body);
  assert.deepEqual(business(await h.state()), beforeDelivery);
  const nextOrder = await h.command('order.create', orderPayload(b));
  const rotateId = randomUUID(), rotate = { subscriptionId: subscription.id, version: subscription.version, secret: rotatedSecret, confirm: true };
  subscription = await h.command('webhook.rotate', rotate, { commandId: rotateId });
  await h.command('webhook.rotate', rotate, { commandId: rotateId });
  await h.restart(); await schedule(h);
  assert.equal(edge.requests.length, 2); const second = edge.requests[1];
  assert.equal(JSON.parse(second.body).source.orderId, nextOrder.id);
  assert.equal(second.headers['x-pier-key-version'], '2'); assert.equal(second.headers['x-pier-signature'], signature(second, rotatedSecret));
  assert.notEqual(second.headers['x-pier-signature'], signature(second, signingSecret));
  const queuedOrder = await h.command('order.create', orderPayload(b));
  const beforeRevoke = business(await h.state());
  subscription = await h.command('webhook.revoke', { subscriptionId: subscription.id, version: subscription.version });
  await h.command('webhook.process', {}); await schedule(h); await h.restart(); await schedule(h);
  assert.equal(edge.requests.length, 2);
  state = await h.state(); const revoked = state.webhookDeliveries.find(row => row.orderId === queuedOrder.id);
  assert.equal(revoked.status, 'revoked');
  assert.deepEqual(business(state), beforeRevoke);
  assert.equal((await h.db.prepare('SELECT * FROM pier_channel_secrets WHERE channel_id=?').bind('webhook:' + subscription.id).all()).results.length, 0);
  const exported = await (await h.request('/api/pier/export')).text();
  for (const secret of [signingSecret, rotatedSecret]) assert.equal(exported.includes(secret), false);
  const audit = await (await h.request('/api/pier/audit')).json();
  assert.ok(audit.some(event => event.type === 'provider.orderWebhook' && event.phase === 'attempt' && event.requestId === expectedEvent));
  assert.ok(audit.some(event => event.type === 'provider.orderWebhook' && event.phase === 'outcome' && event.outcome === 'accepted'));
  const intent = audit.find(event => event.type === 'provider.orderWebhook' && event.phase === 'attempt' && event.requestId === expectedEvent);
  assert.equal(intent.authority.nativeVersion, subscription.approvedNativeVersion);
  assert.equal(intent.authority.permissionVersion, subscription.approvedPermissionVersion);
});

test('receiver failures and response loss require event reconciliation before one reviewed recovery', async t => {
  const edge = receiver(), h = await installation(edge); t.after(() => h.close());
  const b = await basics(h), baseline = await h.command('order.create', orderPayload(b));
  const subscription = await orderSubscription(h, baseline, { fields: ['status'] });
  const order = await h.command('order.create', orderPayload(b));
  edge.outcome = 'failed'; const original = business(await h.state());
  await h.command('webhook.process', {});
  let delivery = (await h.state()).webhookDeliveries.find(row => row.orderId === order.id);
  assert.equal(delivery.status, 'failed'); assert.equal(delivery.attempts[0].httpStatus, 422);
  assert.deepEqual(Object.keys(JSON.parse(edge.requests[0].body).data), ['status']);
  await h.restart(); await schedule(h); await h.command('webhook.process', {}); assert.equal(edge.requests.length, 1);
  await h.command('webhook.recover', { deliveryId: delivery.id, version: delivery.version, confirm: false }, { error: 'WEBHOOK_RECOVERY' });
  const recoveryId = randomUUID(), recovery = { deliveryId: delivery.id, version: delivery.version, resolution: 'receiver-confirmed-not-accepted', reason: 'Receiver event search confirms no acceptance', confirm: true };
  await h.command('webhook.recover', recovery, { commandId: recoveryId });
  edge.outcome = 'lost'; await h.command('webhook.process', {});
  delivery = (await h.state()).webhookDeliveries.find(row => row.id === delivery.id);
  assert.equal(delivery.status, 'uncertain'); assert.equal(edge.requests.length, 2);
  await h.restart(); await schedule(h); await h.command('webhook.recover', recovery, { commandId: recoveryId }); await h.command('webhook.process', {});
  assert.equal(edge.requests.length, 2, 'replaying a completed recovery command cannot requeue its uncertain attempt');
  await h.command('webhook.recover', { deliveryId: delivery.id, version: delivery.version, resolution: 'receiver-confirmed-accepted', reason: 'Receiver confirms its retained event identity', confirm: true });
  await schedule(h); assert.equal(edge.requests.length, 2);
  delivery = (await h.state()).webhookDeliveries.find(row => row.id === delivery.id);
  assert.equal(delivery.status, 'reviewed-accepted'); assert.equal(delivery.attempts.length, 2); assert.equal(delivery.reviews.length, 2);
  assert.equal(edge.requests[0].body, edge.requests[1].body); assert.equal(edge.requests[0].headers['x-pier-event-id'], edge.requests[1].headers['x-pier-event-id']);
  assert.notEqual(edge.requests[0].headers['x-pier-attempt-id'], edge.requests[1].headers['x-pier-attempt-id']);
  assert.deepEqual(business(await h.state()), original);
  const next = await h.command('order.create', orderPayload(b)); edge.outcome = 'redirect'; await h.command('webhook.process', {});
  assert.equal(edge.requests.length, 3); assert.equal((await h.state()).webhookDeliveries.find(row => row.orderId === next.id).attempts[0].httpStatus, 307);
  assert.equal((await h.state()).webhookSubscriptions[0].id, subscription.id);
});

test('owner-only preview and exact scope approval refuse overreach and revoked authority without business effects', async t => {
  const edge = receiver(), h = await installation(edge); t.after(() => h.close());
  const b = await basics(h), order = await h.command('order.create', orderPayload(b));
  const beforeScopeRefusals = await h.state(), original = business(beforeScopeRefusals);
  for (const change of [{ fields: ['customer'] }, { events: ['stock.changed'] }, { events: ['order.changed', 'stock.changed'] }, { events: ['shipment.changed'] }, { action: 'po.approve' }, { destination: 'http://127.0.0.1/private' }, { destination: 'https://127.0.0.1/private' }, { destination: 'https://receiver.example.com/orders?credential=private' }]) {
    await h.command('webhook.save', { name: 'Refused', destination: 'https://receiver.example.com/orders', fields: ['status'], secret: signingSecret, ...change }, { error: Object.hasOwn(change, 'destination') ? 'WEBHOOK_DESTINATION' : 'WEBHOOK_SCOPE' });
  }
  const afterScopeRefusals = await h.state();
  assert.deepEqual(business(afterScopeRefusals), original);
  assert.deepEqual(afterScopeRefusals.commands, beforeScopeRefusals.commands);
  assert.deepEqual(afterScopeRefusals.webhookSubscriptions, []);
  const entered = await fetch(h.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const session = await (await h.request('/auth/session', { as })).json();
  await h.command('webhook.save', { name: 'Denied', destination: 'https://receiver.example.com/orders', fields: ['status'], secret: signingSecret }, { as, error: 'FORBIDDEN' });
  await h.command('role.set', { operatorId: session.operator.id, role: 'owner' });
  const member = { command: (type, payload, options) => h.command(type, payload, { ...options, as }) };
  let subscription = await h.command('webhook.save', { name: 'Scoped owner', destination: 'https://receiver.example.com/orders', fields: ['status'], secret: signingSecret }, { as });
  await h.command('webhook.approve', { subscriptionId: subscription.id, version: subscription.version, destination: subscription.destination, fields: subscription.fields, confirm: true }, { as, error: 'WEBHOOK_APPROVAL' });
  subscription = await member.command('webhook.preview', { subscriptionId: subscription.id, version: subscription.version, orderId: order.id });
  await member.command('webhook.approve', { subscriptionId: subscription.id, version: subscription.version, destination: 'https://other.example.com/orders', fields: subscription.fields, previewDigest: subscription.preview.digest, confirm: true }, { error: 'WEBHOOK_APPROVAL' });
  subscription = await member.command('webhook.approve', { subscriptionId: subscription.id, version: subscription.version, destination: subscription.destination, fields: subscription.fields, previewDigest: subscription.preview.digest, confirm: true });
  const pending = await h.command('order.create', orderPayload(b));
  const beforeRevocation = business(await h.state());
  await h.command('role.set', { operatorId: session.operator.id, role: 'viewer' });
  await schedule(h); await h.command('webhook.process', {});
  assert.equal(edge.requests.length, 0);
  const state = await h.state(), delivery = state.webhookDeliveries.find(row => row.orderId === pending.id);
  assert.equal(delivery.status, 'blocked'); assert.match(delivery.problem, /authority/);
  assert.deepEqual(business(state), beforeRevocation);
  const privateState = await (await h.request('/api/pier/state', { as })).json();
  assert.deepEqual(privateState.webhookSubscriptions, []); assert.deepEqual(privateState.webhookDeliveries, []); assert.deepEqual(privateState.webhookEvents, []);
  await member.command('webhook.process', {}, { error: 'FORBIDDEN' });
  assert.deepEqual(business(await h.state()), beforeRevocation);
  assert.equal((await h.state()).purchaseOrders.length, original.purchases.length);
  await h.command('webhook.revoke', { subscriptionId: subscription.id, version: subscription.version });
  const current = await orderSubscription(h, order);
  const preparedOrder = await h.command('order.create', orderPayload(b));
  assert.deepEqual((await h.state()).webhookDeliveries.filter(delivery => delivery.status === 'queued').map(delivery => delivery.subscriptionId), [current.id]);
  const pause = randomUUID(), prepared = h.command('webhook.process', {}, { headers: { 'x-pier-test-pause': pause, 'x-pier-test-delivery-claim': '1' } });
  const deadline = Date.now() + 5000;
  while (!(await (await h.request('/__test/prepared/' + pause)).json()).ready) {
    assert.ok(Date.now() < deadline, 'delivery claim reached its test scheduling barrier');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await h.command('webhook.revoke', { subscriptionId: current.id, version: current.version });
  await h.request('/__test/prepared/' + pause, { method: 'DELETE' }); await prepared;
  assert.equal(edge.requests.length, 0, 'a revocation after preparation is checked atomically before sending');
  assert.equal((await h.state()).webhookDeliveries.find(delivery => delivery.orderId === preparedOrder.id && delivery.subscriptionId === current.id).status, 'revoked');
  const eraseSubscription = await orderSubscription(h, order);
  const eraseCommandId = randomUUID(), erasePayload = orderPayload(b);
  const eraseOrder = await h.command('order.create', erasePayload, { commandId: eraseCommandId });
  const preview = await (await h.request('/api/pier/privacy?kind=customer&subjectId=' + b.customer.id)).json();
  assert.equal(preview.allowed, true, JSON.stringify(preview));
  await h.command('privacy.eraseSubject', { kind: 'customer', subjectId: b.customer.id, planHash: preview.planHash, confirm: true });
  await h.restart(); await h.command('webhook.process', {}); await schedule(h);
  const erased = await h.state(), erasedDelivery = erased.webhookDeliveries.find(delivery => delivery.subscriptionId === eraseSubscription.id && delivery.orderId === eraseOrder.id);
  assert.equal(erasedDelivery.status, 'erasure-paused'); assert.equal(erasedDelivery.body, null);
  assert.equal(edge.requests.length, 0);
  assert.deepEqual(await h.command('order.create', erasePayload, { commandId: eraseCommandId }), { erased: true });
  await h.command('webhook.recover', { deliveryId: erasedDelivery.id, version: erasedDelivery.version, resolution: 'receiver-confirmed-not-accepted', reason: 'Old source capture must not return', confirm: true }, { error: 'WEBHOOK_RECOVERY' });
  assert.equal(edge.requests.length, 0);
});
