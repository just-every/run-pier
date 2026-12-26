import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticatorCode } from './strong-auth-fixture.mjs';
import { createHmac } from 'node:crypto';
import { installation, basics, buy, receive, parse } from './harness.mjs';
import { channelEdge, locationEdge } from './channel-edge.mjs';

async function verifyStallReservationPrivacy(t) {
  let feed = [];
  const h = await installation({ outboundService: async request => {
    assert.equal(request.url, 'https://shop.example.test/api/stall/state');
    return Response.json({ products: [], orders: feed });
  } });
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '10'), '10');
  const channel = await h.command('channel.save', { name: 'Shop', provider: 'stall', baseUrl: 'https://shop.example.test', warehouse: 'North', credentials: { accessToken: 'synthetic-network-edge' } });
  const link = await h.command('channel.stallKey', { channelId: channel.id, version: channel.version, customerId: b.customer.id });
  const separate = await h.command('party.save', { kind: 'customer', name: 'Separate account' });
  const unrelated = await h.command('party.save', { kind: 'customer', name: 'Unrelated account', email: 'other@example.test' });
  const reserve = (customer, as) => h.command('order.create', { customerId: customer.id, channel: 'stall', warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '1', price: '10' }] }, { as });
  const waiting = await reserve(separate);
  const linked = await reserve(b.customer, `pier_channel=${link.key}`);
  const second = await reserve(b.customer, `pier_channel=${link.key}`);
  const sale = (id, order, quantity, customerEmail) => ({
    id, currency: 'usd', customerEmail, reservation: { id: order.id }, payment: { intentId: 'pi_' + id, paidAt: order.createdAt },
    totalCents: quantity * 1000, lines: [{ sku: b.item.sku, quantity, unitCents: 1000 }],
  });
  const original = [sale('waiting', waiting, 2, 'waiting@example.test'), sale('linked', linked, 1, 'linked@example.test'), sale('second', second, 2, unrelated.email)];
  const sync = async orders => {
    feed = orders;
    const result = await h.command('channel.sync', {});
    assert.equal(result.channels[0].imported, orders.length);
  };
  const before = await h.invariant();
  const check = async () => {
    const state = await h.invariant(), exported = await (await h.request('/api/pier/export')).json();
    for (const records of [state, exported]) {
      assert.equal(records.privacyReceipts.length, 0);
      assert.equal(records.orders.length, 3);
      assert.equal(records.channelOrders.length, 3);
      const serialized = JSON.stringify(records);
      for (const address of ['waiting@example.test', 'linked@example.test', 'fresh@example.test']) {
        assert.ok(!serialized.includes(address), 'Stall buyer email must stay out of Pier');
      }
      assert.ok(!JSON.stringify(records.channelOrders).includes(unrelated.email));
      assert.equal(records.parties.find(p => p.id === unrelated.id).email, unrelated.email);
    }
    assert.deepEqual(state.positions, before.positions);
    assert.deepEqual(state.reservations, before.reservations);
    assert.deepEqual(state.movements, before.movements);
    const paid = state.orders.find(o => o.id === linked.id);
    assert.deepEqual([paid.channelReference, paid.channelPayment.reference, paid.channelCharges.total], ['linked', 'pi_linked', '10.00']);
    return state;
  };
  await sync(original);
  const intake = await check();
  const row = id => intake.channelOrders.find(o => o.externalId === id);
  assert.deepEqual(original.map(o => row(o.id).orderId), [null, linked.id, null]);
  assert.match(row('waiting').problem, /Stall sold 2.*holds 1/);
  await sync([]);
  await h.restart();
  const preview = async customer => (await h.request('/api/pier/privacy?kind=customer&subjectId=' + customer.id)).json();
  const refused = async (customer, expected) => {
    const plan = await preview(customer);
    assert.equal(plan.allowed, false);
    for (const entries of [plan.dependencies, plan.blockers]) {
      assert.deepEqual(entries.filter(e => e.kind === 'channelOrders').map(e => e.id).sort(), expected.map(id => row(id).id).sort());
    }
    const refusal = await h.command('privacy.eraseSubject', { kind: 'customer', subjectId: customer.id, planHash: plan.planHash, confirm: true }, { error: 'PRIVACY_DEPENDENCY' });
    assert.deepEqual(refusal.error.details.blockers, plan.blockers);
  };
  await refused(separate, ['waiting']);
  await refused(b.customer, ['linked', 'second']);
  assert.equal((await preview(unrelated)).allowed, true, 'A matching shop email does not identify a Pier customer');
  const hold = await h.command('privacy.hold', { kind: 'customer', subjectId: separate.id, category: 'legal', reason: 'Review the order' });
  await h.command('privacy.eraseSubject', { kind: 'customer', subjectId: separate.id, planHash: (await preview(separate)).planHash, confirm: true }, { error: 'PRIVACY_HOLD' });
  // Replay an older response after the buyer address has disappeared.
  await sync([{ ...original[0], customerEmail: null }]);
  await sync(original);
  await check();
  await h.command('privacy.hold', { ...hold, active: false, reason: 'Review finished' });
  await sync([sale('waiting', waiting, 1, 'fresh@example.test')]);
  const repaired = await check();
  assert.equal(repaired.channelOrders.find(o => o.id === row('waiting').id).orderId, waiting.id);
  await refused(separate, ['waiting']);
}

