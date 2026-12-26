import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { basics, buy, installation, receive } from './harness.mjs';
import { agentClient, installerKey, invented } from './agent-fixture.mjs';

async function shop(t) {
  const installer = installerKey(), h = await installation({ bindings: { RER_AGENT_INSTALLER_KEYS: installer.ring } });
  t.after(() => h.close());
  const b = await basics(h), issued = await installer.issue(h.origin);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  return { h, b, installer, call: agentClient(h.origin, issued.body.grant.token) };
}
const done = answer => { assert.ok(answer.result, JSON.stringify(answer)); return answer.result; };
/** A key the owner makes for his own agent on /agents/keys. */
async function ownKey(h, access) {
  const made = await h.request('/agents/api/keys', { method: 'POST', body: { name: `Mine to ${access}`, access, days: 30 } }), body = await made.json();
  assert.equal(made.status, 201, JSON.stringify(body));
  return { agent: body.key.agent, call: agentClient(h.origin, body.key.token) };
}
const stockOf = async (call, itemId) => done(await call('pier.stock.read', { itemId })).items[0].stock;

/** SURFACE-001: an agent runs a day of stock on its own grant, and the owner decides the write-off. */
export async function agentDay(t) {
  const { h, b, installer, call } = await shop(t);
  const ada = done(await call('pier.parties.update', { kind: 'customer', name: 'Ada Weaver', email: 'ada@example.test' })).party;
  const wanted = { customerId: ada.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '3', price: '2' }] };
  const order = done(await call('pier.orders.create', wanted)).order;
  // A lost answer asked for again under a new key never sells, receives, sends or counts twice.
  assert.equal((await call('pier.orders.create', wanted)).code, 'already_entered');
  assert.deepEqual([order.ready, order.lines[0].reserved, order.lines[0].backorder], [false, '0', '3']);
  assert.equal((await stockOf(call, b.item.id)).waiting, '3');

  const po = await buy(h, b), purchase = done(await call('pier.purchasing.read')).purchaseOrders[0];
  assert.equal(purchase.lines[0].outstanding, '10');
  const delivery = quantity => ({ poId: po.id, supplierReference: 'DN-1', lines: [{ poLineId: purchase.lines[0].poLineId, locationId: b.source.id, quantity }] });
  done(await call('pier.receiving.post', delivery('8')));
  assert.equal((await call('pier.receiving.post', delivery('1'))).code, 'already_received');
  assert.equal(done(await call('pier.orders.reserve', { orderId: order.id })).order.ready, true);
  const free = await stockOf(call, b.item.id);
  assert.deepEqual([free.onHand, free.reserved, free.available, free.waiting], ['8', '3', '5', '0']);

  // An exact retry finds the first shipment; it never sends twice.
  const parcel = { orderId: order.id, trackingNumber: 'TRACK-1' };
  const first = done(await call('pier.dispatch.post', parcel, { key: 'parcel-1' })), again = done(await call('pier.dispatch.post', parcel, { key: 'parcel-1' }));
  assert.equal(first.shipment.id, again.shipment.id);
  assert.equal((await call('pier.dispatch.post', parcel)).code, 'already_dispatched');
  // A shop reading Pier can tell its buyer, and knows an agent recorded the parcel.
  const parcelRow = (await h.state()).shipments.find(shipment => shipment.id === first.shipment.id);
  assert.deepEqual([parcelRow.tracking, parcelRow.recordedBy], [[{ trackingCode: 'TRACK-1' }], 'agent']);
  assert.equal((await call('pier.orders.cancel', { orderId: order.id, reason: 'Too late' })).code, 'nothing_to_cancel');
  assert.equal((await stockOf(call, b.item.id)).onHand, '5');
  assert.equal(done(await call('pier.orders.read')).count, 0);
  assert.equal(done(await call('pier.orders.read', { show: 'sent' })).sent[0].trackingNumber, 'TRACK-1');
  // A new product is entered once, and a correction keeps what the agent did not name.
  const scarf = { sku: 'SCARF', name: 'Scraf', unit: 'each', barcode: '20002' }, { item: added } = done(await call('pier.catalog.update', scarf, { key: 'scarf-1' }));
  assert.equal(done(await call('pier.catalog.update', scarf, { key: 'scarf-1' })).item.id, added.id);
  const repeated = await call('pier.catalog.update', { ...scarf, sku: 'scarf' });
  assert.deepEqual([repeated.code, repeated.details.id], ['already_entered', added.id]);
  const { item: named } = done(await call('pier.catalog.update', { sku: 'SCARF', name: 'Scarf', unit: 'each', itemId: added.id, version: added.version }));
  assert.deepEqual([named.id, named.name, named.barcode, named.packSize], [added.id, 'Scarf', '20002', '1']);
  assert.equal((await call('pier.catalog.update', { ...scarf, itemId: added.id, version: added.version })).code, 'stale');
  assert.deepEqual([(await stockOf(call, added.id)).onHand, (await h.state()).items.filter(item => item.sku === 'SCARF').length], ['0', 1]);
  // A refusal carries Pier's own reason.
  const refused = await call('pier.dispatch.post', { ...parcel, trackingNumber: 'TRACK-2' });
  assert.ok(refused.code && refused.reason, JSON.stringify(refused));

  const spoiled = { action: 'record', locationId: b.source.id, reason: 'Water damage', lines: [{ itemId: b.item.id, quantity: '3' }] };
  assert.equal(done(await call('pier.counts.manage', spoiled)).next, 'recount');
  assert.equal((await call('pier.counts.manage', spoiled)).code, 'recount_required');
  const counted = done(await call('pier.counts.manage', { ...spoiled, recount: true }));
  assert.equal(counted.next, 'approve');
  const approve = { action: 'approve', countId: counted.count.id, version: counted.count.version };
  const pending = await call('pier.counts.manage', approve, { key: 'write-off-1' });
  assert.equal(pending.code, 'approval_required', JSON.stringify(pending));
  assert.equal((await stockOf(call, b.item.id)).onHand, '5');
  const path = `/agents/api/approvals/${pending.approval.id}`;
  // The owner approves exactly the summary shown: what, where, why and its recorded cost.
  const { approval } = await (await h.request(path)).json();
  assert.match(JSON.stringify(approval.summary.items), /Water damage.*3 × BOLT Brass bolt counted, 5 in Pier/);
  assert.deepEqual(approval.summary.amount, { value: 0.5, currency: 'USD' });
  const approved = await h.request(`${path}/approve`, { method: 'POST', body: { revision: approval.revision, summary_sha256: approval.summary_sha256 } });
  assert.equal(approved.status, 200, await approved.clone().text());
  assert.equal((await stockOf(call, b.item.id)).onHand, '3');
  assert.equal(done(await call('pier.counts.manage', approve, { key: 'write-off-1' })).count.status, 'posted');

  // Nor may it add stock to a count on its own word.
  const found = { ...spoiled, reason: 'Found behind the shelf', lines: [{ itemId: b.item.id, quantity: '4' }] };
  done(await call('pier.counts.manage', found));
  const { count: more } = done(await call('pier.counts.manage', { ...found, recount: true }));
  assert.equal((await call('pier.counts.manage', { action: 'approve', countId: more.id, version: more.version })).code, 'approval_required');

  const state = await h.invariant(), owner = state.actor.id;
  const event = state.auditEvents.find(row => row.type === 'count.approve' && row.outcome !== 'refused');
  assert.deepEqual([event.actorId, event.agent.name, event.agent.approvedBy], [owner, 'Shop agent', [owner]]);

  // Pause, a narrower grant and withdrawal each stop it before anything is written.
  const add = { kind: 'customer', name: 'Late Caller' }, { version } = state;
  const people = (action, body = {}) => h.request(`/agents/api/${action}`, { method: 'POST', body });
  await people('pause', { paused: true });
  assert.equal((await call('pier.parties.update', add)).code, 'agents_paused');
  await people('pause', { paused: false });
  const reader = await installer.issue(h.origin, { id: 'reader', name: 'Reader', scope: 'pier:read' });
  assert.equal((await agentClient(h.origin, reader.body.grant.token)('pier.parties.update', add)).code, 'insufficient_scope');
  // Even a write already prepared when the owner revokes the agent does not land.
  const pause = randomUUID(), prepared = call('pier.parties.update', add, { headers: { 'x-pier-test-pause': pause } });
  for (let ready = false; !ready;) ready = (await (await h.request(`/__test/prepared/${pause}`)).json()).ready;
  assert.equal((await people('agents/installer%3Ashop/revoke')).status, 200);
  await h.request(`/__test/prepared/${pause}`, { method: 'DELETE' });
  assert.ok((await prepared).code);
  assert.ok((await call('pier.parties.update', add)).code);
  // The owner's own agent, on a key: one to look, one to work, each ending with Stop or with the access of whoever made it.
  const look = await ownKey(h, 'look'), work = await ownKey(h, 'work');
  done(await look.call('pier.stock.read'));
  assert.equal((await look.call('pier.parties.update', add)).code, 'insufficient_scope');
  assert.equal((await work.call('pier.counts.manage', { action: 'approve', countId: more.id, version: more.version })).code, 'approval_required');
  const after = await h.state();
  assert.ok(after.version === version && !after.parties.some(party => party.name === add.name));
  assert.ok(done(await work.call('pier.parties.update', { ...add, name: 'Own Agent Co' })).party.id);
  const late = randomUUID(), stopped = work.call('pier.parties.update', add, { headers: { 'x-pier-test-pause': late } });
  for (let ready = false; !ready;) ready = (await (await h.request(`/__test/prepared/${late}`)).json()).ready;
  assert.equal((await people(`agents/${encodeURIComponent(work.agent)}/revoke`)).status, 200);
  await h.request(`/__test/prepared/${late}`, { method: 'DELETE' });
  assert.ok((await stopped).code);
  assert.ok((await work.call('pier.stock.read')).code);
  await h.db.prepare("UPDATE oa_operators SET version=version+1 WHERE role='owner'").run();
  assert.ok((await look.call('pier.stock.read')).code);
  assert.ok(!JSON.stringify((await h.db.prepare("SELECT data FROM pier_records WHERE kind='parties'").all()).results).includes(add.name));
}

