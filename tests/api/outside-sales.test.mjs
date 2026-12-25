import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { installation, basics, buy, receive } from './harness.mjs';
import { pantryInstallation } from './pantry-installation.mjs';

// A shop takes goods it sold in another place off Pier's shelf. Real Pier, real Pantry, the shop's own key.
// The older caller is a Stall that does not send sale ids or amounts yet.
const hash = label => createHash('sha256').update(label.toLowerCase()).digest('hex');
const sale = label => { const commandId = `stall-elsewhere-${hash(label)}`; return { commandId, saleId: `E-${hash(label).slice(0, 32)}` }; };
const day = () => new Date().toISOString().slice(0, 10);

async function company(t, stallSales) {
  const pantry = await pantryInstallation(); t.after(() => pantry.close());
  await pantry.command('chart.start', {});
  const inventory = await pantry.command('account.save', { code: '1300', name: 'Inventory', type: 'asset', subtype: 'other' }), cogs = await pantry.command('account.save', { code: '5000', name: 'Cost of goods', type: 'expense', subtype: 'other' });
  const revenue = (await pantry.view('state')).accounts.find(a => a.code === '4000');
  const { token } = await pantry.command('integration.create', { name: 'Pier', scopes: ['contacts:write', 'invoices:write', 'bills:write', 'journals:write', 'documents:write', 'payments:read', 'payments:write', 'reports:read', 'post'] });
  const net = { loseInvoice: false, beforeInvoice: null, books: null, silent: false };
  const pier = await installation({ async outboundService(request) {
    if (new URL(request.url).hostname.endsWith('.example.test')) return Response.json({ products: [], orders: [] });
    if (net.beforeInvoice && request.method === 'GET' && /invoices/.test(request.url)) { const act = net.beforeInvoice; net.beforeInvoice = null; await act(); }
    if (net.silent && request.url.endsWith('/sales-ledger')) return Response.json({ error: 'Missing permission' }, { status: 403 });
    // `books`: the address now leads to another Pantry, as after a move or a restore.
    const headers = Object.fromEntries([...request.headers].filter(([key]) => !['transfer-encoding', 'content-length', 'host', 'connection'].includes(key)));
    if (net.books) Object.assign(headers, { origin: net.books.origin, authorization: `Bearer ${net.books.token}` });
    const response = await fetch(net.books ? request.url.replace(pantry.origin, net.books.origin) : request.url, { method: request.method, headers, ...(request.method === 'GET' ? {} : { body: await request.arrayBuffer() }) });
    if (net.loseInvoice && request.method === 'POST' && request.url.endsWith('/invoices')) { net.loseInvoice = false; await response.text(); throw new Error('Answer lost after Pantry saved the invoice'); }
    return response;
  } }); t.after(() => pier.close());
  const b = await basics(pier), listed = b.item, plain = await pier.command('item.save', { sku: 'NOLIST', name: 'Plain cup', unit: 'each', packSize: '1' });
  for (const item of [listed, plain]) await receive(pier, { ...b, item }, await buy(pier, { ...b, item }, '40'), '40');
  await pier.command('priceList.save', { customerId: null, itemId: listed.id, price: '24.50' });
  const connection = { baseUrl: pantry.origin, integrationToken: token, inventoryAccountId: inventory.id, cogsAccountId: cogs.id, revenueAccountId: revenue.id, taxCode: 'exempt', stallSales };
  await pier.command('book.connect', connection);
  /** The owner lets a shop say what was paid, or takes that back. */
  const allow = async (channel, allowed) => { const { id, version } = (await pier.state()).channels.find(row => row.id === channel.id); return pier.command('channel.stallAmounts', { channelId: id, version, allowed }); };
  async function shop(name, customer = b.customer, allowed = true) {
    const channel = await pier.command('channel.save', { name, provider: 'stall', baseUrl: `https://${name.toLowerCase()}.example.test`, warehouse: 'North', credentials: { accessToken: 'synthetic' } });
    const { key } = await pier.command('channel.stallKey', { channelId: channel.id, version: channel.version, customerId: customer.id }), as = `pier_channel=${key}`;
    if (allowed) await allow(channel, true);
    const ask = async (type, payload, commandId = crypto.randomUUID()) => (await pier.request('/api/pier/commands', { method: 'POST', as, body: { commandId, type, payload } })).json();
    const say = async (...args) => { const value = await ask(...args); assert.equal(value.ok, true, JSON.stringify(value)); return value.result; };
    const refused = async (code, ...args) => { const value = await ask(...args); assert.equal(value.error?.code, code, JSON.stringify(value)); return value.error; };
    const read = async () => (await pier.request('/api/pier/state', { as })).json();
    const lines = goods => goods.map(([item, quantity]) => ({ itemId: item.id, quantity }));
    const older = (label, goods) => ['order.create', { customerId: customer.id, channel: label.split(' ')[0], customerPO: label, lines: lines(goods) }, sale(label).commandId];
    const current = (label, goods, amounts) => ['order.create', { customerId: customer.id, channel: label.split(' ')[0], customerPO: label, lines: lines(goods).map(line => ({ ...line, price: null })), outsideSale: { id: sale(label).saleId, amounts } }, sale(label).commandId];
    const send = (label, order, quantity, part = 'sent') => say('dispatch.create', { orderId: order.id, shipmentReference: `${label} ${part}`, lines: order.lines.map(line => ({ orderLineId: line.id, quantity: quantity ?? line.quantity })) }, `${sale(label).commandId}-${part}`);
    const tell = (label, order, amounts, n = 1) => ['order.outsideAmounts', { orderId: order.id, saleId: sale(label).saleId, amounts }, `${sale(label).commandId}-paid-${n}`];
    const refund = (label, order, n, amount, currency = 'USD') => ['order.outsideRefund', { orderId: order.id, saleId: sale(label).saleId, refund: { id: `R-${sale(label).saleId}-${n}`, amount, currency } }, `${sale(label).commandId}-refund-${n}-${currency}${amount.replace(".", "")}`];
    const own = async order => (await read()).orders.find(o => o.id === order.id);
    return { channel, ask, say, refused, read, older, current, send, tell, refund, own };
  }
  const paid = (item, amount, { currency = 'USD', postage = '0.00' } = {}) => ({ currency, lines: [{ itemId: item.id, paid: amount }], postage });
  // Follow-up work may still be sending: ask until two rounds in a row show nothing new.
  // Other books do not know a cost that went out just before the change, so that entry stays uncertain until the first ones are back.
  const sync = async () => { for (let last = '', calm = 0, n = 0; calm < 2; n++) { assert.ok(n < 60, `Books did not settle: ${last}`); await pier.command('book.sync', {}); const all = (await pier.state()).bookJobs, seen = JSON.stringify(all.map(j => [j.key, j.status])); calm = seen === last && !all.some(j => j.status === 'pending' || j.status === 'uncertain' && !net.books) ? calm + 1 : 0; last = seen; if (!calm) await new Promise(done => setTimeout(done, 100)); } };
  const stock = async item => (await pier.state()).companyStocks.find(row => row.itemId === item.id).available;
  const jobs = async order => { const s = await pier.state(), parcels = new Set(s.shipments.filter(sh => sh.orderId === order.id).map(sh => sh.id)), back = new Set(s.returns.filter(r => parcels.has(r.shipmentId)).map(r => r.id)); return s.bookJobs.filter(j => j.sourceId === order.id || back.has(j.sourceId)); };
  const invoice = async order => (await jobs(order)).filter(j => j.kind === 'invoice');
  /** What Pantry holds in cents: sales net of credits, cost of goods, inventory. */
  const ledger = async () => { const tb = await pantry.view('reports/trial-balance'); assert.equal(tb.balanced, true); const net = id => Number(tb.rows.find(r => r.id === id)?.net ?? 0); return { sales: -net(revenue.id) || 0, cost: net(cogs.id), stock: net(inventory.id) }; };
  /** Stall's own export, recorded in Pantry the way its bookkeeper records it. */
  const fromExport = async (label, total, { kind = 'invoice', id = sale(label).saleId, number = id.slice(0, 18), creditFor } = {}) => {
    const post = async (path, body) => { const r = await fetch(`${pantry.origin}/api/pantry/integration/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, origin: pantry.origin, 'content-type': 'application/json', 'idempotency-key': `${path}-${body.number ?? body.name}` }, body: JSON.stringify(body) }), value = await r.json(); assert.ok(r.ok, JSON.stringify(value)); return value; };
    const buyer = await post('contacts', { externalId: 'shop-buyers', kind: 'customer', name: 'Shop buyers' });
    return post('invoices', { kind, post: true, number, ...(creditFor ? { creditFor } : {}), customerId: buyer.id, issueDate: day(), dueDate: day(), memo: `stall ${kind === 'credit' ? 'refund' : 'sale'} ${id}`, lines: [{ description: 'Goods and postage', quantity: '1', rate: total, accountId: revenue.id, taxCode: 'exempt' }] });
  };
  const back = async (parcel, quantity = '1') => {
    const returned = await pier.command('return.create', { shipmentId: parcel.id, shipmentLineId: parcel.lines[0].id, locationId: b.source.id, quantity, reason: 'Buyer sent it back' }), approved = await pier.command('return.approve', { returnId: returned.id, version: returned.version });
    return pier.command('return.restock', { returnId: returned.id, version: approved.version });
  };
  const show = async (what, order) => t.diagnostic(`${stallSales} · ${what} · stock listed ${await stock(listed)}, plain ${await stock(plain)} · ledger ${JSON.stringify(await ledger())} · ${order ? (await invoice(order)).map(j => `${j.status}${j.enteredBy ? ` by ${j.enteredBy}` : ''} ${j.total ?? '-'}${j.reason || j.resolution ? `: ${j.reason || j.resolution}` : ''}`).join(' | ') || 'no invoice planned' : ''}`);
  return { pantry, pier, b, listed, plain, connection, net, shop, allow, paid, sync, stock, jobs, invoice, ledger, fromExport, back, show };
}

// Both choices of who enters the shop's sales, each in its own Pier and Pantry.
test('An outside sale takes its stock once and reaches Pantry once, at the amount paid, whether Pier or Stall’s export enters it', async t => {
  await Promise.all([enteredByPier(t), enteredByExport(t), settledByAPerson(t), otherBooks(t)]);
});

// A person settled a waiting sale in the review queue, then the owner lets the export enter sales: it must not bring that one again.
async function settledByAPerson(t) {
  const w = await company(t, 'pier'), etsy = await w.shop('Kiln'), order = await etsy.say(...etsy.older('Etsy 1', [[w.plain, '1']])); await etsy.send('Etsy 1', order); await w.sync();
  const [job] = await w.invoice(order); assert.equal(job.status, 'review'); await w.pier.command('book.resolve', { jobId: job.id, version: job.version, action: 'skip', reason: 'Entered in Pantry by hand' });
  const { stallPeriods } = await w.pier.command('book.connect', { ...w.connection, stallSales: 'stall-export' });
  assert.deepEqual(stallPeriods, [{ from: new Date(Date.parse(day()) + 86400000).toISOString().slice(0, 10), until: null }]);
}

// Pier's amounts are in USD. Books in another currency, or in one that Pantry does not say, get none of them.
async function otherBooks(t) {
  const w = await company(t, 'pier'), { net, plain, paid, sync, invoice, jobs, ledger, pier } = w, etsy = await w.shop('Kiln');
  const abroad = await pantryInstallation({ currency: 'AUD' }); t.after(() => abroad.close()); await abroad.command('chart.start', {});
  const { token } = await abroad.command('integration.create', { name: 'Pier', scopes: ['contacts:write', 'invoices:write', 'bills:write', 'journals:write', 'documents:write', 'payments:read', 'payments:write', 'reports:read', 'post'] }), books = { origin: abroad.origin, token };
  const once = () => pier.command('book.sync', {}), entered = async () => (await abroad.view('sales')).invoices.length, held = async (order, what) => { const job = (await jobs(order)).find(j => j.kind === what && j.status === 'review'); return [job?.document, job?.attempted, job?.reason]; };
  const sell = async label => { const order = await etsy.say(...etsy.current(label, [[plain, '1']], paid(plain, '22.00', { postage: '4.95' }))); await etsy.send(label, order); return order; };
  // The books change while Pier is already looking for the invoice: it asks once more and sends nothing.
  net.beforeInvoice = async () => { net.books = books; }; const order = await sell('Etsy 3101'); await sync(); await sync();
  const [document, attempted, reason] = await held(order, 'invoice'); assert.deepEqual([document, attempted, await entered()], [null, false, 0]); assert.match(reason, /keeps these books in AUD\. This is a sale of USD 26\.95/);
  assert.equal((await etsy.read()).sales.bookCurrency, 'AUD'); assert.equal((await etsy.own(order)).outsideSale.entry.status, 'waiting');
  // Back in the USD books it goes in once, also when Pantry had not said its currency for a while.
  net.books = null; net.silent = true; await sync(); assert.match((await held(order, 'invoice'))[2], /did not say which currency/); assert.equal((await ledger()).sales, 0);
  net.silent = false; await sync(); await sync(); assert.deepEqual((await invoice(order)).map(j => [j.status, j.total]), [['posted', '26.95']]); assert.equal((await ledger()).sales, 2695);
  // The refund comes after the change: no credit reaches the other books, and the right ones get it once.
  net.books = books; await etsy.say(...etsy.refund('Etsy 3101', order, 1, '26.95')); await once(); await once();
  const credit = await held(order, 'credit'); assert.deepEqual([credit[0], credit[1], await entered()], [null, false, 0]); assert.match(credit[2], /This is a credit of USD 26\.95/);
  net.books = null; await sync(); await sync(); assert.equal((await ledger()).sales, 0); assert.equal((await w.pantry.view('sales')).invoices.length, 2);
}

async function enteredByPier(t) {
  const w = await company(t, 'pier'), { listed, plain, paid, sync, stock, invoice, ledger, show, net, pier, b } = w, etsy = await w.shop('Kiln');
  assert.deepEqual((await etsy.read()).sales, { contract: 1, bookCurrency: 'USD', mayTellAmounts: true, enteredBy: 'pier', exportDays: [] });

  // The older caller says neither price nor currency: once with a USD 24.50 list price, once without any.
  const olds = [['Etsy 1001', listed], ['Etsy 1002', plain]], orders = {};
  for (const [label, item] of olds) {
    const before = Number(await stock(item)), order = orders[label] = await etsy.say(...etsy.older(label, [[item, '1']]));
    assert.deepEqual([order.lines[0].price, order.total, order.currency, order.outsideSale.id, order.outsideSale.amounts], [null, null, null, sale(label).saleId, null], 'nothing is taken from the price list');
    assert.equal((await etsy.ask(...etsy.older(label, [[item, '1']]))).replayed, true, 'a lost answer is asked for again');
    await etsy.send(label, order); await etsy.send(label, order);
    assert.equal(Number(await stock(item)), before - 1);
  }
  await sync();
  for (const [label] of olds) { const [job] = await invoice(orders[label]); assert.deepEqual([job.status, job.document, job.attempted], ['review', null, false]); assert.match(job.reason, /Nobody has said what was paid/); await show(`${label} without an amount`, orders[label]); }
  assert.deepEqual(await ledger(), { sales: 0, cost: 50, stock: -50 });
  // The buyer paid AUD 22.00. Pier keeps that, converts nothing and enters nothing in USD.
  for (const [label, item] of olds) {
    const told = await etsy.say(...etsy.tell(label, orders[label], paid(item, '22.00', { currency: 'AUD' })));
    assert.deepEqual([told.currency, told.outsideSale.amounts.total, told.outsideSale.entry], ['AUD', '22.00', { enteredBy: 'pier', status: 'waiting', correctable: true }]);
    assert.equal((await etsy.ask(...etsy.tell(label, orders[label], paid(item, '22.00', { currency: 'AUD' })))).replayed, true);
  }
  await sync();
  for (const [label] of olds) { const [job] = await invoice(orders[label]); assert.deepEqual([job.status, job.document], ['review', null]); assert.match(job.reason, /AUD 22\.00 was paid/); assert.ok(job.fix.includes(sale(label).saleId.slice(0, 18)), 'names the export’s invoice, so nobody enters the sale beside it'); await show(`${label} after AUD 22.00 was told`, orders[label]); }
  assert.equal((await ledger()).sales, 0);
  await pier.command('order.price', { orderId: orders['Etsy 1001'].id, version: (await etsy.own(orders['Etsy 1001'])).version, lines: [{ orderLineId: orders['Etsy 1001'].lines[0].id, price: '24.50' }] }, { error: 'SALE_AMOUNT_TOLD' });

  // The current caller, amount unknown. It is told before posting, corrected, posted, and stays as posted.
  const late = await etsy.say(...etsy.current('Market 7', [[listed, '1']], null));
  assert.deepEqual([late.lines[0].price, late.currency, late.outsideSale.entry.status], [null, null, 'waiting']);
  await etsy.send('Market 7', late); await sync(); assert.equal((await invoice(late))[0].status, 'review');
  await etsy.say(...etsy.tell('Market 7', late, paid(listed, '23.00'), 1)); await etsy.say(...etsy.tell('Market 7', late, paid(listed, '22.00'), 2));
  assert.equal((await etsy.say(...etsy.tell('Market 7', late, paid(listed, '22.00'), 3))).version, (await etsy.own(late)).version, 'the same amount again changes nothing');
  net.loseInvoice = true; await sync(); await sync();
  assert.deepEqual((await invoice(late)).map(j => [j.status, j.total]), [['posted', '22.00']]); assert.equal((await ledger()).sales, 2200, 'entered once although Pantry’s answer was lost'); await show('Market 7 told late', late);
  assert.deepEqual((await etsy.own(late)).outsideSale.entry, { enteredBy: 'pier', status: 'posted', correctable: false });
  assert.equal((await etsy.refused('SALE_POSTED', ...etsy.tell('Market 7', late, paid(listed, '24.50'), 4))).details.amounts.total, '22.00');
  await sync(); assert.equal((await ledger()).sales, 2200);

  // The same sale in other words is the same sale. Other goods or another amount are a conflict.
  assert.equal((await etsy.say(...etsy.current('Market 7', [[listed, '1']], paid(listed, '22.00')))).id, late.id);
  const free = await stock(listed);
  assert.equal((await etsy.refused('SALE_CONFLICT', ...etsy.current('Market 7', [[listed, '2']], null))).details.orderId, late.id);
  await etsy.refused('SALE_CONFLICT', ...etsy.current('Market 7', [[listed, '1']], paid(listed, '21.00')));
  await etsy.refused('IDEMPOTENCY', ...etsy.older('Market 7', [[listed, '3']]));
  assert.equal(await stock(listed), free);

  // One sale in two parcels: 3 pieces for 22.00 and 4.95 postage.
  const split = await etsy.say(...etsy.current('Etsy 1003', [[listed, '3']], paid(listed, '22.00', { postage: '4.95' }))), before = await ledger();
  const first = await etsy.send('Etsy 1003', split, '1', 'a'); await sync(); const second = await etsy.send('Etsy 1003', split, '2', 'b'); await sync(); await sync();
  assert.deepEqual((await invoice(split)).map(j => [j.key, j.total, j.status]), [[`invoice:${first.id}`, '12.28', 'posted'], [`invoice:${second.id}`, '14.67', 'posted']]);
  assert.equal((await ledger()).sales - before.sales, 2695, 'both invoices together are the receipt'); await show('Etsy 1003 in two parcels, receipt 26.95', split);
  // One piece comes back. That is no refund until the shop says so, and then for the money it paid back.
  await w.back(second); await sync();
  assert.equal((await ledger()).sales - before.sales, 2695); assert.equal(before.cost + 75 - 25, (await ledger()).cost);
  assert.match((await w.jobs(split)).find(j => j.key.startsWith('uncredited:')).reason, /Nobody has said that money was paid back/);
  assert.deepEqual((await etsy.read()).returns.map(r => [r.orderId, r.shipmentId, r.quantity, r.status, Object.keys(r).length]), [[split.id, second.id, '1', 'restocked', 7]]);
  assert.equal((await etsy.refused('REFUND_SEQUENCE', ...etsy.refund('Etsy 1003', split, 2, '7.34'))).details.expected, `R-${sale('Etsy 1003').saleId}-1`);
  await etsy.say(...etsy.refund('Etsy 1003', split, 1, '7.34')); await etsy.say('order.outsideRefund', etsy.refund('Etsy 1003', split, 1, '7.34')[1]);
  await etsy.refused('REFUND_CONFLICT', ...etsy.refund('Etsy 1003', split, 1, '7.35')); await etsy.refused('REFUND_AMOUNT', ...etsy.refund('Etsy 1003', split, 2, '19.62')); await etsy.refused('REFUND_AMOUNT', ...etsy.refund('Etsy 1003', split, 2, '1.00', 'AUD'));
  await sync(); await sync(); assert.equal((await ledger()).sales - before.sales, 2695 - 734);
  assert.ok(!(await w.jobs(split)).some(j => j.key.startsWith('uncredited:')));
  // The next one reaches over both invoices, and all of it is paid back.
  await etsy.say(...etsy.refund('Etsy 1003', split, 2, '19.61')); await sync(); await sync();
  assert.equal((await ledger()).sales - before.sales, 0); assert.deepEqual((await w.jobs(split)).filter(j => j.kind === 'credit' && j.document).map(j => [j.total, j.status]).sort(), [['14.67', 'posted'], ['4.94', 'posted'], ['7.34', 'posted']]); await show('Etsy 1003 paid back in full', split);

  // Given away: the goods and their cost leave, and there is no sale to enter.
  const gift = await etsy.say(...etsy.current('Fair 1', [[plain, '1']], paid(plain, '0.00'))); assert.equal(gift.total, '0.000000000000');
  const costs = await ledger(); await etsy.send('Fair 1', gift); await sync();
  assert.deepEqual((await invoice(gift)).map(j => [j.status, j.resolution]), [['skipped', 'Nothing was paid for these goods.']]); assert.deepEqual(await ledger(), { sales: costs.sales, cost: costs.cost + 25, stock: costs.stock - 25 });
  // The export was recorded in Pantry as well: Pier finds the sale under its id and does not enter it again.
  const doubled = await etsy.say(...etsy.current('Etsy 1004', [[plain, '1']], paid(plain, '22.00'))), held = await ledger();
  await w.fromExport('Etsy 1004', '22.00'); await etsy.send('Etsy 1004', doubled); await sync();
  assert.deepEqual((await invoice(doubled)).map(j => [j.status, j.enteredBy]), [['skipped', 'stall']]); assert.equal((await ledger()).sales, held.sales + 2200); await show('Etsy 1004 also in the export', doubled);
  // The older caller that gives prices keeps its order as before, now with the sale's id.
  const [type, payload, id] = etsy.older('Etsy 1005', []), priced = await etsy.say(type, { ...payload, currency: 'USD', lines: [{ itemId: plain.id, quantity: '2', price: '3.33' }, { itemId: plain.id, quantity: '1', price: '3.34' }] }, id);
  assert.deepEqual([priced.total, priced.outsideSale.amounts.lines, priced.outsideSale.amounts.postage], ['10.000000000000', [{ itemId: plain.id, paid: '10.00' }], null]);
  // The shop's own checkout, paid in another currency: Stall names no price, and USD 24.50 from the list would be wrong.
  const own = await etsy.say('order.create', { customerId: b.customer.id, channel: 'stall', lines: [{ itemId: listed.id, quantity: '1' }] }), books = await ledger();
  assert.deepEqual([own.lines[0].price, own.total, own.outsideSale], [null, null, undefined]);
  await etsy.say('dispatch.create', { orderId: own.id, shipmentReference: 'Own 1', lines: [{ orderLineId: own.lines[0].id, quantity: '1' }] }); await sync();
  const [unposted] = await invoice(own); assert.deepEqual([unposted.status, unposted.document, unposted.attempted], ['review', null, false]); assert.match(unposted.reason, /another currency/);
  assert.deepEqual(await ledger(), { sales: books.sales, cost: books.cost + 25, stock: books.stock - 25 });
  // Corrected while Books is already sending it: the old amount does not go out.
  const moving = await etsy.say(...etsy.current('Market 8', [[plain, '1']], paid(plain, '18.00'))), sold = (await ledger()).sales; let corrected;
  await etsy.send('Market 8', moving); net.beforeInvoice = async () => { corrected = await etsy.ask(...etsy.tell('Market 8', moving, paid(plain, '19.00'))); }; await sync();
  assert.equal(corrected?.ok, true, JSON.stringify(corrected)); assert.deepEqual((await invoice(moving)).map(j => [j.status, j.total]), [['posted', '19.00']]); assert.equal((await ledger()).sales, sold + 1900);
  await stockOnly(w);
  await otherShops(w, etsy, late);
}

/** A key made for stock moves goods. It states no money until the owner lets it. */
async function stockOnly({ shop, allow, pier, plain, paid, stock }) {
  const fair = await shop('Barn', undefined, false), free = Number(await stock(plain)); assert.equal((await fair.read()).sales.mayTellAmounts, false);
  await fair.refused('SALE_PERMISSION', ...fair.current('Barn 1', [[plain, '1']], paid(plain, '8.00'))); assert.equal(Number(await stock(plain)), free);
  const order = await fair.say(...fair.current('Barn 1', [[plain, '1']], null)); assert.equal(Number(await stock(plain)), free - 1);
  await fair.refused('SALE_PERMISSION', ...fair.tell('Barn 1', order, paid(plain, '8.00'))); await fair.refused('STALL_KEY', 'channel.stallAmounts', { channelId: fair.channel.id, allowed: true });
  await allow(fair.channel, true); assert.equal((await fair.say(...fair.tell('Barn 1', order, paid(plain, '8.00')))).outsideSale.amounts.total, '8.00');
  await allow(fair.channel, false); await fair.refused('SALE_PERMISSION', ...fair.refund('Barn 1', order, 1, '8.00')); assert.deepEqual((await fair.own(order)).outsideSale.refunds, []);
  await pier.command('order.cancel', { orderId: order.id, reason: 'Not sent' });
}

/** Another shop has its own sales, also under the same place and number, and reads and changes nothing of the first one's. */
async function otherShops({ shop, pier, b, plain, listed, paid, stock, sync, ledger, invoice }, etsy, late) {
  const neighbour = await pier.command('party.save', { name: 'Neighbour', kind: 'customer' }), second = await shop('Loom', neighbour), sharing = await shop('Annex');
  const free = Number(await stock(plain)), twin = await second.say(...second.current('Market 7', [[plain, '1']], paid(plain, '9.00')));
  assert.notEqual(twin.id, late.id); assert.equal((await second.ask(...second.current('Market 7', [[plain, '1']], paid(plain, '9.00')))).replayed, true); assert.equal(Number(await stock(plain)), free - 1);
  await second.send('Market 7', twin); await second.send('Market 7', twin); assert.equal((await second.own(twin)).lines[0].dispatched, '1');
  const sales = (await ledger()).sales; await sync(); assert.deepEqual((await invoice(twin)).map(j => [j.status, j.total]), [['posted', '9.00']]); assert.equal((await ledger()).sales, sales + 900, 'each shop’s sale is entered');
  const seen = await second.read(); assert.deepEqual([seen.orders.map(o => o.id), seen.returns, seen.parties.length], [[twin.id], [], 1]);
  for (const key of ['bookJobs', 'bookConnections', 'invoices', 'channels', 'operators', 'purchaseOrders']) assert.equal(seen[key], undefined);
  assert.ok(!JSON.stringify(seen.sales).includes('http'));
  await second.refused('STALL_KEY', ...second.tell('Market 7', late, paid(listed, '1.00'), 9)); await second.refused('SALE_ID', 'order.outsideAmounts', { orderId: twin.id, saleId: sale('Etsy 1001').saleId, amounts: paid(plain, '1.00') });
  // A shop under the same Pier customer still sees that customer's orders, without what the other shop was paid by its id.
  const shared = (await sharing.read()).orders.find(o => o.id === late.id); assert.deepEqual([shared.outsideSale, shared.channelOrderId], [undefined, undefined]); assert.deepEqual((await sharing.read()).returns, []);
  await sharing.refused('STALL_KEY', ...sharing.tell('Market 7', late, paid(listed, '1.00'), 9)); await sharing.refused('STALL_KEY', ...sharing.refund('Market 7', late, 1, '1.00'));
  // What was paid outside comes from the shop's key alone, and that key gets no other door.
  const [, payload] = etsy.current('Etsy 2000', [[plain, '1']], null);
  await pier.command('order.create', payload, { error: 'OUTSIDE_SALE' }); await pier.command('order.outsideAmounts', etsy.tell('Market 7', late, paid(listed, '1.00'))[1], { error: 'OUTSIDE_SALE' });
  for (const type of ['order.price', 'return.create', 'book.resolve']) await etsy.refused('STALL_KEY', type, { orderId: late.id });
  for (const [change, code] of [[{ outsideSale: { id: 'E-1', amounts: null } }, 'SALE_ID'], [{ channel: 'stall' }, 'OUTSIDE_SALE'], [{ lines: [{ itemId: plain.id, quantity: '1' }] }, 'SALE_LINES'], [{ outsideSale: { ...payload.outsideSale, amounts: { currency: 'USD', lines: [], postage: '0.00' } } }, 'SALE_AMOUNT']]) await etsy.refused(code, 'order.create', { ...payload, ...change }, sale('Etsy 2000').commandId);
}

// Stall's export enters the sales: Pier takes the stock and enters only what the goods cost.
async function enteredByExport(t) {
  const w = await company(t, 'stall-export'), { listed, plain, paid, sync, stock, invoice, ledger, show } = w, etsy = await w.shop('Kiln');
  assert.deepEqual((await etsy.read()).sales, { contract: 1, bookCurrency: 'USD', mayTellAmounts: true, enteredBy: 'stall-export', exportDays: [{ from: null, until: null }] });
  const sold = [['Etsy 1001', listed, 'older'], ['Etsy 1002', plain, 'older'], ['Market 7', listed, 'current']], orders = {};
  for (const [label, item, caller] of sold) {
    const before = Number(await stock(item)), order = orders[label] = await etsy.say(...etsy[caller](label, [[item, '1']], null));
    assert.deepEqual([order.lines[0].price, order.total, order.outsideSale.amounts], [null, null, null]); await etsy.send(label, order); assert.equal(Number(await stock(item)), before - 1);
  }
  await sync();
  for (const [label] of sold) { assert.deepEqual((await invoice(orders[label])).map(j => [j.status, j.enteredBy, j.document]), [['skipped', 'stall', null]]); assert.equal((await etsy.own(orders[label])).outsideSale.entry.status, 'export'); await show(`${label} without an amount`, orders[label]); }
  assert.deepEqual(await ledger(), { sales: 0, cost: 75, stock: -75 });
  // Told late, the amount is kept with the order. The export carries it to the books, Pier does not.
  for (const [label, item, currency] of [['Etsy 1001', listed, 'AUD'], ['Etsy 1002', plain, 'AUD'], ['Market 7', listed, 'USD']]) {
    const told = await etsy.say(...etsy.tell(label, orders[label], paid(item, '22.00', { currency }))); assert.deepEqual([told.outsideSale.amounts.total, told.outsideSale.entry.correctable], ['22.00', false]);
    await etsy.refused('SALE_POSTED', ...etsy.tell(label, orders[label], paid(item, '21.00', { currency }), 2));
  }
  await w.fromExport('Market 7', '22.00'); await sync(); await sync(); assert.equal((await ledger()).sales, 2200); await show('Market 7 after its export', orders['Market 7']);
  // Two parcels, a piece back and money back: the receipt stands in Pantry once, from the export.
  const split = await etsy.say(...etsy.current('Etsy 1003', [[listed, '3']], paid(listed, '22.00', { postage: '4.95' }))), before = await ledger(), id = sale('Etsy 1003').saleId;
  await etsy.send('Etsy 1003', split, '1', 'a'); await sync(); const entered = await w.fromExport('Etsy 1003', '26.95'), second = await etsy.send('Etsy 1003', split, '2', 'b'); await sync();
  assert.deepEqual((await invoice(split)).map(j => [j.status, j.enteredBy]), [['skipped', 'stall'], ['skipped', 'stall']]); assert.equal((await ledger()).sales - before.sales, 2695); await show('Etsy 1003 in two parcels, receipt 26.95', split);
  await w.back(second); await etsy.say(...etsy.refund('Etsy 1003', split, 1, '7.34')); await sync();
  assert.equal((await ledger()).sales - before.sales, 2695, 'Pier enters no refund either');
  await w.fromExport('Etsy 1003', '7.34', { kind: 'credit', id: `R-${id}-1`, number: `R-${id.slice(0, 18)}-1`, creditFor: entered.id }); await sync(); await sync();
  assert.deepEqual(await ledger(), { sales: before.sales + 2695 - 734, cost: before.cost + 50, stock: before.stock - 50 }); await show('Etsy 1003 after its refund', split);
  assert.equal((await etsy.ask(...etsy.current('Etsy 1003', [[listed, '3']], paid(listed, '22.00', { postage: '4.95' })))).replayed, true); assert.equal((await w.pantry.view('sales')).invoices.filter(i => i.kind === 'invoice').length, 2);
}