test('channel order reserves once and publishes net stock to every channel within a minute, protecting Stall buyer privacy', async t => {
  const edge = channelEdge(), lostProviders = new Set();
  const h = await installation({ outboundService: async request => {
    const url = new URL(request.url);
    const provider = url.hostname === 'woo.example.test' && request.method === 'PUT' ? 'woocommerce'
      : url.hostname === 'amazon.example.test' && request.method === 'PATCH' ? 'amazon'
      : url.hostname === 'stall.example.test' && url.pathname.endsWith('/catalogue') ? 'stall'
      : url.hostname === 'shop.example.test' && (await request.clone().json()).query.includes('mutation PierStock') ? 'shopify' : null;
    const response = await edge.outbound(request);
    if (provider && lostProviders.delete(provider)) { await response.text(); throw new Error('Synthetic response loss after accepted absolute stock publication'); }
    return response;
  } });
  t.after(() => h.close()); edge.setState(h.state);
  const b = await basics(h);
  await h.command('item.save', { ...b.item, sku: 'CASE-BLUE', version: b.item.version });
  await receive(h, b, await buy(h, b, '100'), '100');
  const ruby = await h.command('item.save', { sku: 'RUBY', name: 'Ruby case', unit: 'each', packSize: '1' });
  const rb = { ...b, item: ruby }; await receive(h, rb, await buy(h, rb, '100'), '100');
  const woo = await h.command('channel.save', { name: 'Warehouse shop', provider: 'woocommerce', baseUrl: 'https://woo.example.test', warehouse: 'North', credentials: { consumerKey: 'synthetic-key', consumerSecret: 'synthetic-secret', webhookSecret: 'synthetic-hook-secret' } });
  await h.command('channel.save', { name: 'Shopify account', provider: 'shopify', baseUrl: 'https://shop.example.test', warehouse: 'North', credentials: { accessToken: 'synthetic-shop-token', locationId: 'gid://shopify/Location/1' } });
  await h.command('channel.save', { name: 'Amazon account', provider: 'amazon', baseUrl: 'https://amazon.example.test', warehouse: 'North', credentials: { sellerId: 'SELLER', marketplaceId: 'ATVPDKIKX0DER', accessToken: 'synthetic-amazon-token' } });
  await h.command('channel.save', { name: 'Stall shop', provider: 'stall', baseUrl: 'https://stall.example.test', warehouse: 'North', credentials: { accessToken: 'synthetic-stall-token' } });
  let s = await h.state();
  assert.equal(s.channels.filter(c => c.problem).length, 0, JSON.stringify(s.channels));
  assert.ok(s.channelListings.some(l => !l.itemId && l.sku === 'CASE-RED'));
  assert.ok(s.channelOrders.some(o => !o.orderId && o.problem));
  for (const listing of s.channelListings.filter(l => !l.itemId)) {
    await h.command('channel.match', { listingId: listing.id, version: listing.version, itemId: ruby.id });
  }
  s = await h.state();
  assert.ok(s.channelOrders.every(o => o.orderId), JSON.stringify(s.channelOrders));
  assert.ok(s.channelListings.every(l => !l.problem), JSON.stringify(s.channelListings));
  const hold = await h.command('channel.hold', { itemId: b.item.id, warehouse: 'North', quantity: '10', reason: 'FBA transfer plan 14' });
  assert.equal((await h.state()).positions.find(p => p.itemId === b.item.id).held, '10');
  const before = await h.state(), orderCount = before.orders.length;
  const beforeFree = before.positions.find(p => p.itemId === b.item.id).available;
  edge.extraOrders.push({ id: 902, number: '902', status: 'processing', currency: 'USD', billing: { first_name: 'Maya', last_name: 'Chen' }, refunds: [], line_items: [{ id: 9020, sku: 'CASE-BLUE', quantity: 3, price: 12.5 }] });
  const raw = JSON.stringify({ id: 902 }), signature = createHmac('sha256', 'synthetic-hook-secret').update(raw).digest('base64'), started = Date.now();
  const hook = () => fetch(`${h.origin}/api/pier/channels/${woo.id}/webhook`, { method: 'POST', headers: { 'x-wc-webhook-signature': signature, 'content-type': 'application/json' }, body: raw });
  assert.equal((await hook()).status, 200);
  s = await h.state();
  assert.equal(s.orders.length, orderCount + 1);
  const imported = s.channelOrders.find(o => o.externalId === '902');
  const order = s.orders.find(o => o.id === imported.orderId);
  assert.equal(order.channel, 'woocommerce'); assert.equal(order.warehouse, 'North');
  assert.equal(order.lines[0].reserved, '3');
  const expected = String(Number(beforeFree) - 3);
  assert.equal(s.positions.find(p => p.itemId === b.item.id).available, expected);
  for (const provider of ['stall','woocommerce','shopify','amazon']) {
    const sent = edge.publications.filter(p => p.provider === provider && p.at >= started && p.quantity === expected);
    assert.ok(sent.length, `${provider} accepts the net availability after this order`);
    assert.ok(sent[0].at - started < 60000, `${provider} receives stock within a minute`);
  }
  assert.equal((await hook()).status, 200); await h.command('channel.sync', {});
  const health = await (await h.request('/api/pier/integrations')).json();
  const connector = health.connectors.find(row => row.id === woo.id);
  assert.equal(connector.status, 'active');
  assert.ok(connector.lastSuccessfulSync);
  assert.ok(connector.scope.includes('North'));
  assert.ok(connector.effects.some(effect => effect.mapping.includes('902') && effect.mapping.includes(order.id)));
  assert.ok(connector.attempts.some(attempt => attempt.outcome === 'accepted'));
  assert.ok(!JSON.stringify(health).includes('synthetic-hook-secret'));
  assert.equal((await h.state()).orders.length, orderCount + 1, 'Webhook replay and reconciliation never reserve twice');
  assert.equal((await fetch(`${h.origin}/api/pier/channels/${woo.id}/webhook`, { method: 'POST', body: raw, headers: { 'x-wc-webhook-signature': 'invalid' } })).status, 401);
  // Stall's paid checkout already owns a native Pier reservation: linking must not duplicate it.
  const native = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '1' }] });
  edge.setStallOrder(native); await h.command('channel.sync', {});
  s = await h.state(); assert.equal(s.orders.length, orderCount + 2);
  assert.equal(s.channelOrders.find(o => o.externalId === 'stall-paid-one').orderId, native.id);
  // A reservation made without prices takes the price Stall charged, so its invoice can post.
  const linked = s.orders.find(o => o.id === native.id);
  assert.deepEqual([linked.pricingStatus, linked.lines[0].price, linked.channel], ['priced', '12.5', 'stall']);
  assert.equal(Number(linked.total), 12.5);
  // Postage and tax belong to the payment, never to the goods sold.
  assert.equal(linked.channelPayment.amount, '12.50');
  assert.deepEqual(linked.channelCharges, { goods: '15.00', discount: '2.50', downloads: '0.00', postage: '6.25', tax: '1.10', total: '19.85' });
  assert.equal(s.channels.find(c => c.provider === 'stall').problem, null);
  // A payment that does not match names its own order; the order behind it is still linked.
  const shopOrder = async (id, totalCents) => {
    const reserved = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '1' }] });
    edge.stallOrders.push({ id, currency: 'usd', customerEmail: 'buyer@example.test', totalCents, shippingCents: 625, payment: { intentId: `pi_${id}`, paidAt: reserved.createdAt }, reservation: { id: reserved.id }, lines: [{ sku: 'CASE-BLUE', quantity: 1, unitCents: 1250 }] });
    return reserved.id;
  };
  const disputed = await shopOrder('disputed', 2000), behind = await shopOrder('behind', 1875);
  // An order paid without a card, or in another currency, is linked without a card payment.
  const noCard = await shopOrder('no-card', 1875), abroad = await shopOrder('abroad', 1875);
  Object.assign(edge.stallOrders[2], { payment: undefined, manualPayment: { method: 'cash', amountCents: 1875, receivedOn: '2026-12-01', at: edge.stallOrders[2].payment.paidAt } }); edge.stallOrders[3].currency = 'aud';
  await h.command('channel.sync', {}); s = await h.state();
  const plain = id => { const o = s.orders.find(row => row.id === id); return [o.channelReference, o.pricingStatus, o.channelPayment, o.channelCharges?.total]; };
  assert.deepEqual([plain(noCard), plain(abroad)], [['no-card', 'priced', undefined, '18.75'], ['abroad', 'unpriced', undefined, undefined]]);
  const seen = id => s.channelOrders.find(o => o.externalId === id), pierOrders = s.orders.length;
  assert.equal(seen('disputed').orderId, null);
  assert.equal(seen('disputed').problem, "The customer paid USD 20.00, but this order's goods, postage and tax less its discount come to USD 18.75.");
  assert.equal(s.orders.find(o => o.id === disputed).pricingStatus, 'unpriced', 'A refused order changes nothing in Pier');
  assert.deepEqual([seen('behind').orderId, seen('behind').problem], [behind, null]);
  assert.equal(s.channels.find(c => c.provider === 'stall').problem, null);
  edge.stallOrders[0].totalCents = 1875; await h.command('channel.sync', {}); s = await h.state();
  assert.deepEqual([seen('disputed').orderId, seen('disputed').problem, s.orders.length], [disputed, null, pierOrders]);
  // Any other unpriced order is priced once from its order page; saved prices never change.
  const unpriced = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: ruby.id, quantity: '2' }] });
  const priced = await h.command('order.price', { orderId: unpriced.id, version: unpriced.version, lines: [{ orderLineId: unpriced.lines[0].id, price: '9.75' }] });
  assert.deepEqual([priced.pricingStatus, priced.lines[0].price], ['priced', '9.75']);
  assert.equal(Number(priced.total), 19.5);
  await h.command('order.price', { orderId: unpriced.id, version: priced.version, lines: [{ orderLineId: unpriced.lines[0].id, price: '1' }] }, { error: 'PRICED' });
  // A missed event is recovered by the same one-minute scheduled transport.
  edge.extraOrders.push({ id: 903, number: '903', status: 'processing', currency: 'USD', billing: { first_name: 'Ari', last_name: 'Rivera' }, refunds: [], line_items: [{ id: 9030, sku: 'CASE-BLUE', quantity: 1, price: 12.5 }] });
  const scheduled = await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(), cron: '* * * * *' });
  assert.equal(scheduled.outcome, 'ok');
  assert.equal((await h.state()).channelOrders.filter(o => o.externalId === '903' && o.orderId).length, 1);
  const free = (await h.state()).positions.find(p => p.itemId === b.item.id).available;
  const competing = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '100' }] });
  assert.equal(competing.lines[0].reserved, free, 'An ordinary order cannot consume the FBA hold');
  assert.equal((await h.state()).positions.find(p => p.itemId === b.item.id).held, '10');
  const beforeStale = (await h.state()).orders;
  assert.equal((await hook()).status, 200, 'an old signed notice reconciles canonical state');
  assert.deepEqual((await h.state()).orders, beforeStale, 'old notices never replace newer native order versions');
  for (const provider of ['woocommerce','shopify','amazon','stall']) lostProviders.add(provider);
  await h.command('channel.release', { holdId: hold.id, version: hold.version });
  s = await h.state();
  let interruptedHealth = await (await h.request('/api/pier/integrations')).json();
  for (const provider of ['woocommerce','shopify','amazon','stall']) {
    const connector = interruptedHealth.connectors.find(row => row.scope.startsWith(provider + ':'));
    assert.equal(connector.uncertain, 1, `${provider} exposes accepted publication without local confirmation`);
  }
  await h.restart();
  await h.command('channel.sync', {});
  interruptedHealth = await (await h.request('/api/pier/integrations')).json();
  for (const provider of ['woocommerce','shopify','amazon','stall']) {
    const connector = interruptedHealth.connectors.find(row => row.scope.startsWith(provider + ':'));
    assert.equal(connector.uncertain, 0, `${provider} safely confirms absolute availability after restart`);
    assert.ok(connector.attempts.some(row => row.operation === 'provider.channel.stock' && row.outcome === 'uncertain'));
    assert.ok(connector.attempts.some(row => row.operation === 'provider.channel.stock' && row.outcome === 'accepted'));
  }
  assert.deepEqual((await h.state()).orders, beforeStale);
  // Reading the shops between the request, the owner's yes and its application changes nothing the plan rests on.
  const moved = await h.command('proposal.prepare', { kind: 'reallocation', assumptions: 'One case for the waiting order', evidence: [imported.orderId, competing.id], plan: { fromOrderId: imported.orderId, toOrderId: competing.id, itemId: b.item.id, quantity: '1' } });
  for (const type of ['proposal.approve', 'proposal.execute']) { await h.command('channel.sync', {}); await h.command(type, { proposalId: moved.id, version: moved.version }); }
  await h.command('proposal.execute', { proposalId: moved.id, version: moved.version }, { error: 'STALE' });
  const reserved = (state, orderId) => state.reservations.filter(row => row.orderId === orderId).reduce((n, row) => n + BigInt(row.quantity), 0n);
  assert.deepEqual([imported.orderId, competing.id].map(id => reserved(s, id)), [3000000n, parse(free)]);
  s = await h.state();
  assert.deepEqual([imported.orderId, competing.id].map(id => reserved(s, id)), [2000000n, parse(free) + 1000000n]);

  s = await h.invariant();
  for (const position of s.positions) assert.ok(parse(position.available) >= 0n);
  const exported = await (await h.request('/api/pier/export')).text();
  assert.doesNotMatch(exported, /synthetic-(?:key|secret|hook-secret|shop-token|amazon-token|stall-token)/);
  const audited = await (await h.request('/api/pier/audit?itemId=' + b.item.id)).json();
  const stockOutcome = audited.find(event => event.type === 'provider.channel.stock' && event.phase === 'outcome' && event.outcome === 'accepted');
  assert.ok(stockOutcome);
  const stockAttempt = audited.find(event => event.attemptId === stockOutcome.attemptId && event.phase === 'attempt');
  assert.ok(stockAttempt);
  assert.equal(stockAttempt.direction, 'outbound');
  assert.ok(stockAttempt.sourceVersions.some(source => source.kind === 'channelListings'));
  assert.ok(stockAttempt.externalIds.length);
  const connectorEvents = await (await h.request('/api/pier/audit?connectorId=' + stockAttempt.connectorId)).json();
  assert.ok(connectorEvents.some(event => event.id === stockAttempt.id));
  await h.restartWithFreshSigningKey();
  assert.deepEqual(await (await h.request('/api/pier/audit?itemId=' + b.item.id)).json(), audited);
  const afterRestart = await (await h.request('/api/pier/export')).json();
  assert.deepEqual(afterRestart.auditEvents.find(event => event.id === stockOutcome.id), stockOutcome);
  const cipher = await (await h.mf.getD1Database('DB')).prepare('SELECT secret FROM pier_channel_secrets LIMIT 1').first();
  assert.ok(cipher.secret); assert.doesNotMatch(cipher.secret, /synthetic/);
  const currentWoo = (await h.state()).channels.find(row => row.id === woo.id);
  await h.command('channel.save', { ...currentWoo, enabled: false });
  await h.restart();
  const afterRevoke = edge.publications.length;
  assert.equal((await hook()).status,404);
  await h.command('channel.sync', {});
  assert.equal(edge.publications.length, afterRevoke);
  assert.equal((await h.state()).orders.length, s.orders.length);
  const paused = (await (await h.request('/api/pier/integrations')).json()).connectors.find(row => row.id === woo.id);
  assert.equal(paused.status, 'paused');

  // Stall's credential runs out: the owner reads what happened and where to go, and a new one resumes the shop.
  const stall = async accessToken => {
    const { id, version, name, baseUrl } = (await h.state()).channels.find(row => row.provider === 'stall');
    if (accessToken) await h.command('channel.save', { id, version, name, provider: 'stall', baseUrl, warehouse: 'North', credentials: { accessToken } });
    await h.command('channel.sync', {});
    return (await h.state()).channels.find(row => row.id === id).problem;
  };
  assert.equal(await stall('synthetic-stall-token'), null);
  edge.endStallCredential('synthetic-stall-token');
  assert.match(await stall(), /^Orders and listings were not read\. Stall did not accept this connection's credential: it ran out.*Replace credentials here\. Pier tries again every minute\.$/);
  assert.equal(await stall('synthetic-stall-renewed'), null);

  // Isolate waiting and linked reservations from the other shops' orders and exports.
  await verifyStallReservationPrivacy(t);
});