/** A linked company's agent asks for the first yes: the question reaches the Business, and the owner answers from a signed
 * Open with mail off. The same owner turns imports off and on. */
export async function firstYes(t) {
  const business = invented('owner@example.test'), h = await installation({ production: true, bindings: { ...business.bindings, AUTH_LOCAL: 'false', MAIL_PROVIDER: 'none' } });
  t.after(() => h.close());
  assert.deepEqual(await business.link(h), [200, 200]);
  const call = agentClient(h.origin, business.token(h.origin), (url, { headers, body }) => h.request(new URL(url).pathname, { method: 'POST', as: '', headers, body: JSON.parse(body) }));
  const ada = { kind: 'customer', name: 'Ada Weaver' }, held = await call('pier.parties.update', ada, { key: 'first-yes' });
  assert.equal(held.code, 'approval_required', JSON.stringify(held));
  assert.deepEqual([held.business_request.tool, held.business_request.arguments.id], ['native_approval.reference', held.approval.id]);
  const path = `/agents/api/approvals/${held.approval.id}`, { approval } = await (await h.request(path)).json();
  const decide = as => h.request(`${path}/approve`, { method: 'POST', as, body: { revision: approval.revision, summary_sha256: approval.summary_sha256 } });
  // The installation claim shows who deployed Pier, not that the owner is there.
  assert.equal((await decide()).status, 403);
  const owner = await business.open(h);
  assert.equal((await (await decide(owner)).json()).approval.state, 'executed');
  assert.ok(done(await call('pier.parties.update', ada, { key: 'first-yes' })).party.id);

  const turn = to => h.request(`/agents/api/imports/${to}`, { method: 'POST', as: owner });
  const bring = { namespace: 'incumbent', sourceVersion: '1', exportedAt: '2026-12-01T00:00:00Z', cutoffTimezone: 'UTC', filters: '', mappingRevision: '1', files: [{ kind: 'items', name: 'items.csv', csv: 'key,sku,name,barcode,unit,packSize\nk1,SKU-1,Thing,,each,1\n' }] };
  assert.equal((await turn('off')).status, 200);
  await h.command('import.stage', bring, { error: 'IMPORTS_CLOSED' });
  assert.equal((await turn('on')).status, 200);
  await h.command('import.stage', bring);
}

