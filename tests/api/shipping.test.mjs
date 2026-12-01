import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { basics, buy, installation, receive } from './harness.mjs';
import { shippingEdge } from './shipping-edge.mjs';

import { destination, packedOrder, packUnit } from './shipping-fixtures.mjs';
test('a short order comparison shows recorded freight for its rated carton only', async t => {
  const edge = shippingEdge(), h = await installation({ outboundService: edge.outbound });
  t.after(() => h.close());
  await h.command('shipping.save', { apiKey: 'synthetic-pier-321', mode: 'test', fromAddress: { ...destination, name: 'Pier warehouse' } });
  const { order, pack } = await packedOrder(h, 1, undefined, '5');
  let job = await h.command('shipping.prepare', { packId: pack.id, carton: 1, address: destination, email: 'buyer@example.test' });
  for (const [type, extra] of [['shipping.verify', {}], ['shipping.address', { choice: 'suggested' }], ['shipping.rates', {}]]) {
    job = await h.command(type, { jobId: job.id, version: job.version, ...extra });
  }
  const before = await h.state();
  const comparison = before.shipmentComparisons[order.id];
  assert.deepEqual(comparison.wait.map(row => row.warehouse), ['North'], 'picked stock cannot be rerouted');
  assert.deepEqual(comparison.quotes, [{ jobId: job.id, warehouse: 'North', carton: 1, mode: 'test',
    contents: [{ itemId: order.lines[0].itemId, quantity: '4' }],
    rates: job.rates.map(rate => ({ id: rate.id, carrier: rate.carrier, service: rate.service, amount: rate.rate, currency: rate.currency })) }]);
  const other = await h.command('order.create', { customerId: order.customerId,
    lines: [{ itemId: order.lines[0].itemId, quantity: '1', price: '2' }] });
  const after = await h.state();
  assert.deepEqual(after.shipmentComparisons[other.id].quotes, []);
  assert.deepEqual(after.reservations, before.reservations);
  assert.equal(edge.calls.filter(call => call.path.endsWith('/buy')).length, 0);
});