test('an owner chooses Shopify locations read from the platform without saving credentials in command history', async t => {
  let calls = 0, authorizations = 0, rejectAuthorization = false;
  let expectedToken = 'synthetic-location-secret';
  const h = await installation({ async outboundService(request) {
    calls++;
    const url = new URL(request.url);
    assert.equal(url.hostname, 'harbor.myshopify.com');
    if (url.pathname === '/admin/oauth/access_token') {
      authorizations++;
      assert.equal(request.method, 'POST');
      const form = new URLSearchParams(await request.text());
      assert.equal(form.get('grant_type'), 'client_credentials');
      assert.equal(form.get('client_id'), 'synthetic-location-client');
      assert.equal(form.get('client_secret'), 'synthetic-location-client-secret');
      if (rejectAuthorization) return Response.json({ error: 'invalid_client' }, { status: 401 });
      return Response.json({ access_token: 'synthetic-exchanged-location-token', expires_in: 86399 });
    }
    assert.equal(request.headers.get('x-shopify-access-token'), expectedToken);
    const body = await request.json();
    if (body.query.includes('query PierListings')) return Response.json({ data: { productVariants: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    if (body.query.includes('query PierOrders')) return Response.json({ data: { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    const second = body.variables.after === 'next-location';
    return Response.json({ data: { locations: { nodes: [{ id: `gid://shopify/Location/${second ? '2' : '1'}`, name: second ? 'Newark warehouse' : 'Reno warehouse' }], pageInfo: { hasNextPage: !second, endCursor: second ? null : 'next-location' } } } });
  } }); t.after(() => h.close());
  const result = await h.command('channel.shopifyLocations', { baseUrl: 'https://harbor.myshopify.com', accessToken: 'synthetic-location-secret' });
  assert.deepEqual(result.locations.map(l => l.name), ['Reno warehouse', 'Newark warehouse']);
  assert.equal(calls, 2);
  assert.equal(authorizations, 0, 'existing legacy tokens do not perform a client credentials exchange');
  const app = { baseUrl: 'https://harbor.myshopify.com', authMode: 'clientCredentials', clientId: 'synthetic-location-client', clientSecret: 'synthetic-location-client-secret' };
  expectedToken = 'synthetic-exchanged-location-token';
  const renewed = await h.command('channel.shopifyLocations', app);
  assert.deepEqual(renewed, result);
  assert.equal(authorizations, 1, 'both location pages share one exchanged token');
  assert.equal(calls, 5);
  rejectAuthorization = true;
  await h.command('channel.shopifyLocations', app, { error: 'CHANNEL_SETUP' });
  assert.equal(authorizations, 2);
  assert.equal(calls, 6, 'a refused exchange makes no GraphQL call or alternate authorization attempt');
  await h.command('channel.shopifyLocations', { baseUrl: 'https://unrelated.example.test', accessToken: 'synthetic-location-secret' }, { error: 'CHANNEL_SETUP' });
  await h.command('channel.shopifyLocations', { ...app, baseUrl: 'https://unrelated.example.test' }, { error: 'CHANNEL_SETUP' });
  assert.equal(calls, 6, 'an invalid platform address is refused before a network request');
  await h.command('channel.shopifyLocations', { baseUrl: 'https://harbor.myshopify.com', accessToken: 'synthetic-location-secret' }, { as: '', error: 'AUTH' });
  await h.command('channel.shopifyLocations', app, { as: '', error: 'AUTH' });
  assert.equal(calls, 6);
  const exported = await (await h.request('/api/pier/export')).text();
  for (const secret of ['synthetic-location-secret', app.clientId, app.clientSecret, expectedToken]) {
    assert.ok(!exported.includes(secret), 'setup credentials and exchanged tokens stay outside business export');
    assert.ok(!JSON.stringify(renewed).includes(secret), 'the location reply contains no credentials or token');
  }
  const secrets = await h.db.prepare('SELECT COUNT(*) AS n FROM pier_channel_secrets').first();
  assert.equal(secrets.n, 0, 'a setup lookup does not persist even an encrypted exchanged token');
  const commands = await h.db.prepare("SELECT COUNT(*) AS n FROM pier_commands WHERE result LIKE '%Newark warehouse%'").first();
  assert.equal(commands.n, 0, 'a setup lookup is read-only');
  // Save the owner's renewable credentials, then prove two real sync runs each
  // exchange once across their concurrent reads without persisting the token.
  rejectAuthorization = false;
  await basics(h);
  const saved = await h.command('channel.save', { name: 'Own Shopify store', provider: 'shopify', baseUrl: app.baseUrl, warehouse: 'North', enabled: false, credentials: { authMode: app.authMode, clientId: app.clientId, clientSecret: app.clientSecret, locationId: result.locations[0].id } });
  const cipherBefore = await h.db.prepare('SELECT secret FROM pier_channel_secrets WHERE channel_id=?').bind(saved.id).first();
  await h.command('channel.save', { ...saved, enabled: true });
  assert.equal(authorizations, 3, 'saved client credentials authorize concurrent listing and order reads once');
  const sync = await h.command('channel.sync', {});
  assert.ok(sync.channels.every(channel => !channel.problem));
  assert.equal(authorizations, 4, 'a later sync obtains fresh authorization without an owner replacing a token');
  const cipherAfter = await h.db.prepare('SELECT secret FROM pier_channel_secrets WHERE channel_id=?').bind(saved.id).first();
  assert.equal(cipherAfter.secret, cipherBefore.secret, 'authorization never persists an exchanged token over the saved client credentials');
  const savedExport = await (await h.request('/api/pier/export')).text();
  for (const secret of [app.clientId, app.clientSecret, expectedToken]) assert.ok(!savedExport.includes(secret));
});

test('channel shortage diagnosis retains failed publication evidence and owner resync preserves reservations', async t => {
  const edge = locationEdge(), h = await installation({ outboundService: request => edge.outbound(request) });
  t.after(() => h.close());
  const north = 'gid://shopify/Location/1', south = 'gid://shopify/Location/2';
  const variant = { id: 'gid://shopify/ProductVariant/2' }, inventoryItem = { id: 'gid://shopify/InventoryItem/2' };
  edge.variants.push({ ...edge.variants[0], ...variant, inventoryItem, title: 'Second variant with the same SKU' });
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '10'), '10');
  await receive(h, { ...b, source: b.destination }, await buy(h, b, '2'), '2');
  let channel = await h.command('channel.save', { name: 'Shopify inventory', provider: 'shopify', baseUrl: 'https://shop.example.test', warehouse: 'North', enabled: false,
    credentials: { accessToken: 'synthetic-inventory', locationId: north } });
  let rule = await h.command('routing.save', { source: `channel:${channel.id}`, mode: 'channel-location', shortage: 'hold',
    locations: { [north]: ['North'], [south]: ['South'] } });
  rule = await h.command('routing.preview', { ruleId: rule.id, version: rule.version });
  await h.command('routing.activate', { ruleId: rule.id, version: rule.version });
  channel = await h.command('channel.save', { ...channel, enabled: true });
  const listing = (await h.state()).channelListings.find(row => row.channelId === channel.id && row.externalId === variant.id);
  const accepted = listing.publicationLocations.find(row => row.locationId === north).publication;
  assert.equal(accepted.quantity, '10');
  assert.equal(edge.inventory.get(south), 2);

  edge.reject.add(north);
  const competing = await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '8' }] });
  const failed = (await h.state()).channelListings.find(row => row.id === listing.id).publicationLocations.find(row => row.locationId === north).publication;
  assert.equal(failed.status, 'uncertain');
  assert.equal(failed.quantity, '2');
  assert.equal(edge.inventory.get(north), 10);
  const page = nodes => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const addOrder = (id, name, location, quantities, exact = true) => edge.orders.push({
    id: `gid://shopify/Order/${id}`, name, closed: false, cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
    currencyCode: 'USD', customer: { displayName: 'Test buyer' },
    fulfillmentOrders: page([{ assignedLocation: { location: { id: location } } }]),
    lineItems: page(quantities.map((quantity, index) => ({ id: `gid://shopify/LineItem/${id * 10 + index}`, sku: 'BOLT', variant: exact ? variant : null,
      requiresShipping: true, unfulfilledQuantity: quantity, originalUnitPriceSet: { shopMoney: { amount: '2', currencyCode: 'USD' } } }))),
  });
  addOrder(301, 'Stale order', north, [1, 3]);
  addOrder(302, 'Ordinary shortage', south, [3]);
  addOrder(304, 'Ambiguous listing', north, [1], false);
  await h.command('channel.sync', {});
  const before = await h.state();
  const unlinked = before.channelOrders.find(row => row.reference === 'Ambiguous listing');
  assert.equal(unlinked.orderId, null);
  assert.match(unlinked.problem, /unambiguous listing/);
  const staleOrder = before.channelOrders.find(row => row.reference === 'Stale order');
  const [stale] = staleOrder.diagnoses;
  const [ordinary] = before.channelOrders.find(row => row.reference === 'Ordinary shortage').diagnoses;
  assert.equal(stale.cause, 'stale-availability');
  assert.deepEqual(stale.mapping, { listingId: listing.id, externalId: listing.externalId, sku: 'BOLT', matchedBy: 'SKU' });
  assert.deepEqual([stale.requested, stale.reserved, stale.backorder], ['3', '1', '2']);
  assert.deepEqual([stale.intake.accepted.id, stale.intake.accepted.quantity, stale.intake.target.quantity, stale.intake.updateProblem.id], [accepted.id, '10', '2', failed.id]);
  assert.deepEqual(stale.reservations.map(row => [row.id, row.quantity]), before.reservations.filter(row => row.orderLineId === stale.orderLineId).map(row => [row.id, '1']));
  assert.deepEqual(stale.competingReservations.map(row => [row.orderId, row.quantity]), [[competing.id, '8']]);
  assert.equal(stale.current.target.quantity, '0');
  assert.equal(ordinary.cause, 'stock-shortage');
  assert.equal(ordinary.intake.accepted.quantity, ordinary.intake.target.quantity);
  assert.equal(ordinary.resync, null);
  assert.deepEqual([stale.resync.listingId, stale.resync.locationId, stale.resync.quantity], [listing.id, north, '0']);

  const { channelOrderId, orderLineId, reviewKey } = stale.resync;
  const approval = { channelOrderId, orderLineId, reviewKey };
  const calls = edge.mutations.length;
  const viewer = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(viewer.status, 303);
  const memberCookie = viewer.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const memberState = await (await h.request('/api/pier/state', { as: memberCookie })).json();
  assert.deepEqual(memberState.channelOrders, []);
  await h.command('channel.resync', approval, { as: memberCookie, error: 'FORBIDDEN' });
  await h.command('channel.resync', { ...approval, reviewKey: 'old evidence' }, { error: 'CHANNEL_REVIEW' });
  assert.equal(edge.mutations.length, calls);

  addOrder(303, 'Unread remote order', south, [1]);
  edge.reject.delete(north);
  edge.afterRead = async location => {
    assert.equal(location, north);
    const native = before.orders.find(row => row.id === staleOrder.orderId);
    await h.command('order.reserve', { orderId: native.id, version: native.version });
  };
  const raced = await h.command('channel.resync', approval);
  assert.equal(raced.reviewChanged, true);
  assert.equal(edge.mutations.length, calls, 'a changed order version during readback prevents a provider write');
  const beforeRepair = await h.state();
  const reviewed = beforeRepair.channelOrders.find(row => row.id === staleOrder.id).diagnoses[0].resync;
  assert.notEqual(reviewed.reviewKey, reviewKey);
  const freshApproval = { channelOrderId, orderLineId, reviewKey: reviewed.reviewKey };
  const commandId = 'channel-oversell-resync-test';
  const repaired = await h.command('channel.resync', freshApproval, { commandId });
  assert.equal(repaired.channels[0].published, 1);
  assert.deepEqual(edge.mutations.slice(calls).map(row => [row.inventoryItemId, row.locationId, row.quantity]), [[inventoryItem.id, north, 0]]);
  const after = await h.state();
  for (const kind of ['orders', 'reservations', 'movements', 'shipments', 'channelHolds']) assert.deepEqual(after[kind], beforeRepair[kind], kind);
  assert.equal(after.channelOrders.length, before.channelOrders.length, 'a listing resync does not ingest orders');
  const [diagnosed] = after.channelOrders.find(row => row.id === staleOrder.id).diagnoses;
  assert.equal(diagnosed.cause, 'stale-availability');
  assert.deepEqual(diagnosed.intake, stale.intake);
  assert.equal(diagnosed.current.accepted.quantity, '0');
  assert.equal(diagnosed.resync, null);
  assert.deepEqual(await h.command('channel.resync', freshApproval, { commandId }), repaired);
  assert.equal(edge.mutations.length, calls + 1);
  await h.command('channel.resync', approval, { error: 'CHANNEL_REVIEW' });
  await h.restart();
  assert.deepEqual(await h.command('channel.resync', freshApproval, { commandId }), repaired);
  assert.deepEqual((await h.state()).channelOrders.find(row => row.id === staleOrder.id).diagnoses, [diagnosed]);
  const exported = await (await h.request('/api/pier/export')).json();
  assert.deepEqual(exported.channelOrders.find(row => row.id === staleOrder.id).stockAtIntake, staleOrder.stockAtIntake);
  const audit = await (await h.request(`/api/pier/audit?connectorId=${channel.id}`)).json();
  assert.ok(audit.some(event => event.commandId === commandId && event.outcome === 'accepted' && event.approval?.documentId === staleOrder.id));
});