/** PIER-010: what came back and what was called off reach the shelf once, from the parcel they left in. */
export async function agentReturns(t) {
  const { h, b, call } = await shop(t), po = await buy(h, b), purchase = done(await call('pier.purchasing.read')).purchaseOrders[0];
  done(await call('pier.receiving.post', { poId: po.id, supplierReference: 'DN-2', lines: [{ poLineId: purchase.lines[0].poLineId, locationId: b.source.id, quantity: '10' }] }));
  const customer = async name => done(await call('pier.parties.update', { kind: 'customer', name })).party.id;
  const entry = (customerId, quantity, more = {}) => call('pier.orders.create', { customerId, warehouse: 'North', lines: [{ itemId: b.item.id, quantity, price: '2' }], ...more });
  const ada = await customer('Ada Weaver'), sold = done(await entry(ada, '4', { customerPO: 'AW-7' })).order;
  assert.equal((await entry(ada, '1', { customerPO: 'aw-7' })).code, 'already_entered');
  const back = { orderId: sold.id, itemId: b.item.id, quantity: '1', condition: 'sellable', locationId: b.source.id, reason: 'Too small' };
  assert.equal((await call('pier.returns.manage', back)).code, 'nothing_to_return');
  for (const [quantity, trackingNumber] of [['3', 'OUT-1'], ['1', 'OUT-2']]) done(await call('pier.dispatch.post', { orderId: sold.id, trackingNumber, lines: [{ orderLineId: sold.lines[0].orderLineId, quantity }] }));
  assert.equal((await stockOf(call, b.item.id)).onHand, '6');
  const which = await call('pier.returns.manage', back);
  assert.deepEqual([which.code, which.parcelLines.map(line => [line.trackingNumber, line.returnable])], ['choose_parcel', [['OUT-1', '3'], ['OUT-2', '1']]]);
  const first = { ...back, trackingNumber: 'OUT-1' };
  assert.equal(done(await call('pier.returns.manage', first)).return.status, 'restocked');
  assert.equal((await call('pier.returns.manage', first)).code, 'already_returned');
  assert.equal(done(await call('pier.returns.manage', { ...back, shipmentLineId: which.parcelLines[0].shipmentLineId, condition: 'damaged', again: true })).return.status, 'quarantine');
  assert.equal((await call('pier.returns.manage', { ...first, quantity: '2' })).code, 'return_limit');
  assert.equal((await stockOf(call, b.item.id)).available, '7');
  // The owner can hold both for approval; Pause stops both. Nothing changes either way.
  const off = done(await entry(await customer('Bo Lind'), '5')).order, cancel = { orderId: off.id, reason: 'Called off' };
  assert.equal((await stockOf(call, b.item.id)).available, '2');
  const people = (action, body, method = 'POST') => h.request(`/agents/api/${action}`, { method, body });
  await people('pause', { paused: true });
  for (const [tool, args] of [['pier.orders.cancel', cancel], ['pier.returns.manage', { ...back, trackingNumber: 'OUT-2' }]]) assert.equal((await call(tool, args)).code, 'agents_paused');
  await people('pause', { paused: false });
  const { document } = await (await h.request('/agents/api/policy')).json();
  const policy = rules => people('policy', { document: { ...document, rules } }, 'PUT');
  assert.equal((await policy([{ id: 'ask', class: 'standard', do: 'approval', approver: ['role:owner'], wait: 'PT1H' }, ...document.rules.filter(rule => rule.class !== 'standard')])).status, 200);
  const held = await call('pier.orders.cancel', cancel);
  assert.equal(held.code, 'approval_required', JSON.stringify(held));
  const { approval } = await (await h.request(`/agents/api/approvals/${held.approval.id}`)).json();
  assert.match(JSON.stringify(approval.summary), /Bo Lind.*Cancel what is unsent on .*Called off/);
  assert.equal((await h.state()).orders.find(row => row.id === off.id).lines[0].cancelled, '0');
  assert.equal((await policy(document.rules)).status, 200);
  const { order } = done(await call('pier.orders.cancel', cancel));
  assert.deepEqual([order.lines[0].cancelled, order.ready], ['5', false]);
  assert.equal((await stockOf(call, b.item.id)).available, '7');
  assert.ok((await call('pier.dispatch.post', { orderId: off.id, trackingNumber: 'OUT-3' })).code);
  await h.invariant();
  await noWarehouseNamed({ h, b, call, customer, entry });
}