test('packed order → verified rates → label → emailed tracking → delivered shipment', async t => {
  const edge = shippingEdge(), h = await installation({ outboundService: edge.outbound, bindings: { MAIL_PROVIDER: 'sendgrid', MAIL_API_KEY: 'synthetic-pier-322', MAIL_FROM: 'shipping@example.test' } });
  t.after(() => h.close());
  await h.command('shipping.save', { apiKey: 'synthetic-pier-321', webhookSecret: 'synthetic-pier-323', mode: 'test', fromAddress: { ...destination, name: 'Pier warehouse' } });
  const { b, order, pack, payload } = await packedOrder(h, 1, undefined, '1', { state: 'CA', country: 'US' });
  await h.command('invoice.policy', { customerId: order.customerId, mode: 'shipment', reason: 'Draft invoices when this customer ships' });
  await h.command('sales.taxProduct', { itemId: b.item.id, taxCode: 'standard', reason: 'Reviewed product classification' });
  const taxRules = { freightTaxable: false, handlingTaxable: false, products: [{ code: 'standard', rate: '8' }] };
  await h.command('sales.taxTable', { state: 'NV', rate: '8', reason: 'Reviewed origin rates', rules: { ...taxRules, basis: 'destination' } });
  await h.command('sales.taxTable', { state: 'CA', rate: '8', reason: 'Reviewed origin agreement', rules: { ...taxRules, basis: 'origin', originState: 'NV', originWarehouse: 'North' } });
  let job = await h.command('shipping.prepare', { packId: pack.id, carton: 1, address: destination, email: 'buyer@example.test' });
  await h.command('pack.tracking', { ...payload, carton: 1, version: pack.version, carrier: 'USPS', trackingCode: '00001234' }, { error: 'LABELS' });
  edge.redirectNext();
  await h.command('shipping.verify', { jobId: job.id, version: job.version }, { error: 'TRANSACTION' });
  assert.deepEqual(edge.unapproved, [], 'an upstream redirect cannot send approved customer address data to another destination');
  assert.equal((await h.state()).shippingJobs[0].status, 'draft');
  const act = async (type, extra = {}, opts) => { job = await h.command(type, { jobId: job.id, version: job.version, ...extra }, opts); return job; };
  await act('shipping.buy', { rateId: 'invented' }, { error: 'SHIPPING_STATE' });
  job = (await h.state()).shippingJobs[0];
  edge.undeliverable(true); await act('shipping.verify');
  assert.equal(job.verified, false);
  await act('shipping.rates', {}, { error: 'ADDRESS' }); job = (await h.state()).shippingJobs[0];
  edge.undeliverable(false); await act('shipping.verify');
  assert.equal(job.suggestedAddress.zip, '94104-1210');
  await act('shipping.address', { choice: 'original' });
  assert.equal((await h.state()).orders.find(o => o.id === order.id).shippingAddress.choice, 'original');
  // Both choices are public actions; rate the accepted provider suggestion.
  await act('shipping.verify'); await act('shipping.address', { choice: 'suggested' });
  edge.setShipmentMode('production');
  await act('shipping.rates', {}, { error: 'TRANSACTION' });
  assert.equal(edge.calls.filter(call => call.path.endsWith('/buy')).length, 0);
  edge.setShipmentMode('test');
  job = (await h.state()).shippingJobs[0];
  await act('shipping.rates');
  assert.deepEqual(new Set(job.rates.map(r => r.carrier)), new Set(['UPS','FedEx','USPS']));
  assert.equal(job.rates.find(r => r.cheapest).carrier, 'USPS');
  assert.equal(job.rates.find(r => r.fastest).carrier, 'FedEx');
  edge.loseBuy();
  const buyPayload = { jobId: job.id, version: job.version, rateId: 'rate_usps' };
  job = await h.command('shipping.buy', buyPayload, { commandId: 'buy-label-once' });
  const replay = await h.command('shipping.buy', buyPayload, { commandId: 'buy-label-once' });
  assert.deepEqual(replay, job, 'same purchase command recovers the recorded response');
  assert.equal(job.status, 'uncertain');
  let health = await (await h.request('/api/pier/integrations')).json();
  let carrier = health.connectors.find(row => row.id === 'shipping:easypost');
  assert.equal(carrier.uncertain, 1);
  assert.equal(carrier.effects.find(row => row.id === job.id).state, 'uncertain');
  assert.deepEqual(carrier.effects[0].mapping.slice(0,2), [order.id, pack.id]);
  assert.ok(carrier.attempts.some(row => row.operation === 'provider.shipping.buy' && row.outcome === 'uncertain'));
  const attempts = await (await h.request('/api/pier/audit?documentId=' + job.id)).json();
  const buyAttempt = attempts.find(event => event.type === 'provider.shipping.buy' && event.phase === 'attempt');
  assert.ok(buyAttempt);
  assert.equal(buyAttempt.outcome, 'uncertain');
  assert.equal(buyAttempt.commandId, 'buy-label-once');
  assert.ok(attempts.some(event => event.attemptId === buyAttempt.attemptId && event.phase === 'outcome' && event.outcome === 'uncertain'));
  assert.ok(attempts.some(event => event.type === 'provider.shipping.verify' && event.outcome === 'refused'));
  await h.restartWithFreshSigningKey();
  health = await (await h.request('/api/pier/integrations')).json();
  carrier = health.connectors.find(row => row.id === 'shipping:easypost');
  assert.equal(carrier.status, 'reconnect required');
  assert.equal(carrier.uncertain, 1);
  assert.deepEqual(await (await h.request('/api/pier/audit?documentId=' + job.id)).json(), attempts);
  const auditExport = await (await h.request('/api/pier/export')).json();
  for (const event of attempts) assert.deepEqual(auditExport.auditEvents.find(row => row.id === event.id), event);
  assert.ok(!JSON.stringify(attempts).includes('buyer@example.test'));
  assert.ok(!JSON.stringify(attempts).includes('synthetic-pier-321'));
  await h.command('shipping.save', { apiKey: 'synthetic-pier-321', webhookSecret: 'synthetic-pier-323', mode:'test', fromAddress: { ...destination, name:'Pier warehouse' } });
  await act('shipping.reconcile');
  health = await (await h.request('/api/pier/integrations')).json();
  carrier = health.connectors.find(row => row.id === 'shipping:easypost');
  assert.equal(carrier.uncertain, 0);
  assert.ok(carrier.lastSuccessfulRequest);
  assert.equal(carrier.effects.find(row => row.id === job.id).state, 'resolved');
  const recovery = carrier.effects.find(row => row.id === job.id).recovery;
  assert.equal(recovery.type, 'shipping.reconcile');
  const replayed = await h.command(recovery.type, recovery.payload, { commandId:'synthetic-pier-recovery-1' });
  assert.equal(replayed.status, 'labelled');
  const replayAudit = await (await h.request('/api/pier/audit?commandId=synthetic-pier-recovery-1')).json();
  assert.ok(replayAudit.some(event => event.type === 'shipping.complete' && event.outcome === 'accepted'));
  job = replayed;
  assert.ok(!JSON.stringify(health).includes('synthetic-pier-321'));
  assert.ok(!JSON.stringify(health).includes('buyer@example.test'));
  assert.equal(job.status, 'labelled'); assert.equal(job.mail.status, 'sent');
  assert.equal(edge.emails.length, 1);
  assert.ok(edge.emails[0].content.some(c => c.value.includes(job.trackingCode)));
  await act('shipping.email'); assert.equal(edge.emails.length, 1);
  assert.equal((await h.state()).reservations.length, 1, 'buying a label does not dispatch stock');
  for (const format of ['pdf','zpl']) {
    const res = await h.request(`/api/pier/shipping/labels/${job.id}.${format}`);
    assert.equal(res.status, 200, await res.clone().text());
    const label = await res.text();
    if (format === 'pdf') { assert.match(res.headers.get('content-type'), /application\/pdf/); assert.ok(label.startsWith('%PDF-')); }
    else { assert.ok(label.startsWith('^XA')); assert.ok(label.includes(job.trackingCode)); }
  }
  const dispatched = await h.command('pack.dispatch', { ...payload, shipmentReference: job.trackingCode });
  const shipped = await h.state();
  const shipment = shipped.shipments.find(s => s.id === dispatched.shipmentId);
  const invoice = shipped.invoices.find(i => i.shipmentId === shipment.id);
  assert.equal(invoice.tax.originWarehouse, shipment.warehouse);
  assert.equal(invoice.tax.amount, '0.160000000000');
  const reviewed = await h.command('invoice.review', { invoiceId: invoice.id, version: invoice.version });
  assert.equal(shipment.tracking[0].trackingCode, job.trackingCode);
  edge.delivered();
  const event = JSON.stringify({ id: 'evt_synthetic_delivered', description: 'tracker.updated', mode: 'test', result: { id: 'trk_synthetic' } });
  const timestamp = String(Math.floor(Date.now() / 1000)), path = '/api/pier/shipping/webhook';
  const signature = createHmac('sha256', 'synthetic-pier-323').update(`${timestamp}POST${path}${event}`).digest('hex');
  const staleTimestamp = String(Number(timestamp) - 120);
  const staleSignature = createHmac('sha256', 'synthetic-pier-323').update(`${staleTimestamp}POST${path}${event}`).digest('hex');
  assert.equal((await fetch(h.origin + path, { method:'POST', headers:{'x-timestamp':staleTimestamp,'x-path':path,'x-hmac-signature-v2':staleSignature}, body:event })).status,401);
  const notify = sig => fetch(h.origin + path, { method: 'POST', headers: { 'x-timestamp': timestamp, 'x-path': path, 'x-hmac-signature-v2': `hmac-sha256-hex=${sig}` }, body: event });
  assert.equal((await notify('0'.repeat(64))).status, 401);
  const response = await notify(signature); assert.equal(response.status, 200, await response.text());
  assert.equal((await notify(signature)).status, 200);
  let channel = await h.command('channel.save', { provider: 'stall', name: 'Tracking projection', baseUrl: 'https://trade.example.test', warehouse: 'North', enabled: false, credentials: { accessToken: 'synthetic-pier-17' } });
  const key = 'synthetic-pier-11-tracking-buyer-credential';
  channel = await h.command('channel.save', { id: channel.id, version: channel.version, provider: 'stall', name: 'Tracking projection', baseUrl: 'https://trade.example.test', warehouse: 'North', enabled: true, credentials: { accessToken: 'synthetic-pier-17' } });
  await h.command('trade.grant', { channelId: channel.id, version: channel.version, buyerId: 'tracking', customerId: order.customerId, itemIds: [order.lines[0].itemId], keyHash: createHash('sha256').update('pier-trade-buyer\0' + key).digest('hex'), shipTo: { country: 'US', postalCode: '94104' } });
  const projection = await (await h.request('/api/pier/trade/catalog', { as: '', headers: { authorization: `Bearer ${key}` } })).json();
  assert.deepEqual(projection.orders.map(row => row.id), [order.id]);
  assert.deepEqual(projection.orders[0].shipments, [{ id: shipment.id, reference: shipment.reference, createdAt: shipment.createdAt, deliveryStatus: 'delivered', tracking: [{ trackingCode: job.trackingCode, trackingStatus: 'delivered', mode: 'test' }] }]);
  assert.equal(JSON.stringify(projection).includes('labelUrl'), false);
  const state = await h.invariant();
  assert.equal(state.shipments[0].deliveryStatus, 'delivered'); assert.ok(state.shipments[0].closedAt);
  assert.ok(state.shipments[0].version > shipment.version);
  const authorized = await h.command('invoice.authorize', { invoiceId: reviewed.id, version: reviewed.version });
  assert.equal(authorized.status, 'authorized');
  assert.equal(state.orders.find(o => o.id === order.id).deliveryStatus, 'delivered');
  assert.equal(state.shippingJobs[0].events.length, 3);
  assert.equal(edge.calls.filter(c => c.path.endsWith('/buy')).length, 1);
  assert.equal(JSON.stringify(state).includes('synthetic-pier-321'), false);
  const beforeRevoke = edge.calls.length;
  await h.command('shipping.disconnect', { version: state.shippingSettings[0].version });
  await h.restart();
  assert.equal((await notify(signature)).status,409);
  assert.equal((await h.request(`/api/pier/shipping/labels/${job.id}.pdf`)).status,409);
  await h.command('shipping.track', { jobId: job.id, version: state.shippingJobs[0].version }, { error:'SHIPPING_KEY' });
  assert.equal(edge.calls.length, beforeRevoke, 'revocation survives restart and stops future carrier reads');
  health = await (await h.request('/api/pier/integrations')).json();
  assert.equal(health.connectors.find(row => row.id === 'shipping:easypost').status, 'paused');
  const managedEdge = shippingEdge(), managed = await installation({ outboundService: managedEdge.outbound, bindings: { RER_OWNER_CLAIM_ISSUER: 'https://managed.example.test' } });
  t.after(() => managed.close());
  await managed.command('shipping.save', { apiKey: 'synthetic-pier-321', mode: 'test', fromAddress: destination });
  const managedPack = await packedOrder(managed);
  const managedJob = await managed.command('shipping.prepare', { packId: managedPack.pack.id, carton: 1, address: destination, email: 'buyer@example.test' });
  await managed.command('shipping.verify', { jobId: managedJob.id, version: managedJob.version }, { error: 'SHIPPING_UNAVAILABLE' });
  assert.equal(managedEdge.calls.length, 0, 'Managed never attempts provider egress');
  assert.ok((await managed.state()).shippingUnavailable);

});