test('WooCommerce resync reads back a lost reply without repeating the listing update', async t => {
  const edge = channelEdge();
  let mode = 'normal';
  const h = await installation({ outboundService: async request => {
    const publishing = request.method === 'PUT' && new URL(request.url).pathname.endsWith('/products/101');
    if (publishing && mode === 'reject') return Response.json({ code: 'woocommerce_rest_cannot_edit', message: 'Synthetic refusal' }, { status: 403 });
    const response = await edge.outbound(request);
    if (publishing && mode === 'lose') { await response.text(); throw new Error('Synthetic lost response after stock update'); }
    return response;
  } });
  t.after(() => h.close());
  const b = await basics(h);
  await h.command('item.save', { ...b.item, sku: 'CASE-BLUE', version: b.item.version });
  await receive(h, b, await buy(h, b, '30'), '30');
  const channel = await h.command('channel.save', { name: 'WooCommerce stock', provider: 'woocommerce', baseUrl: 'https://woo.example.test', warehouse: 'North',
    credentials: { consumerKey: 'synthetic-woo-key', consumerSecret: 'synthetic-woo-secret' } });
  const listing = (await h.state()).channelListings.find(row => row.channelId === channel.id && row.externalId === '101');
  assert.ok(Number(listing.publishedQuantity) > 4);
  mode = 'reject';
  await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: String(Number(listing.publishedQuantity) - 2) }] });
  edge.extraOrders.push({ id: 904, number: 'Woo shortage', status: 'processing', currency: 'USD', billing: { first_name: 'Test', last_name: 'Buyer' },
    refunds: [], line_items: [{ id: 9040, product_id: 101, variation_id: 0, sku: 'CASE-BLUE', quantity: 4, price: 12.5 }] });
  await h.command('channel.sync', {});
  const before = await h.state();
  const [diagnosis] = before.channelOrders.find(row => row.reference === 'Woo shortage').diagnoses;
  assert.equal(diagnosis.cause, 'stale-availability');
  assert.deepEqual([diagnosis.resync.listingId, diagnosis.resync.quantity], [listing.id, '0']);
  const { channelOrderId, orderLineId, reviewKey } = diagnosis.resync;
  const commandId = 'woo-resync-lost-response';
  const writes = edge.publications.length;
  mode = 'lose';
  const interrupted = await h.command('channel.resync', { channelOrderId, orderLineId, reviewKey }, { commandId });
  assert.equal(interrupted.channels[0].published, 0);
  assert.equal(edge.publications.length, writes + 1);
  await h.restart();
  const recovered = await h.command('channel.resync', { channelOrderId, orderLineId, reviewKey }, { commandId });
  assert.equal(recovered.channels[0].published, 1);
  assert.equal(edge.publications.length, writes + 1, 'the approved replay confirms provider stock by readback');
  const after = await h.state();
  assert.equal(after.channelListings.find(row => row.id === listing.id).publishedQuantity, '0');
  for (const kind of ['orders', 'reservations', 'movements', 'channelHolds']) assert.deepEqual(after[kind], before[kind], kind);
});

test('Shopify shortages with multiple assigned locations do not offer a default-location resync', async t => {
  const edge = locationEdge(), h = await installation({ outboundService: request => edge.outbound(request) });
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '10'), '10');
  const north = 'gid://shopify/Location/1', south = 'gid://shopify/Location/2';
  await h.command('channel.save', { name: 'Shopify stock', provider: 'shopify', baseUrl: 'https://shop.example.test', warehouse: 'North',
    credentials: { accessToken: 'synthetic-shop', locationId: north } });
  edge.reject.add(north);
  await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '8' }] });
  const page = nodes => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  edge.orders.push({ id: 'gid://shopify/Order/305', name: 'Split remote fulfillment', closed: false, cancelledAt: null,
    displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', currencyCode: 'USD', customer: { displayName: 'Test buyer' },
    fulfillmentOrders: page([north, south].map(id => ({ assignedLocation: { location: { id } } }))),
    lineItems: page([{ id: 'gid://shopify/LineItem/305', sku: 'BOLT', variant: { id: edge.variants[0].id }, requiresShipping: true,
      unfulfilledQuantity: 4, originalUnitPriceSet: { shopMoney: { amount: '2', currencyCode: 'USD' } } }]) });
  await h.command('channel.sync', {});
  const [diagnosis] = (await h.state()).channelOrders.find(row => row.reference === 'Split remote fulfillment').diagnoses;
  assert.deepEqual([diagnosis.cause, diagnosis.reserved, diagnosis.backorder], ['unconfirmed', '2', '2']);
  assert.equal(diagnosis.mapping.externalId, edge.variants[0].id);
  assert.equal(diagnosis.resync, null);
});