/** PIER-004: an order nobody gave a warehouse holds nothing and says what is missing; the only warehouse there is needs no question. */
async function noWarehouseNamed({ h, b, call, customer, entry }) {
  await h.db.prepare("DELETE FROM pier_records WHERE kind='routingRules'").run(); // This shop set no routing rule.
  const blank = async name => done(await entry(await customer(name), '1', { warehouse: undefined })).order, held = order => [order.warehouse, order.lines[0].reserved];
  const cleo = await blank('Cleo Hart'), dov = await blank('Dov Lange');
  assert.deepEqual([...held(cleo), cleo.nothingSetAside.missing, cleo.nothingSetAside.warehouses], [null, '0', 'warehouse', ['North', 'South']]);
  assert.deepEqual(done(await call('pier.orders.read', { orderId: cleo.id })).orders[0].nothingSetAside, cleo.nothingSetAside);
  const reserve = (order, more = {}) => call('pier.orders.reserve', { orderId: order.id, ...more });
  assert.deepEqual(held(done(await reserve(cleo)).order), [null, '0']);
  assert.equal((await reserve(cleo, { warehouse: 'Nowhere' })).code, 'warehouse');
  const placed = done(await reserve(cleo, { warehouse: 'North' })).order;
  assert.deepEqual([...held(placed), placed.nothingSetAside], ['North', '1', undefined]);
  assert.equal((await reserve(cleo, { warehouse: 'South' })).code, 'order_warehouse');
  await h.command('location.save', { id: b.destination.id, version: b.destination.version, name: 'B1', warehouse: 'North', kind: 'bin' });
  for (const order of [done(await reserve(dov)).order, await blank('Eli Moss')]) { assert.deepEqual(held(order), ['North', '1']); assert.match(order.warehouseReason, /North is the only one/); }
  assert.deepEqual((await reserve(dov, { bin: 'A1' })).arguments, ['bin']);
  await h.invariant();
}

