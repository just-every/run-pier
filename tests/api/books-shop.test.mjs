import test from 'node:test';
import assert from 'node:assert/strict';
import { installation, basics, buy, receive } from './harness.mjs';
import { agentClient } from './agent-fixture.mjs';
import { pantryInstallation } from './pantry-installation.mjs';

async function shopInstallation(t) {
  const pantry = await pantryInstallation(); t.after(() => pantry.close());
  await pantry.command('chart.start', {});
  const inventory = await pantry.command('account.save', { code: '1300', name: 'Inventory', type: 'asset', subtype: 'other' });
  const cogs = await pantry.command('account.save', { code: '5000', name: 'Cost of goods', type: 'expense', subtype: 'other' });
  const chart = await pantry.view('state');
  const bank = await pantry.command('bank-account.save', { name: 'Stripe clearing', institution: 'Stripe', accountId: chart.accounts.find(a => a.code === '1000').id, numberLast4: '4242', openingDate: '2026-01-01', openingBalance: '0.00' });
  const credential = await pantry.command('integration.create', { name: 'Pier', scopes: ['contacts:write', 'invoices:write', 'bills:write', 'journals:write', 'documents:write', 'payments:read', 'payments:write', 'reports:read', 'post'] });
  const feed = []; let losePaymentReply = true, duringContact;
  const pier = await installation({ async outboundService(request) {
    if (new URL(request.url).hostname === 'shop.example.test') return Response.json({ products: [], orders: feed });
    const response = await fetch(request.url, { method: request.method, headers: Object.fromEntries([...request.headers].filter(([key]) => !['transfer-encoding', 'content-length', 'host', 'connection'].includes(key))), ...(request.method === 'GET' ? {} : { body: await request.arrayBuffer() }) });
    if (duringContact && request.method === 'POST' && request.url.endsWith('/contacts')) { const change = duringContact; duringContact = null; await change(); }
    if (losePaymentReply && request.method === 'POST' && request.url.endsWith('/payments')) { losePaymentReply = false; await response.text(); throw new Error('Network response lost after Pantry recorded payment'); }
    return response;
  } }); t.after(() => pier.close());
  const b = await basics(pier), po = await buy(pier, b, '10'); await receive(pier, b, po, '10');
  const channel = await pier.command('channel.save', { name: 'Shop', provider: 'stall', baseUrl: 'https://shop.example.test', warehouse: 'North', credentials: { accessToken: 'synthetic-network-edge' } });
  const key = await pier.command('channel.stallKey', { channelId: channel.id, version: channel.version, customerId: b.customer.id });
  async function shop(type, payload, commandId = crypto.randomUUID()) {
    const response = await fetch(pier.origin + '/api/pier/commands', { method: 'POST', headers: { origin: pier.origin, cookie: `pier_channel=${key.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ commandId, type, payload }) });
    const value = await response.json(); assert.equal(value.ok, true, JSON.stringify(value)); return value.result;
  }
  /** The shop's own order, as Stall lists it: what the buyer paid for goods and postage, and what was paid back. */
  async function listed(order, id, { quantity, unitCents = 1400, ...rest }) {
    const told = { id, currency: 'usd', customerEmail: 'buyer@example.test', shippingCents: 0, reservation: { id: order.id }, lines: [{ sku: b.item.sku, quantity, unitCents }], payment: { intentId: null, paidAt: order.createdAt }, ...rest };
    told.totalCents ??= quantity * unitCents + told.shippingCents + (told.tax?.taxCents ?? 0) - (told.promotion?.lineDiscounts[0].discountCents ?? 0);
    feed.push(told); await pier.command('channel.sync', {}); return told;
  }
  const connection = { baseUrl: pantry.origin, integrationToken: credential.token, inventoryAccountId: inventory.id, cogsAccountId: cogs.id, revenueAccountId: chart.accounts.find(a => a.code === '4000').id, stripeBankAccountId: bank.id, taxCode: 'exempt' };
  return { pier, pantry, b, po, shop, listed, connection, key, bank, during: change => { duringContact = change; }, loseReply: () => { losePaymentReply = true; } };
}

test('Stripe-confirmed shop payments post once per parcel, with reversal review and Stall cutover for equal refunds', async t => {
  const { pier, pantry, b, shop, listed, connection, key, bank, during, loseReply } = await shopInstallation(t);
  await shopReleases({ pier, b, key });
  await shopHolds({ pier, b, key });
  const order = await shop('order.create', { customerId: b.customer.id, channel: 'stall', currency: 'USD', lines: [{ itemId: b.item.id, quantity: '2', price: '14.00' }] });
  const evidence = { provider: 'stripe', reference: 'pi_shop_transport', amount: '28.00', currency: 'USD', paidAt: new Date().toISOString(), orderReference: 'shop-123' };
  await pier.command('order.channelPayment', { orderId: order.id, payment: evidence }, { error: 'CHANNEL_PAYMENT' });
  await shop('order.channelPayment', { orderId: order.id, payment: evidence }, 'shop-payment-123');
  await shop('order.channelPayment', { orderId: order.id, payment: evidence }, 'shop-payment-123');
  const accounts = await pier.command('book.accounts', connection); assert.ok(accounts.bankAccounts.some(a => a.id === bank.id));
  await pier.command('book.connect', connection);
  await pier.command('customer.profile', { customerId: b.customer.id, version: b.customer.version, contacts: [], addresses: [], paymentTerms: { kind: 'net15' }, reason: 'Agreed terms' });
  await listed(order, 'shop-123', { quantity: 2, payment: { intentId: evidence.reference, paidAt: evidence.paidAt } });
  const first = await pier.command('dispatch.create',{ orderId: order.id, shipmentReference: 'SHOP-FIRST', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  await pier.command('book.sync', {}); await pier.command('book.sync', {});
  let sales = await pantry.view('sales'); assert.equal(sales.invoices.length, 1); assert.equal(sales.invoices[0].open_cents, 0);
  assert.equal(Date.parse(sales.invoices[0].due_date) - Date.parse(sales.invoices[0].issue_date), 15 * 86400000, 'the terms agreed with the customer reach the ledger');
  let state = await pier.state(); assert.equal(state.bookJobs.find(j => j.key === `invoice:${first.id}`).status, 'reconciled');
  await pier.command('dispatch.create', { orderId: order.id, shipmentReference: 'SHOP-SECOND', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  await pier.command('book.sync', {}); await pier.command('book.sync', {});
  sales = await pantry.view('sales'); assert.equal(sales.invoices.length, 2); assert.ok(sales.invoices.every(i => i.open_cents === 0));
  const payments = await pantry.view('sales'); assert.equal(payments.payments.length, 2); assert.equal(payments.payments.reduce((n, p) => n + p.amount_cents, 0), 2800);
  const tb = await pantry.view('reports/trial-balance'); assert.equal(tb.balanced, true);
  await pantry.command('journal.reverse', { id: payments.payments[0].journal_id, date: new Date().toISOString().slice(0, 10), memo: 'Stripe payment reversed by accountant' });
  await pier.command('book.sync', {});
  state = await pier.state();
  assert.equal(Number(state.orders.find(o => o.id === order.id).books.open), 14);
  assert.ok(state.bookJobs.some(j => j.kind === 'invoice' && j.status === 'review' && /reversed in Pantry/.test(j.reason)));
  assert.equal((await pantry.view('sales')).payments.length, 2, 'a reversal never creates another payment');
  await tradeInvoices({ pantry, pier, b, connection });
  await changedWhileSending({ pantry, pier, b, during });
  await paidWithPostage({ pantry, pier, shop, b, listed, connection });
  await shopSalesOnce({ pantry, pier, shop, b, connection, listed });
  await writtenInPierOnce({ pantry, pier, b, connection: { ...connection, receivedBankAccountId: bank.id }, loseReply });
  // Restoring public business state without its secret must be visible before syncing.
  await pier.db.prepare("DELETE FROM pier_channel_secrets WHERE channel_id='books:pantry'").run();
  state = await pier.state(); assert.equal(state.bookConnections[0].credentialPresent, false); assert.match(state.bookConnections[0].problem, /Restored backups/);
  // A fresh ledger keeps the reversal above from masking the empty queue at cutover.
  await stallCutover(t);
});

/** A sale called off before it leaves frees its stock at once, by the shop's own key and for its own orders alone. */
async function shopReleases({ pier, b, key }) {
  const ask = async (type, payload, commandId = crypto.randomUUID()) => (await pier.request('/api/pier/commands', { method: 'POST', as: `pier_channel=${key.key}`, body: { commandId, type, payload } })).json();
  const sale = quantity => ask('order.create', { customerId: b.customer.id, channel: 'stall', currency: 'USD', lines: [{ itemId: b.item.id, quantity, price: '14.00' }] });
  const free = async () => (await pier.state()).companyStocks.find(row => row.itemId === b.item.id).available;
  const { result: order } = await sale('3'), off = { orderId: order.id, reason: 'The buyer cancelled' }; assert.equal(await free(), '7');
  const [first, again] = [await ask('order.cancel', off, 'shop-cancel-1'), await ask('order.cancel', off, 'shop-cancel-1')];
  assert.deepEqual([first.result.lines[0].cancelled, first.result.lines[0].reserved, again.replayed, again.version], ['3', '0', true, first.version]); assert.equal(await free(), '10');
  assert.equal((await ask('order.cancel', off)).error.code, 'NOTHING_TO_CANCEL');
  // Entered in Pier for the same customer, for someone else, or already on its way: not the shop's to call off.
  const manual = await pier.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '1' }] });
  const other = await pier.command('order.create', { customerId: (await pier.command('party.save', { name: 'Neighbour', kind: 'customer' })).id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '1' }] });
  for (const { id } of [manual, other, { id: 'unknown' }]) assert.equal((await ask('order.cancel', { ...off, orderId: id })).error.code, 'STALL_KEY');
  assert.equal(await free(), '8');
  for (const { id } of [manual, other]) await pier.command('order.cancel', { orderId: id, reason: 'Entered to try the shop key' });
}

/** A basket is held whole while its buyer pays, becomes the paid order without a gap, and is for sale again once its time is over. */
async function shopHolds({ pier, b, key }) {
  const at = time => time ? { 'x-pier-test-now': new Date(time).toISOString() } : {};
  const ask = async (type, payload, { commandId = crypto.randomUUID(), now } = {}) => (await pier.request('/api/pier/commands', { method: 'POST', as: `pier_channel=${key.key}`, headers: at(now), body: { commandId, type, payload } })).json();
  const read = async (options = {}) => (await pier.request('/api/pier/state', options)).json();
  const stock = async now => { const { reserved, held, available } = (await read({ headers: at(now) })).companyStocks.find(row => row.itemId === b.item.id); return [reserved, held, available]; };
  const basket = (...quantities) => ({ minutes: 15, lines: quantities.map(quantity => ({ itemId: b.item.id, quantity })) });
  const paid = (quantity, holdId) => ({ customerId: b.customer.id, channel: 'stall', currency: 'USD', holdId, lines: [{ itemId: b.item.id, quantity, price: '14.00' }] });
  // All or nothing, and the same request twice holds once.
  const short = await ask('checkout.hold', basket('4', '7')); assert.deepEqual([short.error.code, short.error.details.short[0].sku], ['HOLD_SHORT', b.item.sku]); assert.deepEqual(await stock(), ['0', '0', '10']);
  const [{ result: hold }, again] = [await ask('checkout.hold', basket('4', '6'), { commandId: 'checkout-1' }), await ask('checkout.hold', basket('4', '6'), { commandId: 'checkout-1' })];
  assert.deepEqual([again.replayed, again.result], [true, hold]); assert.deepEqual(await stock(), ['0', '10', '0']);
  assert.equal((await ask('checkout.hold', basket('1'))).error.code, 'HOLD_SHORT', 'the second buyer hears it before paying');
  // Paid in the last moment: held pieces turn into reserved ones, once.
  const ends = Date.parse(hold.expiresAt), { result: order } = await ask('order.create', paid('10', hold.id), { now: ends - 1 });
  assert.deepEqual([order.lines[0].reserved, order.checkoutHold.kept], ['10', true]); assert.deepEqual(await stock(ends), ['10', '0', '0']);
  assert.equal((await ask('order.create', paid('10', hold.id))).error.code, 'HOLD_USED');
  assert.equal((await ask('checkout.hold', basket('4', '6'), { commandId: 'checkout-1' })).result.status, 'converted', 'a late repeat hears how the hold stands now');
  await ask('order.cancel', { orderId: order.id, reason: 'The buyer cancelled' });
  // Run out: free at the stated moment, and a payment after it says that nothing was kept.
  const { result: late } = await ask('checkout.hold', basket('10')), over = Date.parse(late.expiresAt);
  assert.deepEqual([await stock(over - 1), await stock(over)], [['0', '10', '0'], ['0', '0', '10']]);
  const { result: next } = await ask('checkout.hold', basket('9'), { now: over }), { result: unkept } = await ask('order.create', paid('10', late.id), { now: over });
  assert.deepEqual([unkept.lines[0].reserved, unkept.lines[0].backorder, unkept.checkoutHold.kept], ['1', '9', false]);
  for (const _ of [1, 2]) assert.equal((await ask('checkout.release', { holdId: next.id }, { now: over })).result.status, 'released');
  await ask('order.cancel', { orderId: unkept.id, reason: 'The buyer cancelled' });
  // An order for more than was held says so, and bins that a stocktake keeps still are never promised to a buyer.
  const { result: small } = await ask('checkout.hold', basket('4')), { result: more } = await ask('order.create', paid('12', small.id));
  assert.deepEqual([more.lines[0].reserved, more.lines[0].backorder, more.checkoutHold.kept], ['10', '2', false]);
  await ask('order.cancel', { orderId: more.id, reason: 'The buyer cancelled' });
  const { warehouse } = (await read()).channels[0], count = await pier.command('stocktake.start', { warehouse, quantityThreshold: '1', valueThreshold: '10', reason: 'Yearly count', frozen: true });
  assert.equal((await ask('checkout.hold', basket('1'))).error.code, 'STOCKTAKE_FROZEN');
  await pier.command('stocktake.cancel', { stocktakeId: count.id, version: count.version, reason: 'Counted another day' });
  // Nobody asks: the minute's round records the end. Only the shop that holds can hold or let go.
  const { result: forgotten } = await ask('checkout.hold', basket('10'));
  await (await pier.mf.getWorker()).scheduled({ scheduledTime: new Date(Date.parse(forgotten.expiresAt)), cron: '* * * * *' });
  assert.deepEqual((await read()).checkoutHolds.find(row => row.id === forgotten.id).status, 'expired'); assert.deepEqual(await stock(), ['0', '0', '10']);
  await pier.command('checkout.hold', basket('1'), { error: 'FORBIDDEN' });
  const keepBack = async buffer => { const { id, version, name, provider, baseUrl, warehouse, enabled } = (await read()).channels[0]; await pier.command('channel.save', { id, version, name, provider, baseUrl, warehouse, enabled, buffer }); };
  await keepBack('3'); assert.equal((await ask('checkout.hold', basket('8'))).error.details.short[0].available, '7', 'what the owner keeps back is not held either');
  await keepBack('0');
}

async function record(pantry, connection, path, body) {
  const response = await fetch(`${pantry.origin}/api/pantry/integration/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${connection.integrationToken}`, origin: pantry.origin, 'content-type': 'application/json', 'idempotency-key': `${path}-${body.name ?? body.number}` }, body: JSON.stringify(body) });
  const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
}

/** Someone changes the order in the moment its sale is about to leave: nothing was sent, so the next sync enters it by itself. */
async function changedWhileSending({ pantry, pier, b, during }) {
  await receive(pier, b, await buy(pier, b, '1'), '1');
  const order = await pier.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '1', price: '9.00' }] });
  await pier.command('book.sync', {});
  let changed = false;
  during(async () => { changed = (await pier.db.prepare("UPDATE pier_records SET version=version+1,data=json_set(data,'$.version',version+1) WHERE kind='orders' AND id=?").bind(order.id).run()).meta.changes; });
  const parcel = await pier.command('dispatch.create', { orderId: order.id, shipmentReference: 'CHANGED-MEANWHILE', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  await pier.command('book.sync', {}); await pier.command('book.sync', {});
  const job = (await pier.state()).bookJobs.find(j => j.key === `invoice:${parcel.id}`);
  assert.deepEqual([changed, job.status], [1, 'posted']);
  assert.equal((await pantry.view('sales')).invoices.filter(i => i.number === job.reference).length, 1);
}

/** A trade invoice carries the customer's own order number and reaches a customer Pantry can write to. */
async function tradeInvoices({ pantry, pier, b, connection }) {
  await record(pantry, connection, 'contacts', { externalId: 'harbor', kind: 'customer', name: 'Harbor Trade', email: 'accounts@harbor.example.test', termsDays: 45 });
  for (const [name, email, customerPO] of [['Harbor Trade', 'buyer@harbor.example.test'], ['Tamarack Trade', 'office@tamarack.example.test', 'PO-TRADE-1']]) {
    const customer = await pier.command('party.save', { kind: 'customer', name, email });
    const order = await pier.command('order.create', { customerId: customer.id, warehouse: 'North', ...(customerPO ? { customerPO, freight: '6.50' } : {}), lines: [{ itemId: b.item.id, quantity: customerPO ? '2' : '1', price: '9.00' }] });
    // The freight is charged once, however many parcels the order leaves in.
    for (const part of customerPO ? ['A', 'B'] : ['A']) await pier.command('dispatch.create', { orderId: order.id, shipmentReference: `TRADE-${name}-${part}`, lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  }
  await pier.command('book.sync', {}); await pier.command('book.sync', {});
  const { invoices } = await pantry.view('sales');
  const { contacts } = await (await fetch(`${pantry.origin}/api/pantry/integration/v1/contacts`, { headers: { authorization: `Bearer ${connection.integrationToken}`, origin: pantry.origin } })).json();
  const [harbor, tamarack] = ['Harbor Trade', 'Tamarack Trade'].map(name => contacts.find(c => c.name === name));
  assert.deepEqual([harbor.email, harbor.terms_days, tamarack.email], ['accounts@harbor.example.test', 45, 'office@tamarack.example.test']);
  const parcels = invoices.filter(i => i.customer_id === tamarack.id);
  assert.deepEqual(parcels.map(i => i.memo), ['Your order PO-TRADE-1', 'Your order PO-TRADE-1']);
  assert.deepEqual(parcels.map(i => i.total_cents).sort((x, y) => x - y), [900, 1550], 'goods, and freight once');
  assert.ok(!JSON.stringify((await pier.state()).bookJobs).includes('example.test'), 'no accounting job keeps the address');
}

/** A checkout sale stands in Pantry at all the buyer paid, once, less what the shop paid back; goods that return are no refund. */
async function paidWithPostage({ pantry, pier, shop, b, listed, connection }) {
  await receive(pier, b, await buy(pier, b, '5'), '5');
  const sync = async () => { for (const _ of [1, 2]) { await pier.command('channel.sync', {}); await pier.command('book.sync', {}); } };
  const job = async key => (await pier.state()).bookJobs.find(j => j.key.startsWith(key));
  const net = async () => -Number((await pantry.view('reports/trial-balance')).rows.find(r => r.id === connection.revenueAccountId).net), before = await net();
  const reserve = quantity => shop('order.create', { customerId: b.customer.id, channel: 'stall', currency: 'USD', lines: [{ itemId: b.item.id, quantity, price: quantity === '3' ? '9.666667' : '14.00' }] });
  const send = (order, quantity, name) => pier.command('dispatch.create', { orderId: order.id, shipmentReference: name, lines: [{ orderLineId: order.lines[0].id, quantity }] });
  const order = await reserve('3'), first = await send(order, '1', 'POSTAGE-1'); await sync();
  assert.deepEqual([(await job(`invoice:${first.id}`)).status, (await job(`invoice:${first.id}`)).document], ['review', null]); assert.match((await job(`invoice:${first.id}`)).reason, /has not read/);
  // Three for 30.00 less 1.00, and 6.25 postage.
  const told = await listed(order, 'order-with-postage', { quantity: 3, unitCents: 1000, shippingCents: 625, promotion: { lineDiscounts: [{ sku: b.item.sku, discountCents: 100 }] }, refunds: [] });
  await sync(); const second = await send(order, '2', 'POSTAGE-2'); await sync();
  assert.deepEqual([(await job(`invoice:${first.id}`)).total, (await job(`invoice:${second.id}`)).total, await net() - before], ['15.92', '19.33', 3525]);
  const back = await pier.command('return.scan', { code: order.reference, shipmentId: second.id, shipmentLineId: second.lines[0].id, quantity: '1', locationId: b.source.id, reason: 'Too small', condition: 'sellable', disposition: 'restock' }); await sync();
  assert.equal(await net() - before, 3525); assert.match((await job(`uncredited:${back.id}`)).fix, /refund it in Stall/);
  // The money goes back in Stall, first on its way and then done. It counts once, however often Stall lists it.
  told.refunds.push({ id: 'refund-1', kind: 'goods', amountCents: 1600, status: 'pending', startedAt: order.createdAt }); await sync();
  assert.equal(await net() - before, 3525); assert.equal((await job('credit:refund-1')).wait, 'notice');
  told.refunds[0].status = 'succeeded'; await sync(); await sync();
  assert.equal(await net() - before, 3525 - 1600); assert.equal(await job('uncredited:'), undefined);
  // Pantry keeps an invoice that a credit names, used or not. Both stay as they are, under their references.
  const credits = (await pier.state()).bookJobs.filter(j => j.key.startsWith('credit:refund-1:')), named = (await pantry.view('sales')).invoices.find(i => i.number === credits[0].document.creditForReference);
  assert.deepEqual(credits.map(j => [j.total, j.status]).sort(), [['0.08', 'posted'], ['15.92', 'posted']]);
  const refused = await fetch(`${pantry.origin}/api/pantry/command/invoice.void`, { method: 'POST', headers: { origin: pantry.origin, cookie: pantry.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ id: named.id, revision: named.revision, reason: 'Entered twice', date: named.issue_date }) });
  assert.match(JSON.stringify(await refused.json()), /credit/i); assert.ok(refused.status >= 400); assert.equal(await net() - before, 3525 - 1600);
  // Cash that staff took: the feed names no payment. The whole receipt is entered and stays owed, for no bank has shown it.
  const cash = await reserve('1'), handed = await send(cash, '1', 'CASH'); await listed(cash, 'order-paid-in-cash', { quantity: 1, shippingCents: 625, payment: undefined, manualPayment: { method: 'cash', amountCents: 2025, receivedOn: order.createdAt.slice(0, 10), at: order.createdAt } }); await sync(); await sync();
  const owed = (await pantry.view('sales')).invoices.filter(i => i.number === `PIER-INV-${handed.id.replaceAll('-', '').slice(0, 24)}`);
  assert.deepEqual([owed.map(i => [i.total_cents, i.open_cents]), await net() - before], [[[2025, 2025]], 3525 - 1600 + 2025]);
  // With tax in it, a person decides.
  const taxed = await reserve('1'), sent = await send(taxed, '1', 'TAXED'); await listed(taxed, 'order-with-tax', { quantity: 1, tax: { taxCents: 120 } }); await sync();
  assert.match((await job(`invoice:${sent.id}`)).reason, /USD 1\.20 sales tax/); assert.equal(await net() - before, 3525 - 1600 + 2025);
}

/** The company also records the shop's own export in Pantry: each sale still stands there once. */
async function shopSalesOnce({ pantry, pier, shop, b, connection, listed }) {
  const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const sync = async () => { await pier.command('book.sync', {}); await pier.command('book.sync', {}); };
  const job = async key => (await pier.state()).bookJobs.find(j => j.key === key);
  const invoices = async () => (await pantry.view('sales')).invoices.length;
  async function sold(reference, paidOn) {
    const order = await shop('order.create', { customerId: b.customer.id, channel: 'stall', currency: 'USD', lines: [{ itemId: b.item.id, quantity: '2', price: '14.00' }] });
    await shop('order.channelPayment', { orderId: order.id, payment: { provider: 'stripe', reference: `pi_${reference.replaceAll('-', '')}`, amount: '28.00', currency: 'USD', paidAt: `${paidOn}T12:00:00.000Z`, orderReference: reference } });
    await listed(order, reference, { quantity: 2, payment: { intentId: `pi_${reference.replaceAll('-', '')}`, paidAt: `${paidOn}T12:00:00.000Z` } });
    return { order, parcel: (quantity, name) => pier.command('dispatch.create', { orderId: order.id, shipmentReference: `${reference}-${name}`, lines: [{ orderLineId: order.lines[0].id, quantity }] }) };
  }
  const back = async shipment => {
    const returned = await pier.command('return.create', { shipmentId: shipment.id, shipmentLineId: shipment.lines[0].id, locationId: b.source.id, quantity: '1', reason: 'Too small' });
    const approved = await pier.command('return.approve', { returnId: returned.id, version: returned.version });
    return pier.command('return.restock', { returnId: returned.id, version: approved.version });
  };
  // Pantry holds the first sale from the export already, so Pier finds it and leaves the sale and its refund out.
  const entered = 'order-9c1d-4e2a-77aa', customer = await record(pantry, connection, 'contacts', { externalId: 'shop-buyers', kind: 'customer', name: 'Shop buyers' });
  await record(pantry, connection, 'invoices', { kind: 'invoice', post: true, number: entered.slice(0, 18), customerId: customer.id, issueDate: day(0), dueDate: day(0), memo: `stall sale ${entered} · payment pi_${entered}`, lines: [{ description: 'Cup', quantity: '1', rate: '35.00', accountId: connection.revenueAccountId, taxCode: 'exempt' }] });
  const before = await invoices(), first = await sold(entered, day(0)), parcel = await first.parcel('1', 'A');
  await sync(); const returned = await back(parcel); await sync();
  assert.deepEqual([(await job(`invoice:${parcel.id}`)).status, (await job(`invoice:${parcel.id}`)).enteredBy, (await job(`credit:${returned.id}`)).status], ['skipped', 'stall', 'skipped']);
  assert.deepEqual([(await job(`cogs:${parcel.id}`)).status, (await job(`return-cogs:${returned.id}`)).status], ['posted', 'posted']);
  assert.equal(await invoices(), before);
  // From the day after the last sale Pier sent, the export enters the sales.
  await pier.command('book.connect', { ...connection, stallSales: 'twice' }, { error: 'BOOK_STALL_SALES' });
  assert.deepEqual((await pier.command('book.connect', { ...connection, stallSales: 'stall-export' })).stallPeriods, [{ from: day(1), until: null }]);
  assert.equal((await pier.command('book.connect', connection)).stallSales, 'stall-export');
  const [mine, theirs] = [await sold('order-paid-today', day(0)), await sold('order-paid-later', day(1))];
  const [sent, left] = [await mine.parcel('1', 'A'), await theirs.parcel('1', 'A')];
  await sync(); const refund = await back(left); await sync();
  assert.deepEqual([(await job(`invoice:${sent.id}`)).status, (await job(`invoice:${left.id}`)).status, (await job(`credit:${refund.id}`)).status, (await job(`cogs:${left.id}`)).status], ['reconciled', 'skipped', 'skipped', 'posted']);
  assert.equal(await invoices(), before + 1);
  // Changing back leaves the sales of the export's days with the export.
  assert.equal((await pier.command('book.connect', { ...connection, stallSales: 'pier' })).stallPeriods.length, 1);
  const last = await theirs.parcel('1', 'B'); await sync();
  assert.equal((await job(`invoice:${last.id}`)).status, 'skipped');
  // The export was recorded over a sale Pier had sent: the owner is told that it stands there twice.
  await record(pantry, connection, 'invoices', { kind: 'invoice', post: true, number: 'order-paid-today', customerId: customer.id, issueDate: day(0), dueDate: day(0), memo: 'stall sale order-paid-today · payment pi_orderpaidtoday', lines: [{ description: 'Cup', quantity: '1', rate: '35.00', accountId: connection.revenueAccountId, taxCode: 'exempt' }] });
  await sync(); const twice = await job(`invoice:${sent.id}`);
  assert.equal(twice.status, 'review'); assert.match(twice.reason, /stands in Pantry twice: as PIER-INV-\S+ from Pier and as order-paid-today/);
}

/** The owner writes the invoices: each reaches Pantry once, with its cost, payment and credit, and an old one only on the owner's word. */
async function writtenInPierOnce({ pantry, pier, b, connection, loseReply }) {
  const today = new Date().toISOString().slice(0, 10), cents = value => Math.round(Number(value) * 100);
  const sync = async () => { await pier.command('book.sync', {}); await pier.command('book.sync', {}); };
  const job = async key => (await pier.state()).bookJobs.find(j => j.key === key);
  await receive(pier, b, await buy(pier, b, '5'), '5');
  await pier.command('sales.taxTable', { state: 'CA', rate: '0', reason: 'Resale only' });
  const customer = await pier.command('party.save', { kind: 'customer', name: 'Quarry Studio' });
  await pier.command('invoice.policy', { customerId: customer.id, mode: 'shipment', terms: { kind: 'net30' }, reason: 'Our own invoices' });
  const held = async () => (await pantry.view('sales')).invoices.filter(i => i.customer_name === customer.name).map(i => [i.kind, i.total_cents, i.open_cents]);
  const written = async (quantity, name) => {
    const order = await pier.command('order.create', { customerId: customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US', postalCode: '94107', address1: '30 Dock Road' }, lines: [{ itemId: b.item.id, quantity, price: '9.00' }] });
    const parcel = await pier.command('dispatch.create', { orderId: order.id, shipmentReference: name, lines: [{ orderLineId: order.lines[0].id, quantity }] });
    return { order, parcel, invoice: (await pier.state()).invoices.find(i => i.shipmentId === parcel.id) };
  };
  const authorize = async invoice => pier.command('invoice.authorize', { invoiceId: invoice.id, version: (await pier.command('invoice.review', { invoiceId: invoice.id, version: invoice.version })).version });
  const { order, parcel, invoice } = await written('2', 'WRITTEN-1');
  await sync();
  const missing = await job(`unbilled:${parcel.id}`);
  assert.deepEqual([missing.status, missing.wait, (await job(`cogs:${parcel.id}`)).status, (await held()).length], ['review', 'notice', 'posted', 0]);
  assert.match(missing.reason, new RegExp(`${invoice.reference} is not authorized yet`));
  const billed = await authorize(invoice);
  const payment = await pier.command('payment.received', { invoiceId: billed.id, version: billed.version, amount: '5.00', receivedOn: today, method: 'check', reference: 'Check 1044' });
  await sync();
  assert.deepEqual(await held(), [['invoice', 1800, 1800]]);
  assert.equal(await job(`unbilled:${parcel.id}`), undefined);
  assert.match((await job(`native-payment:${payment.id}`)).reason, /does not know which Pantry account/);
  // The reply to the payment is lost after Pantry saved it: Pier looks for it instead of sending it again.
  await pier.command('book.connect', connection); loseReply(); await sync(); await sync();
  assert.equal((await job(`native-payment:${payment.id}`)).status, 'posted');
  assert.equal((await pantry.view('sales')).payments.filter(p => String(p.reference).startsWith('PIER-PAY-')).length, 1);
  const returned = await pier.command('return.scan', { code: order.reference, shipmentId: parcel.id, shipmentLineId: parcel.lines[0].id, quantity: '1', locationId: b.source.id, reason: 'Too small', condition: 'sellable', disposition: 'restock' });
  await sync(); assert.match((await job(`uncredited:${returned.id}`)).reason, /no credit note is authorized/);
  const draft = await pier.command('invoice.credit.draft', { invoiceId: billed.id, kind: 'return', returnId: returned.id, reason: 'One came back', lines: [{ invoiceLineId: billed.lines[0].id, quantity: '1' }] });
  const credit = await pier.command('invoice.credit.authorize', { creditId: draft.id, version: (await pier.command('invoice.credit.review', { creditId: draft.id, version: draft.version })).version });
  await sync(); await sync();
  assert.deepEqual((await held()).sort(), [['credit', cents(credit.total), 0], ['invoice', 1800, 400]]);
  assert.equal((await job(`return-cogs:${returned.id}`)).status, 'posted');
  // An invoice from before Pier entered its own waits for the owner's word, and then goes in once.
  await pier.command('book.disconnect', {});
  const older = await written('1', 'WRITTEN-0'), old = await authorize(older.invoice), typed = await authorize((await written('1', 'WRITTEN-00')).invoice);
  await pier.db.prepare("UPDATE pier_records SET data=json_remove(data,'$.ledger.entry') WHERE id IN (?,?)").bind(old.id, typed.id).run();
  await pier.command('book.connect', connection); await sync();
  assert.deepEqual([(await job(`native-invoice:${old.id}`)).wait, (await held()).length], ['owner', 2]);
  // The bookkeeper typed one of them in under its own number: Pier finds it and keeps nothing to send.
  const { customer_id: customerId } = (await pantry.view('sales')).invoices.find(i => i.customer_name === customer.name);
  await record(pantry, connection, 'invoices', { kind: 'invoice', post: true, number: typed.reference, customerId, issueDate: today, dueDate: today, memo: 'By hand', lines: [{ description: 'Cup', quantity: '1', rate: '9.00', accountId: connection.revenueAccountId, taxCode: 'exempt' }] });
  assert.deepEqual(await pier.command('book.older', { action: 'enter' }), { decided: 2 });
  await sync(); await sync();
  assert.deepEqual([(await job(`native-invoice:${old.id}`)).status, (await held()).length], ['posted', 4]);
  const known = await job(`native-invoice:${typed.id}`);
  assert.deepEqual([known.status, known.document, known.attempted], ['review', null, false]); assert.match(known.reason, /already has an invoice/);
  assert.equal((await pantry.view('reports/trial-balance')).balanced, true);
}

/** An empty agent queue cannot confirm an export or identify two equal refunds. */
async function stallCutover(t) {
  const { pier, pantry, b, po, shop, listed, connection, key } = await shopInstallation(t);
  const issued = await pier.request('/agents/api/keys', { method: 'POST', body: { name: 'Books reader', access: 'look', days: 1 } });
  assert.equal(issued.status, 201);
  const reader = (await issued.json()).key.token;
  const call = agentClient(pier.origin, reader);
  const list = await pier.request('/mcp', { method: 'POST', as: '', headers: {
    authorization: `Bearer ${reader}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
  }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } });
  const tool = (await list.json()).result.tools.find(row => row.name === 'pier.books.read');
  assert.match(tool.description, /200/);
  assert.match(tool.description, /empty queue cannot confirm a Stall export/);
  const books = async () => (await call('pier.books.read')).result;
  const shopState = async () => (await (await pier.request('/api/pier/state', { as: `pier_channel=${key.key}` })).json()).sales;
  const sync = async () => { await pier.command('channel.sync', {}); await pier.command('book.sync', {}); await pier.command('book.sync', {}); };
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const sale = async (id, offset) => {
    const order = await shop('order.create', { customerId: b.customer.id, channel: 'stall', currency: 'USD', lines: [{ itemId: b.item.id, quantity: '2', price: '14.00' }] });
    const feed = await listed(order, id, { quantity: 2, payment: { intentId: 'pi_' + id, paidAt: day(offset) + 'T12:00:00Z' }, refunds: [] });
    const send = part => pier.command('dispatch.create', { orderId: order.id, shipmentReference: id + part, lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
    return { order, feed, send };
  };
  // Bill the received stock so that an unrelated inventory difference cannot mask an empty queue.
  const bill = await pier.command('supplierBill.save', { poId: po.id, reference: 'BOLTS', date: day(0), quantityTolerancePercent: '0', priceTolerancePercent: '0', lines: [{ poLineId: po.lines[0].id, quantity: '10', unitPrice: '0.25' }] });
  await pier.command('supplierBill.approve', { id: bill.id, version: bill.version, receiptEvidence: bill.match.receiptEvidence });
  await pier.command('book.connect', connection);
  const own = await sale('before123456789012345', -3), first = await own.send('1');
  await sync();
  await pantry.keepBoth(); // The supplier invoice and its receipt-state attachment are distinct evidence.
  const periods = [{ from: day(-2), until: null }];
  assert.deepEqual((await pier.command('book.connect', { ...connection, stallSales: 'stall-export' })).stallPeriods, periods);
  assert.deepEqual((await shopState()).exportDays, periods);
  const left = await sale('export123456789012345', -2), parcel = await left.send('1');
  const refund = (id, offset) => ({ id, stripeId: 're_' + id, status: 'succeeded', amountCents: 1000, startedAt: day(offset) + 'T15:00:00Z' });
  const a = refund('partialA1', -2), bRefund = refund('partialB2', -1);
  own.feed.refunds = [a];
  left.feed.refunds = [refund('exportA1', -1), refund('exportB2', 0)];
  await sync();
  const waiting = (await books()).missing.find(row => row.kind === 'credit');
  assert.equal(waiting.document, own.order.reference);
  assert.match(waiting.reason, /part of it has not left/);
  assert.equal(waiting.total, null);
  assert.ok(!JSON.stringify(waiting).includes(a.id));
  const second = await own.send('2');
  await sync();
  // A later snapshot has only B, then an older one has only A. Neither undoes an accepted refund.
  own.feed.refunds = [bRefund]; await sync();
  own.feed.refunds = [a]; await sync();
  const closed = await pier.command('book.connect', { ...connection, stallSales: 'pier' });
  const last = await left.send('2'); await sync();
  await pier.restart();
  const history = await shopState();
  assert.deepEqual(history.exportDays, closed.stallPeriods);
  assert.deepEqual(history.exportDays, [{ from: day(-2), until: day(0) }]);
  assert.equal(history.enteredBy, 'pier');
  const stale = await pier.state(), accepted = stale.orders.find(o => o.id === own.order.id).channelRefunds.paid;
  assert.deepEqual(accepted.map(r => r.id), [a.id, bRefund.id]);
  const before = (await pantry.view('sales')).invoices.map(i => i.id).sort();
  own.feed.refunds = [a, bRefund]; await sync();
  const state = await pier.invariant(), jobs = state.bookJobs, invoice = parcel => jobs.find(j => j.key === 'invoice:' + parcel.id);
  for (const sent of [parcel, last]) {
    assert.deepEqual([invoice(sent).status, invoice(sent).enteredBy, invoice(sent).remoteId], ['skipped', 'stall', undefined]);
    assert.match(invoice(sent).resolution, /Check the sale and each refund in Pantry/);
    assert.equal(jobs.find(j => j.key === 'cogs:' + sent.id).status, 'posted');
  }
  assert.equal(jobs.filter(j => j.sourceId === left.order.id && j.kind === 'credit').length, 0);
  const credits = jobs.filter(j => j.kind === 'credit');
  assert.equal(credits.length, 3);
  const sales = await pantry.view('sales');
  assert.deepEqual(sales.invoices.map(i => i.id).sort(), before);
  assert.deepEqual([sales.invoices.length, sales.payments.length], [5, 2]);
  const csv = await (await pier.request('/api/pier/books/export.csv')).text();
  assert.ok(!csv.includes('exportA1'));
  for (const [id, sent, amount] of [[a.id, first, 1000], [bRefund.id, first, 400], [bRefund.id, second, 600]]) {
    const job = credits.find(j => j.key === `credit:${id}:${sent.id}`);
    const posted = sales.invoices.find(i => i.id === job.remoteId);
    assert.deepEqual([posted.number, posted.credit_for, posted.total_cents], [job.reference, invoice(sent).remoteId, amount]);
    assert.equal(job.document.lines[0].description, `Paid back on ${own.order.reference} · ${id}`);
    assert.equal(job.document.creditForReference, invoice(sent).reference);
    assert.ok(csv.split('\n').some(line => line.includes(job.reference) && line.includes(job.document.lines[0].description)));
    assert.ok(sales.payments.some(p => p.reference === `stripe:${own.feed.payment.intentId}:${invoice(sent).reference}`));
  }
  assert.ok(!JSON.stringify(accepted).includes('re_partial'), 'the shop refund id survives, its Stripe id does not');
  const queue = await books();
  assert.deepEqual([queue.connected, queue.problem, queue.missingCount, queue.missing, queue.counts.skipped], [true, null, 0, [], 2]);
  const sent = (await call('pier.orders.read', { show: 'sent' })).result;
  assert.equal(sent.sent.find(s => s.id === last.id).orderId, left.order.id);
  const combined = (await call('pier.orders.read', { show: 'sent', orderId: left.order.id })).result;
  assert.match(combined.filterNotice, /orderId does not filter/);
  assert.deepEqual(combined.sent, sent.sent);
  assert.deepEqual(sent.coverage, { shown: 4, total: 4, omitted: 0, partial: false });
  const detail = (await call('pier.orders.read', { orderId: left.order.id })).result;
  assert.equal(detail.orders[0].channelReference, left.feed.id);
  for (const hidden of ['stallPeriods', 'stallSales', 'channelPayment', 'channelRefunds', 'exportA1', 'PIER-CR-', 'pi_export']) {
    assert.ok(!JSON.stringify([sent, detail, queue]).includes(hidden), hidden);
  }
  const unfiltered = (await call('pier.books.read', { orderId: left.order.id })).result;
  assert.match(unfiltered._notice, /does not take .*orderId/);
  assert.deepEqual(unfiltered.counts, queue.counts);

  // A partial export in the ledger changes no Pier queue count. A second invoice for Pier's sale does.
  const buyer = await record(pantry, connection, 'contacts', { externalId: 'shop-buyers', kind: 'customer', name: 'Shop buyers' });
  const exported = (row, refund, creditFor) => record(pantry, connection, 'invoices', {
    kind: refund ? 'credit' : 'invoice', post: true, number: refund ? 'R-' + refund.id : row.id.slice(0, 18),
    customerId: buyer.id, creditFor, issueDate: day(0), dueDate: day(0),
    memo: refund ? `stall refund ${refund.id} · payment ${refund.stripeId}` : `stall sale ${row.id} · payment ${row.payment.intentId}`,
    lines: [{ description: 'Bolts', quantity: '1', rate: refund ? '10.00' : '28.00', accountId: connection.revenueAccountId, taxCode: 'exempt' }],
  });
  const saleInPantry = await exported(left.feed);
  await exported(left.feed, left.feed.refunds[0], saleInPantry.id);
  await sync();
  assert.equal((await books()).missingCount, 0);
  await exported(own.feed); await sync();
  const twice = (await books()).missing.filter(row => row.kind === 'invoice');
  assert.equal(twice.length, 2);
  for (const row of twice) {
    assert.equal(row.status, 'review');
    assert.match(row.fix, /bookkeeper/);
    assert.ok(row.reason.includes(row.reference) && row.reason.includes(own.feed.id.slice(0, 18)));
  }
  await pier.restart();
  assert.equal((await books()).missing.filter(row => row.kind === 'invoice').length, 2);
  assert.equal((await pantry.view('sales')).payments.length, 2);

  // A fails after posting. An equal replacement is a different refund even when both credits cannot fit.
  own.feed.refunds = [{ ...a, status: 'failed', failedAt: day(0) + 'T10:00:00Z' }, bRefund, refund('replacementC3', 0)];
  await sync();
  const held = (await books()).missing.filter(row => row.kind === 'credit');
  assert.equal(held.length, 2);
  for (const row of held) assert.match(row.fix, /bookkeeper/);
  assert.equal((await pantry.view('sales')).invoices.length, 8);
}