test('owner routing versions choose zones, shortage policy, reroute and net channel publication without FBA stock', async t=>{
  const remote=[],publications=[];
  const page=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});
  const h=await installation({outboundService:async request=>{
    const body=await request.json(),q=body.query;
    if(q.includes('query PierListings'))return Response.json({data:{productVariants:page([{id:'gid://shopify/ProductVariant/1',sku:'BOLT',title:'Default',product:{title:'Bolt'},inventoryItem:{id:'gid://shopify/InventoryItem/1'}}])}});
    if(q.includes('query PierOrders'))return Response.json({data:{orders:page(remote)}});
    if(q.includes('query PierInventory'))return Response.json({data:{inventoryItem:{inventoryLevel:{quantities:[{name:'available',quantity:0}]}}}});
    if(q.includes('mutation PierStock')){const quantity=body.variables.input.quantities[0].quantity;publications.push(quantity);return Response.json({data:{inventorySetQuantities:{inventoryAdjustmentGroup:{changes:[{name:'available',quantityAfterChange:quantity}]},userErrors:[]}}});}
    throw new Error('Unexpected synthetic-pier Shopify request');
  }});t.after(()=>h.close());const b=await basics(h);
  const east=await h.command('location.save',{name:'synthetic-pier-East',warehouse:'East',kind:'bin'}),west=await h.command('location.save',{name:'synthetic-pier-West',warehouse:'West',kind:'bin'}),fba=await h.command('location.save',{name:'synthetic-pier-FBA',warehouse:'FBA',kind:'bin'});
  const po=await buy(h,b,'100');for(const [bin,quantity]of[[east,'20'],[west,'12'],[fba,'50']])await h.command('receipt.create',{poId:po.id,supplierReference:'synthetic-pier-1',lines:[{poLineId:po.lines[0].id,locationId:bin.id,quantity,cost:'1'}]});
  const channel=await h.command('channel.save',{name:'Shopify routing',provider:'shopify',baseUrl:'https://shop.example.test',warehouse:'East',buffer:'1',credentials:{accessToken:'synthetic-pier-1',locationId:'gid://shopify/Location/1'}});
  const zones=[{name:'West coast',zipPrefixes:Array.from({length:62},(_,i)=>String(i+900)),states:['WA','OR','NV','AZ'],countries:[],eligible:['West','East']}];
  const activate=async(source,shortage='hold',changes={})=>{let rule=await h.command('routing.save',{source,mode:'rules',shortage,zones,defaultEligible:['East','West'],...changes});await h.command('routing.activate',{ruleId:rule.id,version:rule.version},{error:'ROUTING_REVIEW'});rule=await h.command('routing.preview',{ruleId:rule.id,version:rule.version});return h.command('routing.activate',{ruleId:rule.id,version:rule.version});};
  await activate(`channel:${channel.id}`);
  const add=(id,zip,state,quantity=1)=>remote.push({id:`gid://shopify/Order/${id}`,name:`synthetic-pier-${id}`,closed:false,cancelledAt:null,displayFinancialStatus:'PAID',displayFulfillmentStatus:'UNFULFILLED',currencyCode:'USD',customer:{displayName:'Routing customer'},shippingAddress:{address1:'40 Pier Road',provinceCode:state,zip,countryCodeV2:'US'},fulfillmentOrders:page([{assignedLocation:{location:{id:'gid://shopify/Location/1'}}}]),lineItems:page([{id:`gid://shopify/LineItem/${id}`,sku:'BOLT',requiresShipping:true,unfulfilledQuantity:quantity,originalUnitPriceSet:{shopMoney:{amount:'2',currencyCode:'USD'}}}])});
  add(1,'94107','CA');add(2,'10001','NY');await h.command('channel.sync',{});
  let s=await h.state(),shop=s.orders.filter(o=>o.channelId===channel.id);assert.deepEqual(['synthetic-pier-1','synthetic-pier-2'].map(reference=>shop.find(o=>o.channelReference===reference).warehouse),['West','East']);assert.equal(shop.find(o=>o.channelReference==='synthetic-pier-1').routing.zone,'West coast');assert.equal(shop[0].channelLocation,'gid://shopify/Location/1');
  assert.equal(s.channelListings.find(l=>l.channelId===channel.id).available,'29');assert.equal(publications.at(-1),29);
  const healthScope = (await (await h.request('/api/pier/integrations')).json()).connectors.find(row => row.id === channel.id).scope;
  assert.ok(healthScope.includes('East')); assert.ok(healthScope.includes('West')); assert.ok(!healthScope.includes('FBA'));
  await h.command('routing.save',{source:'manual',mode:'rules',shortage:'hold',zones:[...zones,{...zones[0],name:'Overlapping zone'}],defaultEligible:[]},{error:'ROUTING_OVERLAP'});
  // Drain West to exactly two, while East retains at least ten.
  await activate('manual');const drain=await h.command('order.create',{customerId:b.customer.id,shipTo:{postalCode:'94107',country:'US'},lines:[{itemId:b.item.id,quantity:'9'}]});
  const source = `channel:${channel.id}`;
  const allocations = (state, orderId) => state.reservations.filter(r => r.orderId === orderId)
    .map(r => [state.locations.find(l => l.id === r.locationId).warehouse, r.quantity]).sort();
  const channelOrder = async (id, minimumEast = '10') => {
    const before = await h.state();
    assert.equal(before.positions.find(p => p.locationId === west.id).available, '2');
    assert.ok(parse(before.positions.find(p => p.locationId === east.id).available) >= parse(minimumEast));
    add(id, '94107', 'CA', 5);
    await h.command('channel.sync', {});
    const state = await h.invariant();
    const order = state.orders.find(o => o.channelId === channel.id && o.channelReference === `synthetic-pier-${id}`);
    assert.ok(order, 'Shopify transport creates the native order');
    assert.equal(order.channel, 'shopify');
    assert.equal(order.routing.source, source);
    assert.equal(order.routing.zone, 'West coast');
    assert.equal(order.routing.revision, state.routingRules.filter(r => r.source === source && r.activeAt).at(-1).revision);
    assert.equal(order.lines[0].quantity, '5');
    assert.ok(state.reservations.every(r => r.locationId !== fba.id));
    assert.equal(state.positions.find(p => p.locationId === fba.id).quantity, '50');
    return order;
  };
  let incoming = await channelOrder(3);
  assert.deepEqual([incoming.warehouse, incoming.lines[0].reserved, incoming.lines[0].backorder], ['West', '2', '3']);
  assert.deepEqual(allocations(await h.state(), incoming.id), [['West', '2000000']]);
  await h.command('order.cancel', { orderId: incoming.id, reason: 'End Shopify hold proof' });
  await activate(source, 'next');
  incoming = await channelOrder(4);
  assert.deepEqual([incoming.warehouse, incoming.lines[0].reserved, incoming.lines[0].backorder], ['East', '5', '0']);
  assert.deepEqual(allocations(await h.state(), incoming.id), [['East', '5000000']]);
  await h.command('order.cancel', { orderId: incoming.id, reason: 'End Shopify next proof' });
  assert.equal((await h.state()).positions.find(p => p.locationId === east.id).available, '19');
  const eastDrain = await h.command('order.create', { customerId: b.customer.id, shipTo: { postalCode: '10001', state: 'NY', country: 'US' }, lines: [{ itemId: b.item.id, quantity: '16' }] });
  assert.equal((await h.state()).positions.find(p => p.locationId === east.id).available, '3');
  incoming = await channelOrder(8, '3');
  assert.deepEqual([incoming.warehouse, incoming.lines[0].reserved, incoming.lines[0].backorder], ['West', '2', '3']);
  assert.deepEqual(allocations(await h.state(), incoming.id), [['West', '2000000']], 'next-eligible never splits when only combined warehouse stock can fill');
  assert.equal((await h.state()).positions.find(p => p.locationId === east.id).available, '3');
  await h.command('order.cancel', { orderId: incoming.id, reason: 'End no-full-warehouse fallback proof' });
  await h.command('order.cancel', { orderId: eastDrain.id, reason: 'Release independent East demand' });
  await activate(source, 'split');
  incoming = await channelOrder(5);
  let shopCustomer = (await h.state()).parties.find(p => p.id === incoming.customerId);
  assert.equal(shopCustomer.allowSplit, undefined, 'an imported customer has no implied split permission');
  assert.deepEqual([incoming.warehouse, incoming.lines[0].reserved, incoming.lines[0].backorder], ['East', '5', '0']);
  assert.deepEqual(allocations(await h.state(), incoming.id), [['East', '5000000']]);
  await h.command('order.cancel', { orderId: incoming.id, reason: 'End missing split permission proof' });
  shopCustomer = await h.command('customer.splitPolicy', { customerId: shopCustomer.id, version: shopCustomer.version, allowSplit: false, reason: 'Customer requires one warehouse' });
  incoming = await channelOrder(6);
  assert.deepEqual([incoming.warehouse, incoming.lines[0].reserved, incoming.lines[0].backorder], ['East', '5', '0']);
  assert.deepEqual(allocations(await h.state(), incoming.id), [['East', '5000000']]);
  await h.command('order.cancel', { orderId: incoming.id, reason: 'End denied split permission proof' });
  await h.command('customer.splitPolicy', { customerId: shopCustomer.id, version: shopCustomer.version, allowSplit: true, reason: 'Customer explicitly permits separate warehouse shipments' });
  incoming = await channelOrder(7);
  assert.deepEqual([incoming.warehouse, incoming.lines[0].reserved, incoming.lines[0].backorder], ['West', '5', '0']);
  assert.deepEqual(allocations(await h.state(), incoming.id), [['East', '3000000'], ['West', '2000000']]);
  const sourceShipments = [];
  for (const [warehouse, quantity] of [['West', '2'], ['East', '3']]) {
    sourceShipments.push(await h.command('dispatch.create', { orderId: incoming.id, warehouse, shipmentReference: `synthetic-pier-Shopify-${warehouse}`, lines: [{ orderLineId: incoming.lines[0].id, quantity }] }));
  }
  const exportedSplit = await (await h.request('/api/pier/export')).json();
  assert.deepEqual(exportedSplit.shipments.filter(row => row.orderId === incoming.id).map(row => [row.warehouse, row.lines[0].quantity]).sort(), [['East', '3'], ['West', '2']]);
  for (const shipment of sourceShipments) {
    assert.equal(shipment.orderId, incoming.id);
    assert.equal(shipment.lines[0].orderLineId, incoming.lines[0].id);
    const movement = exportedSplit.movements.filter(m => m.documentId === shipment.id);
    assert.deepEqual(movement.map(m => [m.locationId, m.quantity]), [[shipment.warehouse === 'West' ? west.id : east.id, shipment.warehouse === 'West' ? '-2000000' : '-3000000']]);
  }
  const afterDispatch = await h.state();
  await h.restart();
  await h.command('channel.sync', {});
  const afterReplay = await h.state();
  assert.deepEqual(afterReplay.shipments, afterDispatch.shipments);
  assert.deepEqual(afterReplay.movements, afterDispatch.movements);
  assert.deepEqual(afterReplay.reservations, afterDispatch.reservations);
  assert.equal(afterReplay.orders.filter(o => o.channelReference === 'synthetic-pier-7').length, 1);
  // Restore the independently consumed quantities for the retained manual baseline.
  for (const [location, quantity] of [[west, '2'], [east, '3']]) await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-source-replenishment', lines: [{ poLineId: po.lines[0].id, locationId: location.id, quantity, cost: '1' }] });
  const order=async()=>h.command('order.create',{customerId:b.customer.id,shipTo:{postalCode:'94107',state:'CA',country:'US'},lines:[{itemId:b.item.id,quantity:'5',price:'2'}]});
  let held=await order();assert.deepEqual([held.warehouse,held.lines[0].reserved,held.lines[0].backorder],['West','2','3']);await h.command('order.cancel',{orderId:held.id,reason:'End hold policy proof'});
  await activate('manual','next');let next=await order();assert.deepEqual([next.warehouse,next.lines[0].reserved],['East','5']);await h.command('order.cancel',{orderId:next.id,reason:'End next policy proof'});
  await activate('manual','split');let split=await order();s=await h.state();let own=s.reservations.filter(r=>r.orderId===split.id);assert.deepEqual(own.map(r=>[s.locations.find(l=>l.id===r.locationId).warehouse,r.quantity]).sort(),[['East','3000000'],['West','2000000']]);
  await h.command('dispatch.create',{orderId:split.id,shipmentReference:'synthetic-pier-split-1',lines:[{orderLineId:split.lines[0].id,quantity:'5'}]},{error:'SHIPMENT_WAREHOUSE'});
  const a=await h.command('dispatch.create',{orderId:split.id,warehouse:'West',shipmentReference:'synthetic-pier-split-1',lines:[{orderLineId:split.lines[0].id,quantity:'2'}]}),z=await h.command('dispatch.create',{orderId:split.id,warehouse:'East',shipmentReference:'synthetic-pier-split-2',lines:[{orderLineId:split.lines[0].id,quantity:'3'}]});assert.deepEqual([a.warehouse,z.warehouse],['West','East']);
  const customer=(await h.state()).parties.find(p=>p.id===b.customer.id);await h.command('customer.splitPolicy',{customerId:customer.id,version:customer.version,allowSplit:false,reason:'Whole shipments only'});
  next=await order();assert.equal(next.warehouse,'East');await h.command('order.cancel',{orderId:next.id,reason:'End no-split proof'});
  await h.command('receipt.create',{poId:po.id,supplierReference:'synthetic-pier-reroute-stock',lines:[{poLineId:po.lines[0].id,locationId:west.id,quantity:'1',cost:'1'}]});
  await activate('manual','hold');const rerouted=await h.command('order.create',{customerId:b.customer.id,shipTo:{state:'OR',country:'US'},lines:[{itemId:b.item.id,quantity:'1'}]});
  const business = async () => {
    const state = await h.state(), exported = await (await h.request('/api/pier/export')).json();
    return { version: state.version, positions: state.positions, movements: state.movements,
      orders: state.orders, reservations: state.reservations, shipments: state.shipments,
      waves: state.waves, commands: exported.commands };
  };
  const refuseReroute = async (payload, error, options = {}) => {
    const before = await business();
    await h.command('order.reroute', payload, { ...options, error });
    assert.deepEqual(await business(), before, `${error} preserves business effects and successful results`);
  };
  await refuseReroute({orderId:rerouted.id,version:rerouted.version,warehouse:'FBA',reason:'Forbidden destination'},'ROUTING_INELIGIBLE');
  const oldAllocations = allocations(await h.state(), rerouted.id);
  assert.deepEqual(oldAllocations, [['West', '1000000']]);
  const changed=await h.command('order.reroute',{orderId:rerouted.id,version:rerouted.version,warehouse:'East',reason:'Reviewed delivery change'});assert.equal(changed.routingHistory[0].before.warehouse,'West');assert.equal(changed.warehouse,'East');
  assert.deepEqual(allocations(await h.state(), rerouted.id), [['East', '1000000']]);
  await refuseReroute({ orderId: changed.id, version: rerouted.version, warehouse: 'West', reason: 'Stale reroute' }, 'STALE');
  const audit = (await (await h.request('/api/pier/audit?documentId=' + changed.id)).json()).find(event => event.type === 'order.reroute');
  assert.ok(audit);
  assert.equal(audit.actorId, (await h.state()).actor.id);
  assert.equal(audit.authority.role, 'owner');
  assert.equal(audit.reason, 'Reviewed delivery change');
  const orderChange = audit.changes.find(change => change.kind === 'orders' && change.id === changed.id);
  assert.deepEqual([orderChange.before.warehouse, orderChange.after.warehouse], ['West', 'East']);
  assert.deepEqual(audit.changes.filter(change => change.kind === 'reservations' && change.before).map(change => [change.before.locationId, change.before.quantity]), [[west.id, '1000000']]);
  assert.deepEqual(audit.changes.filter(change => change.kind === 'reservations' && change.after).map(change => [change.after.locationId, change.after.quantity]), [[east.id, '1000000']]);
  assert.ok(audit.changes.filter(change => change.kind === 'reservations').every(change => (change.before ?? change.after).orderId === changed.id), 'allocation audit retains the source order and quantity-unit context');
  const exportAudit = async () => (await (await h.request('/api/pier/export')).json()).auditEvents.find(event => event.id === audit.id);
  assert.deepEqual(await exportAudit(), audit);
  await h.restart();
  assert.deepEqual(await exportAudit(), audit);
  assert.deepEqual((await (await h.request('/api/pier/audit?documentId=' + changed.id)).json()).find(event => event.id === audit.id), audit);
  assert.deepEqual(allocations(await h.state(), changed.id), [['East', '1000000']]);
  const entered = await fetch(h.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const memberCookie = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const member = (await (await h.request('/auth/session', { as: memberCookie })).json()).operator;
  await h.command('role.set', { operatorId: member.id, role: 'owner' });
  const prepared = { orderId: changed.id, version: changed.version, warehouse: 'West', reason: 'Prepared before owner authority revoked' };
  await h.command('role.set', { operatorId: member.id, role: 'operator' });
  await refuseReroute(prepared, 'FORBIDDEN', { as: memberCookie });
  const pickup=await h.command('carrier.save',{name:'synthetic-pier-reroute',warehouse:'East',dock:'synthetic-pier-1',cutoff:'23:59',timeZone:'UTC'});const staleWave=await h.command('wave.release',{carrierId:pickup.id,orderIds:[changed.id]});const current=(await h.state()).orders.find(o=>o.id===changed.id),beforeAddress=(await h.state()).movements;const addressed=await h.command('order.shipTo',{orderId:current.id,version:current.version,shipTo:{state:'CA',postalCode:'94107',country:'US'},reason:'Reviewed western ship-to change'});assert.equal(addressed.warehouse,'West');assert.equal((await h.state()).waves.find(w=>w.id===staleWave.id).status,'cancelled');await h.command('pick.scan',{waveId:staleWave.id,lineId:staleWave.lines[0].id,binCode:east.name,itemCode:b.item.barcode},{error:'LINE_STATE'});assert.deepEqual((await h.state()).movements,beforeAddress);
  const westCarrier = await h.command('carrier.save', { name: 'synthetic-pier-picked-reroute', warehouse: 'West', dock: 'synthetic-pier-1', cutoff: '23:59', timeZone: 'UTC' });
  const wave = await h.command('wave.release', { carrierId: westCarrier.id, orderIds: [addressed.id] });
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: west.name, itemCode: b.item.barcode, quantity: '1' });
  const picked = (await h.state()).orders.find(o => o.id === addressed.id);
  await refuseReroute({ orderId: picked.id, version: picked.version, warehouse: 'East', reason: 'Cannot replace a physical pick' }, 'ORDER_PICKED');
  let draft = await h.command('routing.save', { source: 'manual', mode: 'fixed', shortage: 'hold', eligible: ['East'] });
  const previewAt = Date.now();
  const cutoff = previewAt - 30 * 24 * 60 * 60 * 1000;
  const at = time => ({ headers: { 'x-pier-test-now': new Date(time).toISOString() } });
  const westOrder = { customerId: b.customer.id, shipTo: { state: 'OR', country: 'US' }, lines: [{ itemId: b.item.id, quantity: '1' }] };
  const historic = await h.command('order.create', westOrder, at(cutoff - 1));
  const boundary = await h.command('order.create', westOrder, at(cutoff));
  assert.deepEqual([historic.warehouse, boundary.warehouse], ['West', 'West']);

  const exportBusiness = async () => {
    const response = await h.request('/api/pier/export');
    assert.equal(response.status, 200);
    return response.json();
  };
  const beforePreview = await exportBusiness();
  draft = await h.command('routing.preview', { ruleId: draft.id, version: draft.version }, at(previewAt));
  const expected = beforePreview.orders
    .filter(o => o.id !== historic.id && o.routing?.source === 'manual')
    .map(o => [o.id, o.warehouse, 'East', o.warehouse !== 'East']).sort();
  assert.deepEqual(draft.dryRun.orders.map(o => [o.orderId, o.before, o.after, o.changed]).sort(), expected);
  assert.ok(draft.dryRun.orders.some(o => o.orderId === boundary.id && o.changed));
  const afterPreview = await exportBusiness();
  for (const kind of ['orders', 'reservations', 'movements', 'shipments']) assert.deepEqual(afterPreview[kind], beforePreview[kind], kind);
  await activate('manual','hold',{defaultEligible:[]});const waiting=await h.command('order.create',{customerId:b.customer.id,shipTo:{state:'NY',postalCode:'10001',country:'US'},lines:[{itemId:b.item.id,quantity:'1'}]});assert.equal(waiting.routing.status,'waiting');assert.equal(waiting.lines[0].reserved,'0');
  await activate('manual','hold',{mode:'channel-location',locations:{'synthetic-pier-1':['East']}});const missing=await h.command('order.create',{customerId:b.customer.id,channelLocation:'unmapped',lines:[{itemId:b.item.id,quantity:'1'}]});assert.equal(missing.routing.status,'waiting');
  const located=await h.command('order.create',{customerId:b.customer.id,channelLocation:'synthetic-pier-1',lines:[{itemId:b.item.id,quantity:'1'}]});assert.equal(located.warehouse,'East');
  s=await h.invariant();assert.ok(s.reservations.every(r=>r.locationId!==fba.id));assert.equal(s.positions.find(p=>p.locationId===fba.id).quantity,'50');
});