/** PIER-004: an agent that reads the queue learns that a shop is not being read, and what the owner must do. */
export async function agentShopTrouble(t) {
  const { h, b, call } = await shop(t);
  assert.ok(!('shopTrouble' in done(await call('pier.orders.read'))));
  await h.command('channel.save', { name: 'Closed shop', provider: 'woocommerce', baseUrl: 'https://closed.example.test', warehouse: 'North', credentials: { consumerKey: 'synthetic-key', consumerSecret: 'synthetic-secret', webhookSecret: 'synthetic-hook-secret' } });
  await h.command('channel.sync', {});
  for (const args of [{}, { show: 'sent' }]) {
    const [trouble, ...others] = done(await call('pier.orders.read', args)).shopTrouble;
    assert.deepEqual([others.length, trouble.name, trouble.provider, trouble.lastReadAt], [0, 'Closed shop', 'woocommerce', null]);
    assert.match(trouble.problem, /^Orders and listings were not read\./);
    assert.doesNotMatch(JSON.stringify(trouble), /synthetic/);
  }
  // Goods sent without an invoice leave a cost and no sale; an agent asked about the books says so. Nothing listens at this Pantry.
  const po = await buy(h, b);
  assert.equal(done(await call('pier.books.read')).connected, false);
  await receive(h, b, po, '10');
  await h.command('invoice.policy', { customerId: b.customer.id, mode: 'shipment', reason: 'Invoices are written in Pier' });
  const order = await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '1', price: '9' }] });
  await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'OUT-9', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  await h.command('book.connect', { baseUrl: 'http://127.0.0.1:9', integrationToken: 'pantry_integration_synthetic', inventoryAccountId: 'inventory', cogsAccountId: 'cogs', revenueAccountId: 'sales', taxCode: 'exempt' });
  await h.command('book.sync', {});
  const books = done(await call('pier.books.read')), unbilled = books.missing.find(row => row.kind === 'invoice');
  assert.deepEqual([books.connected, unbilled.document, unbilled.status], [true, `${order.reference} · parcel OUT-9`, 'review'], JSON.stringify(books));
  assert.match(unbilled.reason, /no invoice.*no sale/);
  assert.match(unbilled.fix, /authorize|prepare the invoice/);
  assert.doesNotMatch(JSON.stringify(books), /pantry_integration/);
  // The agent reads through its sponsor's own view, which shows shop connections to the owner alone.
  const entry = await h.request('/auth/dev/enter?as=member', { as: '', headers: { 'x-rer-dev-key': h.devKey } }), as = entry.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const member = async () => (await h.request('/api/pier/state', { as })).json();
  await h.command('role.set', { operatorId: (await member()).actor.id, role: 'sales' });
  assert.deepEqual((await member()).channels, []);
  await limitedReads(t);
}