test('an externally labelled carton is ready for dispatch but a provider cannot confirm its delivery', async t => {
  const edge = shippingEdge();
  const h = await installation({ outboundService: edge.outbound });
  t.after(() => h.close());
  await h.command('shipping.save', { apiKey: 'synthetic-pier-321', mode: 'test', fromAddress: destination });
  const promiseDate = '2026-11-01';
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '1'), '1');
  const order = await h.command('order.create', { customerId: b.customer.id, promiseDate, lines: [{ itemId: b.item.id, quantity: '2', price: '2' }] });
  const carrier = await h.command('carrier.save', { name: 'Local carrier', warehouse: 'North', dock: 'A', cutoff: '16:00', timeZone: 'America/Chicago' });
  const { pack, payload } = await packUnit(h, b, order, carrier);
  let job = await h.command('shipping.prepare', { packId: pack.id, carton: 1, address: destination, email: 'buyer@example.test' });
  for (const [type, extra] of [['shipping.verify', {}], ['shipping.address', { choice: 'suggested' }], ['shipping.rates', {}], ['shipping.buy', { rateId: 'rate_usps' }]])
    job = await h.command(type, { jobId: job.id, version: job.version, ...extra });
  const first = await h.command('pack.dispatch', { ...payload, shipmentReference: job.trackingCode });

  await receive(h, b, await buy(h, b, '1'), '1');
  await h.command('order.reserve', { orderId: order.id });
  const external = await packUnit(h, b, order, carrier);
  const board = async () => {
    const query = new URLSearchParams({ date: promiseDate, timeZone: carrier.timeZone, warehouse: carrier.warehouse });
    const result = await (await h.request(`/api/pier/dispatch-summary?${query}`)).json();
    return result.orders.find(row => row.orderId === order.id);
  };
  assert.equal((await board()).state, 'packed');
  await h.command('pack.tracking', { ...external.payload, version: external.pack.version, carton: 1, carrier: 'Local Parcel', trackingCode: '0000042' });
  const labelled = await board();
  assert.deepEqual([labelled.state, labelled.reason, labelled.atRisk], ['labeled', 'awaiting dispatch', true]);
  const second = await h.command('pack.dispatch', { ...external.payload, shipmentReference: 'External handoff' });
  assert.equal((await board()).state, 'shipped');

  edge.delivered();
  job = (await h.state()).shippingJobs.find(row => row.id === job.id);
  await h.command('shipping.track', { jobId: job.id, version: job.version });
  const state = await h.invariant();
  assert.equal(state.shipments.find(row => row.id === first.shipmentId).deliveryStatus, 'delivered');
  assert.equal(state.shipments.find(row => row.id === second.shipmentId).deliveryStatus, undefined);
  assert.equal(state.orders.find(row => row.id === order.id).deliveryStatus, 'partially_delivered');
});