test('Shopify mapped publications retain exact warehouse quantities and reconcile uncertainty without stale or revoked writes', async t => {
  const edge = locationEdge(), clock = '2026-10-29T12:00:00.000Z', h = await installation({ now: clock, outboundService: request => edge.outbound(request) });
  t.after(() => h.close());
  const b = await basics(h), loc1 = 'gid://shopify/Location/1', loc2 = 'gid://shopify/Location/2';
  const east = await h.command('location.save', { name: 'synthetic-pier-east', warehouse: 'East', kind: 'bin' });
  const west = await h.command('location.save', { name: 'synthetic-pier-west', warehouse: 'West', kind: 'bin' });
  const fba = await h.command('location.save', { name: 'synthetic-pier-fba', warehouse: 'FBA', kind: 'bin' });
  const po = await buy(h, b, '100');
  for (const [bin, quantity] of [[east, '20'], [west, '12'], [fba, '50']]) await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-1', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity, cost: '1' }] });
  const demand = async (warehouse, quantity) => {
    let rule = await h.command('routing.save', { source: 'manual', mode: 'fixed', shortage: 'hold', eligible: [warehouse] });
    rule = await h.command('routing.preview', { ruleId: rule.id, version: rule.version });
    await h.command('routing.activate', { ruleId: rule.id, version: rule.version });
    return h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity }] });
  };
  for (const [warehouse, quantity] of [['East', '3'], ['West', '2']]) await demand(warehouse, quantity);
  for (const [warehouse, quantity] of [['East', '4'], ['West', '1']]) await h.command('channel.hold', { itemId: b.item.id, warehouse, quantity, reason: 'synthetic-pier-protected' });
  let channel = await h.command('channel.save', { name: 'Synthetic Pier locations', provider: 'shopify', baseUrl: 'https://shop.example.test', warehouse: 'East', buffer: '1', enabled: false, credentials: { accessToken: 'synthetic-pier-1', locationId: loc1 } });
  const activate = async locations => {
    let rule = await h.command('routing.save', { source: `channel:${channel.id}`, mode: 'channel-location', shortage: 'hold', locations });
    rule = await h.command('routing.preview', { ruleId: rule.id, version: rule.version });
    return h.command('routing.activate', { ruleId: rule.id, version: rule.version });
  };
  await h.command('routing.save', { source: `channel:${channel.id}`, mode: 'channel-location', shortage: 'hold', locations: { [loc1]: ['East', 'West'] } }, { error: 'ROUTING_LOCATION' });
  await h.command('routing.save', { source: `channel:${channel.id}`, mode: 'channel-location', shortage: 'hold', locationMappings: [{ locationId: loc1, warehouse: 'East' }, { locationId: loc1, warehouse: 'West' }] }, { error: 'ROUTING_LOCATION' });
  await h.command('routing.save', { source: `channel:${channel.id}`, mode: 'channel-location', shortage: 'hold', locations: { ambiguous: ['East'] } }, { error: 'ROUTING_LOCATION' });
  await activate({ [loc1]: ['East'], [loc2]: ['West'] });
  const physical = state => Object.fromEntries(['movements', 'reservations', 'orders', 'receipts', 'purchaseOrders', 'shipments', 'channelHolds'].map(kind => [kind, state[kind]]));
  const before = physical(await h.state());
  channel = await h.command('channel.save', { ...channel, enabled: true });
  let s = await h.state(), listing = s.channelListings.find(l => l.channelId === channel.id);
  assert.deepEqual(physical(s), before, 'mapping and publication change no physical business facts');
  const exported = await (await h.request('/api/pier/export')).json();
  const independent = warehouse => {
    const bins = new Set(exported.locations.filter(l => l.kind === 'bin' && l.warehouse === warehouse).map(l => l.id));
    const onHand = exported.movements.filter(m => m.itemId === b.item.id && m.status === 'sellable' && bins.has(m.locationId)).reduce((n, m) => n + BigInt(m.quantity), 0n);
    const reserved = exported.reservations.filter(r => r.itemId === b.item.id && bins.has(r.locationId)).reduce((n, r) => n + BigInt(r.quantity), 0n);
    const held = exported.channelHolds.filter(h => h.itemId === b.item.id && !h.releasedAt).flatMap(h => h.allocations).filter(a => bins.has(a.locationId)).reduce((n, a) => n + BigInt(a.quantity), 0n);
    return String((onHand - reserved - held - 1000000n) / 1000000n);
  };
  assert.deepEqual([independent('East'), independent('West')], ['12', '8']);
  assert.deepEqual(listing.publicationLocations.map(p => [p.locationId, p.quantity, p.publication.status]), [[loc1, independent('East'), 'accepted'], [loc2, independent('West'), 'accepted']]);
  assert.deepEqual(edge.writes.map(p => [p.locationId, String(p.quantity)]), [[loc1, '12'], [loc2, '8']]);
  const listingId = listing.id;
  const activateMode = async (mode, fields) => {
    let rule = await h.command('routing.save', { source: `channel:${channel.id}`, mode, shortage: 'hold', ...fields });
    rule = await h.command('routing.preview', { ruleId: rule.id, version: rule.version });
    await h.command('routing.activate', { ruleId: rule.id, version: rule.version });
  };
  await activateMode('fixed', { eligible: ['East'] });
  assert.equal(edge.inventory.get(loc1), Number(independent('East')), 'fixed mode publishes East only, never FBA');
  await activateMode('rules', { zones: [], defaultEligible: ['East', 'West'] });
  assert.equal(edge.inventory.get(loc1), Number(independent('East')) + Number(independent('West')) + 1, 'rule mode subtracts the buffer once from pooled eligible stock');
  await activate({ [loc1]: ['East'], [loc2]: ['West'] });
  assert.deepEqual(physical(await h.state()), before, 'changing publication modes rewrites no physical business fact');

  const page = nodes => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const incoming = (number, assigned) => ({ id: `gid://shopify/Order/${number}`, name: `synthetic-pier-${number}`, closed: false, cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', currencyCode: 'USD', customer: { displayName: 'Synthetic Pier buyer' }, shippingAddress: null, fulfillmentOrders: page(assigned.map(location => ({ assignedLocation: { location: { id: location } } }))), lineItems: page([{ id: `gid://shopify/LineItem/${number}`, sku: 'BOLT', requiresShipping: true, unfulfilledQuantity: 1, originalUnitPriceSet: { shopMoney: { amount: '2', currencyCode: 'USD' } } }]) });
  edge.orders.push(incoming(101, [loc2]), incoming(102, [loc1, loc2]));
  await h.command('channel.sync', {});
  s = await h.state();
  const imported = s.orders.find(o => o.channelOrderId === 'gid://shopify/Order/101');
  const ambiguous = s.orders.find(o => o.channelOrderId === 'gid://shopify/Order/102');
  assert.deepEqual([imported.warehouse, imported.lines[0].reserved, imported.channelLocation], ['West', '1', loc2]);
  assert.equal(ambiguous.routing.status, 'waiting'); assert.equal(ambiguous.lines[0].reserved, '0');
  assert.match(s.channelOrders.find(o => o.orderId === ambiguous.id).problem, /no warehouse mapping/);
  const orderLinks = s.channelOrders.map(o => [o.externalId, o.orderId]);

  edge.lose.add(loc1);
  await demand('East', '1');
  listing = (await h.state()).channelListings.find(l => l.id === listingId);
  const uncertain = listing.publications.at(-1);
  assert.equal(uncertain.status, 'uncertain'); assert.equal(uncertain.locationId, loc1);
  const writes = edge.writes.length, mutations = edge.mutations.length, stable = physical(await h.state());
  await h.restart(); await h.command('channel.sync', {});
  listing = (await h.state()).channelListings.find(l => l.id === listingId);
  assert.equal(listing.publications.find(p => p.id === uncertain.id).status, 'accepted');
  assert.equal(edge.writes.length, writes); assert.equal(edge.mutations.length, mutations, 'canonical readback confirms accepted response loss without another mutation');
  assert.deepEqual(physical(await h.state()), stable);
  edge.reject.add(loc2);
  await demand('West', '1');
  listing = (await h.state()).channelListings.find(l => l.id === listingId);
  assert.equal(listing.publicationLocations.find(p => p.locationId === loc2).publication.status, 'uncertain');
  const failedIdentity = listing.publications.at(-1).id;
  edge.reject.delete(loc2); await h.command('channel.sync', {});
  assert.equal((await h.state()).channelListings.find(l => l.id === listingId).publications.find(p => p.id === failedIdentity).status, 'accepted');
  // Replace the mapping while an old target is paused at external stock readback.
  const priorWrites = edge.writes.length;
  edge.afterRead = async () => { await activate({ [loc1]: ['West'], [loc2]: ['East'] }); };
  await h.command('channel.hold', { itemId: b.item.id, warehouse: 'East', quantity: '1', reason: 'synthetic-pier-changed-frontier' });
  await h.command('channel.sync', {});
  listing = (await h.state()).channelListings.find(l => l.id === listingId);
  assert.ok(listing.publications.some(p => p.invalidated && p.status === 'uncertain'), 'stale pending work remains visible as invalidated');
  assert.deepEqual(edge.writes.slice(priorWrites).map(p => [p.locationId, p.quantity]).sort(), [[loc1, 6], [loc2, 10]].sort());
  assert.deepEqual((await h.state()).channelOrders.map(o => [o.externalId, o.orderId]), orderLinks);
  assert.equal((await h.state()).orders.find(o => o.id === imported.id).warehouse, 'West', 'mapping changes preserve established imported orders');
  assert.equal(listing.id, listingId); assert.equal((await h.state()).channelListings.filter(l => !l.orderOnly).length, 1);
  assert.equal((await h.state()).positions.find(p => p.locationId === fba.id).quantity, '50');
  // Disable the current owner-approved connection during readback: no write may escape.
  const beforeRevoked = edge.writes.length;
  edge.afterRead = async () => { const current = (await h.state()).channels.find(c => c.id === channel.id); await h.command('channel.save', { ...current, enabled: false }); };
  await demand('East', '1');
  const revokedPhysical = physical(await h.state());
  await h.restart(); await h.command('channel.sync', {});
  assert.equal(edge.writes.length, beforeRevoked); assert.deepEqual(physical(await h.state()), revokedPhysical);
  await h.command('channel.publicationPrepare', { channelId: channel.id, listingId, locationId: loc1 }, { error: 'CHANNEL_INTERNAL' });
  // Qualify the approving native owner's deprovisioning, through current-owner public doors.
  const security = (action, body = {}) => h.request('/auth/strong-auth/' + action, { method: 'POST', body });
  const enrollment = await (await security('enroll')).json();
  assert.equal((await security('verify', { code: authenticatorCode(enrollment.secret, Date.parse(clock)) })).status, 200);
  const persona = async () => {
    const response = await fetch(h.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
    const cookie = response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
    return { cookie, session: await (await h.request('/auth/session', { as: cookie })).json() };
  };
  let other = await persona();
  assert.equal((await security('prepare-owner', { operatorId: other.session.operator.id, confirm: 'yes' })).status, 200);
  other = await persona();
  const currentChannel = (await h.state()).channels.find(c => c.id === channel.id);
  await h.command('channel.save', { ...currentChannel, enabled: true }, { as: other.cookie });
  const ownerWrites = edge.writes.length;
  edge.afterRead = async () => { assert.equal((await security('deactivate', { operatorId: other.session.operator.id, reason: 'Owner ended provider authority' })).status, 200); };
  await demand('East', '1');
  const afterDeprovisioning = physical(await h.state());
  assert.equal((await h.request('/api/pier/state', { as: other.cookie })).status, 401);
  await h.restart(); await h.command('channel.sync', {});
  assert.equal(edge.writes.length, ownerWrites, 'revoked current-owner authority refuses the prepared write and cannot resume after restart');
  assert.deepEqual(physical(await h.state()), afterDeprovisioning);
  const revokedListing = (await h.state()).channelListings.find(l => l.id === listingId);
  assert.equal(revokedListing.publicationAuthorized, false);
  assert.ok(revokedListing.publications.every(p => p.invalidated), 'revoked approval invalidates pending work without discarding its history');

  // A removed location still owes an uncertain remote outcome, even after restart.
  await h.command('channel.save', { ...(await h.state()).channels.find(c => c.id === channel.id), enabled: true });
  edge.reject.add(loc2);
  await h.command('channel.hold', { itemId: b.item.id, warehouse: 'East', quantity: '1', reason: 'synthetic-pier-removed-target' });
  await h.command('channel.sync', {});
  listing = (await h.state()).channelListings.find(l => l.id === listingId);
  const removedPublication = listing.publications.findLast(p => p.locationId === loc2);
  assert.equal(removedPublication.status, 'uncertain');
  const unchanged = physical(await h.state());
  await activate({ [loc1]: ['West'] });
  const removedAttempts = edge.mutations.filter(p => p.locationId === loc2).length;
  const checkRemoved = async () => {
    const current = (await h.state()).channelListings.find(l => l.id === listingId);
    assert.ok(current.publications.some(p => p.id === removedPublication.id && p.status === 'uncertain' && p.invalidated));
    const health = await (await h.request('/api/pier/integrations')).json();
    const connector = health.connectors.find(c => c.id === channel.id);
    assert.ok(connector.effects.some(e => e.id === removedPublication.id && e.state === 'uncertain' && e.mapping.includes(loc2) && e.mapping.includes('East')), 'removed location remains an uncertain health effect');
    assert.ok(connector.uncertain > 0);
    assert.deepEqual(physical(await h.state()), unchanged);
  };
  await checkRemoved();
  await h.restart(); await h.command('channel.sync', {});
  await checkRemoved();
  assert.equal(edge.mutations.filter(p => p.locationId === loc2).length, removedAttempts, 'retaining an outcome never authorizes a removed target to send');


});

test('trade buyers read only approved customer prices, routed stock, terms and native order status with immediate revocation', async t => {
  const { createHash } = await import('node:crypto');
  const h = await installation({ now: '2026-10-27T12:00:00.000Z', outboundService: () => Response.json({ products: [], orders: [] }) }); t.after(() => h.close());
  const b = await basics(h); await receive(h, b, await buy(h, b, '10'), '10');
  const second = await h.command('party.save', { name: 'Other buyer', kind: 'customer' });
  const hidden = await h.command('item.save', { sku: 'HIDDEN', name: 'Private item', unit: 'each', packSize: '1' });
  await h.command('priceList.save', { customerId: b.customer.id, itemId: b.item.id, price: '4.25', minimumQuantity: '0' });
  await h.command('priceList.save', { customerId: b.customer.id, itemId: b.item.id, price: '3.75', minimumQuantity: '5' });
  await h.command('priceList.save', { customerId: second.id, itemId: b.item.id, price: '8.50', minimumQuantity: '0' });
  await h.command('priceList.save', { customerId: b.customer.id, itemId: hidden.id, price: '99', minimumQuantity: '0' });
  await h.command('customer.profile', { customerId: b.customer.id, version: b.customer.version, contacts: [], addresses: [], paymentTerms: { kind: 'net30' }, reason: 'synthetic-pier-1' });
  const own = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '2' }] });
  const mixed = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '1' }, { itemId: hidden.id, quantity: '1' }] });
  const hiddenOnly = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: hidden.id, quantity: '1' }] });
  const other = await h.command('order.create', { customerId: second.id, lines: [{ itemId: b.item.id, quantity: '1' }] });
  const shipment = await h.command('dispatch.create', { orderId: own.id, shipmentReference: 'synthetic-pier-2', lines: [{ orderLineId: own.lines[0].id, quantity: '1' }] });
  let ch = await h.command('channel.save', { provider: 'stall', name: 'Trade', baseUrl: 'https://trade.example.test', warehouse: 'South', buffer: '1', credentials: { accessToken: 'synthetic-pier-3' } });
  let rule = await h.command('routing.save', { source: `channel:${ch.id}`, mode: 'rules', shortage: 'hold', zones: [{ name: 'West', zipPrefixes: ['941'], states: [], countries: [], eligible: ['North'] }], defaultEligible: ['South'] });
  rule = await h.command('routing.preview', { ruleId: rule.id, version: rule.version });
  await h.command('routing.activate', { ruleId: rule.id, version: rule.version });
  const keys = ['synthetic-pier-4-credential-for-first-buyer', 'synthetic-pier-5-credential-for-second-buyer'];
  const grant = async (buyerId, customerId, key, shipTo) => h.command('trade.grant', { channelId: ch.id, version: ch.version, buyerId, customerId, keyHash: createHash('sha256').update('pier-trade-buyer\0' + key).digest('hex'), itemIds: [b.item.id], shipTo });
  ch = await grant('first', b.customer.id, keys[0], { country: 'US', postalCode: '94107' });
  ch = await grant('second', second.id, keys[1], { country: 'US', postalCode: '10001' });
  const read = (key, path = '/api/pier/trade/catalog') => h.request(path, { as: '', headers: { authorization: `Bearer ${key}` } });
  let res = await read(keys[0]); assert.equal(res.status, 200); assert.equal(res.headers.get('cache-control'), 'no-store');
  const view = await res.json();
  assert.deepEqual(view.items.map(i => [i.id, i.availability, i.prices]), [[b.item.id, '5', [{ minimumQuantity: '0', price: '4.25', currency: 'USD' }, { minimumQuantity: '5', price: '3.75', currency: 'USD' }]]]);
  assert.deepEqual(view.routing, { status: 'routed', warehouses: ['North'] });
  assert.deepEqual(view.terms.paymentTerms, { kind: 'net30', earlyDiscount: null });
  assert.equal(view.terms.credit.checkout, 'owner-review-required');
  assert.deepEqual(view.orders.map(o => o.id), [own.id]);
  assert.deepEqual(view.orders[0].lines, [{ itemId: b.item.id, quantity: '2', price: '4.25', dispatched: '1', cancelled: '0' }]);
  assert.equal(view.orders[0].shipments[0].id, shipment.id);
  assert.equal(JSON.stringify(view).includes('priceSnapshot'), false);
  assert.equal(view.orders[0].total, '8.500000000000');
  for (const secret of [hidden.id, mixed.id, hiddenOnly.id]) assert.equal(JSON.stringify(view).includes(secret), false);
  const forged = await (await read(keys[0], '/api/pier/trade/catalog?customerId=' + second.id + '&itemIds=' + hidden.id + '&postalCode=10001')).json();
  assert.deepEqual(forged, view, 'request parameters cannot widen customer, item or destination authority');
  await h.command('trade.grant', { channelId: ch.id, version: ch.version - 1, buyerId: 'first', customerId: b.customer.id, keyHash: createHash('sha256').update('pier-trade-buyer\0' + keys[0]).digest('hex'), itemIds: [hidden.id], shipTo: { postalCode: '10001' } }, { error: 'STALE' });
  assert.deepEqual(await (await read(keys[0])).json(), view, 'stale grant edit changes no scope or routing');
  ch = await h.command('trade.grant', { channelId: ch.id, version: ch.version, buyerId: 'first', customerId: b.customer.id, keyHash: createHash('sha256').update('pier-trade-buyer\0' + keys[0]).digest('hex'), itemIds: [b.item.id, hidden.id], shipTo: { country: 'US', postalCode: '94107' } });
  const expanded = await (await read(keys[0])).json();
  assert.deepEqual(expanded.orders.map(o => o.id).sort(), [own.id, mixed.id, hiddenOnly.id].sort());
  assert.equal(expanded.orders.find(o => o.id === mixed.id).total, '103.250000000000');
  ch = await grant('first', b.customer.id, keys[0], { country: 'US', postalCode: '94107' });
  assert.deepEqual(await (await read(keys[0])).json(), view, 'narrowing the grant removes mixed history immediately');
  const secondView = await (await read(keys[1])).json();
  assert.deepEqual(secondView.items.map(i => [i.availability, i.prices[0].price]), [['0', '8.5']]);
  assert.deepEqual(secondView.orders.map(o => o.id), [other.id]);
  assert.equal((await read(keys[0], '/api/pier/trade/other')).status, 403);
  assert.equal((await read(keys[0], '/api/pier/export')).status, 401);
  assert.equal((await h.request('/api/pier/trade/catalog', { as: '' })).status, 401);
  ch = await h.command('trade.revoke', { channelId: ch.id, version: ch.version, buyerId: 'first' });
  assert.equal((await read(keys[0])).status, 403);
  assert.equal((await read(keys[1])).status, 200);
  const entered = await fetch(h.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  const cookie = entered.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  await h.command('trade.revoke', { channelId: ch.id, version: ch.version, buyerId: 'second' }, { as: cookie, error: 'FORBIDDEN' });
  await h.command('trade.grant', { channelId: ch.id, version: ch.version, buyerId: 'forged', customerId: second.id, keyHash: createHash('sha256').update('pier-trade-buyer\0' + keys[0]).digest('hex'), itemIds: [hidden.id], shipTo: { postalCode: '94107' } }, { as: cookie, error: 'FORBIDDEN' });
  const member = (await (await h.request('/auth/session', { as: cookie })).json()).operator;
  await h.command('role.set', { operatorId: member.id, role: 'owner' });
  ch = await h.command('channel.save', { id: ch.id, version: ch.version, provider: 'stall', name: 'Trade', baseUrl: 'https://trade.example.test', warehouse: 'South' }, { as: cookie });
  ch = await h.command('trade.grant', { channelId: ch.id, version: ch.version, buyerId: 'second', customerId: second.id, keyHash: createHash('sha256').update('pier-trade-buyer\0' + keys[1]).digest('hex'), itemIds: [b.item.id], shipTo: { country: 'US', postalCode: '10001' } }, { as: cookie });
  assert.equal((await read(keys[1])).status, 200);
  await h.command('role.set', { operatorId: member.id, role: 'viewer' });
  assert.equal((await read(keys[1])).status, 403, 'loss of approving owner authority immediately denies catalog');
  assert.equal((await h.request('/api/pier/trade/cart-events', { as: '', method: 'POST', headers: { authorization: `Bearer ${keys[1]}` }, body: { eventId: 'owner-loss', cartId: 'owner-loss', event: 'abandoned' } })).status, 403);
  await h.command('role.set', { operatorId: member.id, role: 'owner' });
  assert.equal((await read(keys[1])).status, 200);
  ch = await h.command('channel.save', { id: ch.id, version: ch.version, provider: 'stall', name: 'Trade', baseUrl: 'https://trade.example.test', warehouse: 'South', enabled: false });
  assert.equal((await read(keys[1])).status, 403);
});