/** One sale spans more parcels and accounting entries than the agent can see at once. */
async function limitedReads(t) {
  const h = await installation({ outboundService: () => Response.error() });
  t.after(() => h.close());
  const b = await basics(h), { call } = await ownKey(h, 'look');
  const sent = async () => done(await call('pier.orders.read', { show: 'sent' }));
  const books = async () => done(await call('pier.books.read'));
  assert.deepEqual((await books()).coverage, { shown: 0, total: 0, omitted: 0, partial: false });
  await receive(h, b, await buy(h, b, '101'), '101');
  const order = await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '101', price: '9' }] });
  const parcel = i => h.command('dispatch.create', { orderId: order.id, shipmentReference: 'OUT-' + i, lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  for (let i = 1; i <= 100; i++) await parcel(i);
  assert.deepEqual((await sent()).coverage, { shown: 100, total: 100, omitted: 0, partial: false });
  await parcel(101);
  await h.command('book.connect', { baseUrl: 'http://127.0.0.1:9', integrationToken: 'pantry_integration_synthetic', inventoryAccountId: 'inventory', cogsAccountId: 'cogs', revenueAccountId: 'sales', taxCode: 'exempt' });
  await h.command('book.sync', {});
  const state = await h.invariant(), queue = await books(), recent = await sent();
  // Two entries per parcel plus inventory reconciliation. The item and valuation snapshots are evidence only.
  const outstanding = state.bookJobs.filter(job => /^(invoice:|cogs:|inventory-reconciliation$)/.test(job.key));
  assert.ok(outstanding.every(job => job.status === 'review'));
  assert.equal(outstanding.length, 203);
  assert.deepEqual([queue.missing.length, queue.missingCount, queue.counts.needsReview], [200, 203, 203]);
  const { check: checkQueue, ...entries } = queue.coverage;
  assert.deepEqual(entries, { shown: 200, total: 203, omitted: 3, partial: true });
  assert.match(checkQueue, /Books → Accounting documents/);
  assert.deepEqual(queue.missing.map(row => row.id), outstanding.slice(0, 200).map(job => job.id));
  assert.deepEqual([recent.sent.length, state.shipments.length], [100, 101]);
  const { check: checkShipments, ...shipments } = recent.coverage;
  assert.deepEqual(shipments, { shown: 100, total: 101, omitted: 1, partial: true });
  assert.match(checkShipments, /Sales orders → Shipments and returns/);
  assert.deepEqual(recent.sent.map(row => row.trackingNumber), Array.from({ length: 100 }, (_, i) => 'OUT-' + (101 - i)));
  assert.doesNotMatch(JSON.stringify([recent, queue]), /pantry_integration/);
  await h.restart();
  assert.deepEqual(await books(), queue);
  assert.deepEqual(await sent(), recent);
  assert.equal((await h.state()).version, state.version);
}

/** DATA-002: erasing a customer also clears what an agent's calls kept about them. */
export async function agentErasure(t) {
  const { h, call } = await shop(t);
  const args = { kind: 'customer', name: 'Forget Me', email: 'forget@example.test' };
  const { party } = done(await call('pier.parties.update', args, { key: 'add-forget' }));
  done(await call('pier.parties.read', { kind: 'customer', search: 'Forget' }));
  const kept = async () => (await Promise.all(['calls', 'audit', 'approvals', 'reviews', 'events', 'usage'].map(async table => JSON.stringify((await h.db.prepare(`SELECT * FROM agent_door_${table}`).all()).results)))).join('');
  assert.ok((await kept()).includes(party.id));
  const preview = await (await h.request(`/api/pier/privacy?kind=customer&subjectId=${party.id}`)).json();
  await h.command('privacy.eraseSubject', { kind: 'customer', subjectId: party.id, planHash: preview.planHash, confirm: true });
  const after = await kept();
  for (const value of [party.id, args.name, args.email]) assert.ok(!after.includes(value), value);
  assert.equal((await call('pier.parties.update', args, { key: 'add-forget' })).code, 'subject_erased');

  // Erasing the owner it acted for takes their name out too, and ends the agent and the keys they made.
  const mine = await ownKey(h, 'work');
  const { id, email } = await h.db.prepare("SELECT id,email FROM oa_operators WHERE role='owner'").first();
  await h.db.prepare("UPDATE agent_door_audit SET row=json_set(row,'$.sponsor.name','Greta Holm','$.label','Shop agent for Greta Holm') WHERE json_extract(row,'$.tombstone') IS NULL").run();
  const enter = async () => (await fetch(`${h.origin}/auth/dev/enter?as=member`, { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } })).headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  await enter();
  await h.db.prepare("UPDATE oa_operators SET role='owner',version=version+1 WHERE id<>?").bind(id).run();
  const as = await enter(), plan = await (await h.request(`/api/pier/privacy?kind=operator&subjectId=${id}`, { as })).json();
  await h.command('privacy.eraseSubject', { kind: 'operator', subjectId: id, planHash: plan.planHash, confirm: true }, { as });
  const history = await kept();
  assert.ok(history.includes(id) && !history.includes('Greta Holm') && !history.includes(email));
  assert.ok((await call('pier.stock.read')).code);
  assert.ok((await mine.call('pier.stock.read')).code);
  assert.ok(!JSON.stringify((await h.db.prepare('SELECT * FROM agent_door_installer_grants').all()).results).includes('Mine to'));
}