test('trade cart intake is idempotent, consent gated and permanently suppressed after purchase or unsubscribe without reserving stock or sending', async t => {
  const { createHash } = await import('node:crypto');
  const outbound = [];
  const h = await installation({ now: '2026-10-27T12:00:00.000Z', outboundService: request => { outbound.push(request.url); throw new Error('No external action authorized'); } }); t.after(() => h.close());
  const b = await basics(h); await receive(h, b, await buy(h, b), '10');
  let ch = await h.command('channel.save', { provider: 'stall', name: 'Trade', baseUrl: 'https://trade.example.test', warehouse: 'North', credentials: { accessToken: 'synthetic-pier-6' } });
  outbound.length = 0;
  const key = 'synthetic-pier-7-credential-for-cart-buyer';
  const grant = { channelId: ch.id, buyerId: 'cart-buyer', customerId: b.customer.id, keyHash: createHash('sha256').update('pier-trade-buyer\0' + key).digest('hex'), itemIds: [b.item.id] };
  ch = await h.command('trade.grant', { ...grant, version: ch.version });
  const before = await h.state();
  const event = async (eventId, cartId, kind, expected = 200) => {
    const res = await h.request('/api/pier/trade/cart-events', { as: '', method: 'POST', headers: { authorization: `Bearer ${key}` }, body: { eventId, cartId, event: kind, customerId: 'forged-customer', email: 'ignored@example.test' } });
    assert.equal(res.status, expected, await res.clone().text()); return res.json();
  };
  assert.equal((await event('e1', 'c1', 'abandoned')).cart.status, 'no-consent');
  await h.command('trade.grant', { ...grant, version: ch.version, followupConsent: { recipient: 'buyer@example.test', source: 'synthetic-pier-8', at: '2026-10-26T12:00:00.000Z' } }, { error: 'INPUT' });
  await h.command('trade.grant', { ...grant, version: ch.version, followupConsent: { recipient: 'invalid-recipient', purpose: 'One abandoned wholesale cart reminder', source: 'synthetic-pier-8', at: '2026-10-26T12:00:00.000Z' } }, { error: 'TRADE_CONSENT' });
  assert.equal((await h.state()).channels.find(row => row.id === ch.id).version, ch.version, 'refused consent does not edit the grant');
  ch = await h.command('trade.grant', { ...grant, version: ch.version, followupConsent: { recipient: 'buyer@example.test', purpose: 'One abandoned wholesale cart reminder', source: 'synthetic-pier-8', at: '2026-10-26T12:00:00.000Z' } });
  const first = await event('e2', 'c2', 'abandoned');
  assert.deepEqual(first, { ok: true, cart: { cartId: 'c2', status: 'pending-owner-review' }, reminderSent: false });
  assert.equal((await h.state()).channels.find(row => row.id === ch.id).tradeBuyers[0].followupRestoreFence, null, 'native consent remains reviewable before any restore');
  assert.deepEqual(await event('e2', 'c2', 'abandoned'), first);
  await event('e2', 'c2', 'purchased', 409);
  assert.equal((await event('e3', 'c2', 'purchased')).cart.status, 'purchased');
  assert.equal((await event('e4', 'c2', 'abandoned')).cart.status, 'purchased');
  await event('e5', 'c3', 'abandoned');
  assert.equal((await event('e6', 'c1', 'unsubscribed')).cart.status, 'suppressed');
  assert.equal((await event('e5', 'c3', 'abandoned')).cart.status, 'suppressed');
  assert.equal((await event('e7', 'c4', 'abandoned')).cart.status, 'suppressed');
  await event('e8', 'c4', 'invalid', 409);
  assert.deepEqual(outbound, [], 'cart events have made no external calls');
  const rotatedKey = 'synthetic-pier-9-rotated-cart-credential';
  ch = await h.command('trade.grant', { ...grant, keyHash: createHash('sha256').update('pier-trade-buyer\0' + rotatedKey).digest('hex'), version: ch.version, followupConsent: { recipient: 'buyer@example.test', purpose: 'One abandoned wholesale cart reminder', source: 'synthetic-pier-10', at: '2026-10-26T12:00:00.000Z' } });
  assert.equal((await h.request('/api/pier/trade/catalog', { as: '', headers: { authorization: `Bearer ${key}` } })).status, 403);
  const rotatedEvent = async (eventId, cartId) => {
    const calls = outbound.length;
    const result = await h.request('/api/pier/trade/cart-events', { as: '', method: 'POST', headers: { authorization: `Bearer ${rotatedKey}` }, body: { eventId, cartId, event: 'abandoned' } });
    assert.equal(outbound.length, calls, 'rotated cart intake makes no external calls');
    return result;
  };
  assert.deepEqual(await (await rotatedEvent('e9', 'c5')).json(), { ok: true, cart: { cartId: 'c5', status: 'suppressed' }, reminderSent: false });
  ch = await h.command('channel.save', { id: ch.id, version: ch.version, provider: 'stall', name: 'Trade', baseUrl: 'https://trade.example.test', warehouse: 'North', enabled: false });
  assert.equal((await rotatedEvent('e10', 'c6')).status, 403);
  ch = await h.command('channel.save', { id: ch.id, version: ch.version, provider: 'stall', name: 'Trade', baseUrl: 'https://trade.example.test', warehouse: 'North', enabled: true });
  assert.equal((await (await rotatedEvent('e10', 'c6')).json()).cart.status, 'suppressed');
  await h.restartWithFreshSigningKey();
  assert.equal((await (await rotatedEvent('e11', 'c7')).json()).cart.status, 'suppressed');
  await h.command('trade.cart', { channelId: ch.id, buyerId: 'cart-buyer', cartId: 'c5', event: 'abandoned' }, { error: 'TRADE_INTERNAL' });
  const after = await h.state();
  for (const kind of ['orders', 'reservations', 'movements', 'correspondence', 'purchaseOrders']) assert.deepEqual(after[kind], before[kind], kind);
  assert.deepEqual(outbound, ['https://trade.example.test/api/stall/state', 'https://trade.example.test/api/stall/state'], 'only explicit connection edits probe the connector');
  const retained = after.channels.find(row => row.id === ch.id).tradeBuyers;
  assert.equal(retained.length, 1);
  assert.equal(retained[0].customerId, b.customer.id);
  assert.equal(retained[0].suppressed, true);
  assert.deepEqual(retained[0].followupConsent, { recipient: 'buyer@example.test', purpose: 'One abandoned wholesale cart reminder', source: 'synthetic-pier-10', at: '2026-10-26T12:00:00.000Z', approvedBy: after.actor.id });
  assert.equal(JSON.stringify(retained).includes('forged-customer'), false);
  assert.equal(JSON.stringify(retained).includes('ignored@example.test'), false);
  const audits = await (await h.request('/api/pier/audit')).text();
  assert.equal(audits.includes(key), false);
  assert.equal(audits.includes('ignored@example.test'), false);
});
