import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { installation, basics, buy, receive } from './harness.mjs';

async function invoiceStock(t, edge = {}) {
  const h = await installation({ now: '2026-11-06T12:00:00.000Z', ...edge });
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '10'), '10');
  await h.command('customer.splitPolicy', { customerId: b.customer.id, version: b.customer.version, allowSplit: false, reason: 'Reserve within the warehouse grant' });
  await h.command('invoice.policy', { customerId: b.customer.id, mode: 'shipment', terms: { kind: 'net30' }, reason: 'Invoice each customer shipment' });
  const entry = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entry.status, 303);
  const warehouse = entry.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const member = await (await h.request('/api/pier/state', { as: warehouse })).json();
  await h.command('role.set', { operatorId: member.actor.id, role: 'warehouse', permissions: { warehouses: ['North'], locationIds: [b.source.id] } });
  return { h, b, warehouse };
}

const dispatch = (order, shipmentReference, quantity) => ({
  orderId: order.id, shipmentReference, lines: [{ orderLineId: order.lines[0].id, quantity }],
});

test('SALES-006: shipment invoicing retains partial drafts, review blockers and channel ownership', async t => {
  await verifyPartialShipmentDrafts(t);
  await verifyShipmentInvoiceReview(t);
  await verifyChannelInvoicesStayInBooks(t);
});

async function verifyPartialShipmentDrafts(t) {
  const { h, b, warehouse } = await invoiceStock(t);
  await h.command('sales.taxTable', { state: 'CA', rate: '8', reason: 'Reviewed estimate' });
  const order = await h.command('order.create', {
    customerId: b.customer.id, customerPO: 'NG-2198', shipTo: { state: 'CA', country: 'US', postalCode: '94107', address1: '30 Dock Road' },
    lines: [{ itemId: b.item.id, quantity: '5', price: '10' }],
  });
  const firstPayload = dispatch(order, 'First partial', '1.25'), commandId = randomUUID();
  const first = await h.command('dispatch.create', firstPayload, { commandId, as: warehouse });

  const carrier = await h.command('carrier.save', { name: 'Parcel pickup', warehouse: 'North', dock: 'Dock A', cutoff: '23:59', timeZone: 'America/Chicago' });
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [order.id] }, { as: warehouse });
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: 'A1', itemCode: b.item.barcode, quantity: '2' }, { as: warehouse });
  const pack = { waveId: wave.id, orderId: order.id };
  await h.command('pack.scan', { ...pack, code: b.item.barcode }, { as: warehouse });
  await h.command('pack.scan', { ...pack, code: b.item.barcode }, { as: warehouse });
  await h.command('pack.measure', { ...pack, carton: 1, weight: '2.5', length: '12', width: '8', height: '4' }, { as: warehouse });
  await h.command('pack.close', pack, { as: warehouse });
  const second = await h.command('pack.dispatch', { ...pack, shipmentReference: 'Second partial' }, { as: warehouse });
  assert.deepEqual(await h.command('dispatch.create', firstPayload, { commandId, as: warehouse }), first);

  const state = await h.invariant();
  assert.equal(state.shipments.length, 2);
  assert.equal(state.orders.find(o => o.id === order.id).lines[0].reserved, '1.75');
  assert.equal(state.invoiceShipmentReviews.length, 0);
  assert.equal(state.invoices.length, 2);
  const drafts = [first.id, second.shipmentId].map(id => state.invoices.find(i => i.shipmentId === id));
  assert.deepEqual(drafts.map(d => [d.orderId, d.status, d.lines.map(l => [l.quantity, l.unitPrice]), d.total, d.dueDate]), [
    [order.id, 'draft', [['1.25', '10']], '13.500000000000', '2026-12-06'],
    [order.id, 'draft', [['2', '10']], '21.600000000000', '2026-12-06'],
  ]);
  assert.deepEqual(drafts.map(d => d.lines[0].shipmentLineId), [first.lines[0].id, state.shipments.find(s => s.id === second.shipmentId).lines[0].id]);
  const staffState = await (await h.request('/api/pier/state', { as: warehouse })).json();
  assert.deepEqual(staffState.invoices, []);
  for (const draft of drafts) {
    await h.command('invoice.review', { invoiceId: draft.id, version: draft.version }, { as: warehouse, error: 'SCOPE' });
    await h.command('invoice.authorize', { invoiceId: draft.id, version: draft.version }, { error: 'INVOICE_REVIEW' });
    const reviewed = await h.command('invoice.review', { invoiceId: draft.id, version: draft.version });
    const authorized = await h.command('invoice.authorize', { invoiceId: reviewed.id, version: reviewed.version });
    assert.equal(authorized.status, 'authorized');
  }
  await verifyReceivedPayments(h, drafts, warehouse);
}

/** Traders pay by bank transfer: one transfer for two invoices, a short one and a mistaken entry. */
async function verifyReceivedPayments(h, drafts, warehouse) {
  const invoice = async i => (await h.state()).invoices.find(row => row.id === drafts[i].id);
  const receive = async (i, amount, options, change = {}) => h.command('payment.received', { invoiceId: drafts[i].id, version: (await invoice(i)).version, amount, receivedOn: '2026-11-06', method: 'bank-transfer', reference: 'Transfer 8841', ...change }, options);
  await receive(0, '13.50', { as: warehouse, error: 'SCOPE' });
  await receive(0, '13.51', { error: 'PAYMENT_AMOUNT' });
  await receive(0, '13.50', { error: 'PAYMENT_DATE' }, { receivedOn: '2026-11-08' });
  await receive(0, '13.50', { error: 'INPUT' }, { reference: '' });
  const paid = await receive(0, '13.50');
  assert.deepEqual([paid.amount, paid.status, paid.receivedOn, paid.reference], ['13.500000000000', 'succeeded', '2026-11-06', 'Transfer 8841']);
  await receive(1, '20.00');
  assert.deepEqual([(await invoice(0)).balance, (await invoice(1)).balance], ['0.000000000000', '1.600000000000']);
  await receive(0, '1.00', { error: 'PAYMENT_AMOUNT' });
  // It is already the 7th where this owner lives.
  await receive(1, '1.60', {}, { reference: 'Transfer 8850', receivedOn: '2026-11-07' });
  const wrong = (await h.state()).invoicePayments.find(p => p.reference === 'Transfer 8850');
  await h.command('payment.withdraw', { paymentId: wrong.id, version: wrong.version, reason: 'Paid for another customer' });
  await h.command('payment.withdraw', { paymentId: wrong.id, version: wrong.version + 1, reason: 'Again' }, { error: 'PAYMENT_STATE' });
  assert.equal((await invoice(1)).balance, '1.600000000000');
  await h.command('invoice.void', { invoiceId: drafts[1].id, version: (await invoice(1)).version, reason: 'Has a payment' }, { error: 'INVOICE_PAID' });
  await verifyOpeningInvoice(h, drafts[0].customerId, warehouse);
}

/** What a customer still owed in the old system: its own number, no order, no stock, and payable. */
async function verifyOpeningInvoice(h, customerId, warehouse) {
  const before = await h.state();
  const bring = (change = {}, options) => h.command('invoice.opening', { customerId, number: 'INV-03029', invoiceDate: '2026-09-20', dueDate: '2026-10-20', openAmount: '352.00', system: 'Cin7 Core', ...change }, options);
  await bring({}, { as: warehouse, error: 'SCOPE' });
  await bring({ invoiceDate: '2026-11-08', dueDate: '2026-12-07' }, { error: 'INVOICE_DATE' });
  await bring({ openAmount: '0.00' }, { error: 'INVOICE_AMOUNT' });
  const typo = await bring({ openAmount: '3520.00' });
  await bring({}, { error: 'INVOICE_NUMBER' });
  await h.command('invoice.void', { invoiceId: typo.id, version: typo.version, reason: 'Wrong amount typed' });
  const old = await bring();
  await bring({}, { error: 'INVOICE_NUMBER' });
  const row = async () => (await h.state()).invoices.find(i => i.id === old.id);
  assert.deepEqual([(await row()).reference, (await row()).balance], ['INV-03029', '352.000000000000']);
  assert.deepEqual((await h.state()).movements, before.movements);
  await h.command('business.save', { name: 'Harbor Wholesale', address: '40 Pier Road, Portland OR 97210' });
  await h.command('print.generate', { kind: 'invoice', sourceId: old.id });
  await h.command('print.generate', { kind: 'customer-statement', sourceId: customerId });
  await h.command('payment.received', { invoiceId: old.id, version: (await row()).version, amount: '352.00', receivedOn: '2026-11-06', method: 'bank-transfer', reference: 'Transfer 8901' });
  assert.equal((await row()).balance, '0.000000000000');
  await verifyPlainLists(h, warehouse);
}

/** The way out: what is owed, paid and still open, under the numbers people use. */
async function verifyPlainLists(h, warehouse) {
  const list = async (name, as) => { const response = await h.request(`/api/pier/lists/${name}.csv`, as && { as }); return [response.status, await response.text()]; };
  assert.equal((await list('invoices', warehouse))[0], 403);
  assert.equal((await list('constructor'))[0], 404);
  const state = await h.state(), order = state.orders[0], customer = state.parties.find(p => p.id === order.customerId);
  const invoices = (await list('invoices'))[1].split('\r\n');
  // The mistaken entry and the one that replaced it share the number and, on this clock, the second they were written.
  assert.deepEqual(invoices.filter(line => line.startsWith('"INV-03029"')).sort(), [
    `"INV-03029","${customer.name}","","","2026-09-20","2026-10-20","USD","352.00","","0.00","352.00","0.00","issued"`,
    `"INV-03029","${customer.name}","","","2026-09-20","2026-10-20","USD","3520.00","","0.00","0.00","0.00","void"`,
  ]);
  const short = state.invoices.find(i => i.balance === '1.600000000000');
  assert.match(invoices.find(line => line.startsWith(`"${short.reference}","${customer.name}","${order.reference}","NG-2198",`)), /"20\.00","1\.60","issued"$/);
  assert.match((await list('open-sales-orders'))[1], /,"NG-2198",.*"30 Dock Road, CA, 94107, US",.*"1\.75"/);
  assert.match((await list('payments'))[1], /"2026-11-06","[^"]+","INV-03029","352\.00","USD","bank-transfer","Transfer 8901"/);
  assert.doesNotMatch((await list('payments'))[1], /Transfer 8850/);
  for (const name of ['products', 'stock', 'customers', 'customer-prices', 'suppliers', 'open-sales-orders', 'open-purchase-orders', 'lots-shipped']) assert.equal((await list(name))[0], 200, name);
  // Invoice lines, tax included, add up to the invoice; an agreed credit names its invoice.
  const cents = value => Math.round(Number(value) * 100), lines = (await list('invoice-lines'))[1].split('\r\n').filter(line => line.startsWith(`"${short.reference}"`));
  assert.equal(lines.reduce((n, line) => n + cents(line.split(',').at(-2).replaceAll('"', '')), 0), cents(short.total));
  let credit = await h.command('invoice.credit.draft', { invoiceId: short.id, kind: 'price', reason: '=Agreed, "short" measure', lines: [{ invoiceLineId: short.lines[0].id, amount: '1.00' }] });
  credit = await h.command('invoice.credit.review', { creditId: credit.id, version: credit.version });
  await h.command('invoice.credit.authorize', { creditId: credit.id, version: credit.version });
  assert.match((await list('credit-notes'))[1], new RegExp(`"${short.reference}","${customer.name}","[^"]+","'=Agreed, ""short"" measure","USD","1\\.08","0\\.08"`));
}

async function verifyShipmentInvoiceReview(t) {
  const { h, b, warehouse } = await invoiceStock(t);
  const order = await h.command('order.create', {
    customerId: b.customer.id, shipTo: { state: 'OR', country: 'US' },
    lines: [{ itemId: b.item.id, quantity: '4' }],
  });
  const payload = dispatch(order, 'Awaiting pricing and tax', '2'), commandId = randomUUID();
  const shipment = await h.command('dispatch.create', payload, { commandId, as: warehouse });
  let state = await h.invariant();
  assert.equal(state.invoices.length, 0);
  assert.equal(state.invoiceShipmentReviews.length, 1);
  const review = state.invoiceShipmentReviews[0];
  assert.deepEqual([review.orderId, review.shipmentId, review.code], [order.id, shipment.id, 'INVOICE_PRICE']);
  assert.match(review.message, /Price every source line/);
  const staffState = await (await h.request('/api/pier/state', { as: warehouse })).json();
  assert.deepEqual(staffState.invoiceShipmentReviews, []);
  const pricedOrder = state.orders.find(o => o.id === order.id);
  await h.command('order.price', { orderId: order.id, version: pricedOrder.version, lines: [{ orderLineId: order.lines[0].id, price: '9' }] });
  const taxReview = await h.command('invoice.retryShipment', { reviewId: review.id, version: review.version });
  assert.equal(taxReview.id, review.id);
  assert.equal(taxReview.code, 'INVOICE_TAX');
  assert.match(taxReview.message, /No owner tax table for this destination/);
  await h.restart();
  assert.deepEqual(await h.command('dispatch.create', payload, { commandId, as: warehouse }), shipment);
  state = await h.invariant();
  assert.deepEqual(state.invoiceShipmentReviews, [taxReview]);
  assert.deepEqual(state.invoices, []);
  assert.equal(state.orders.find(o => o.id === order.id).lines[0].dispatched, '2');
  await h.command('sales.taxTable', { state: 'OR', rate: '0', reason: 'Reviewed estimate' });
  const retry = { reviewId: taxReview.id, version: taxReview.version }, retryId = randomUUID();
  const invoice = await h.command('invoice.retryShipment', retry, { commandId: retryId });
  assert.equal(invoice.status, 'draft');
  assert.equal(invoice.shipmentId, shipment.id);
  assert.equal(invoice.lines[0].quantity, '2');
  assert.deepEqual(await h.command('invoice.retryShipment', retry, { commandId: retryId }), invoice);
  state = await h.invariant();
  assert.deepEqual(state.invoiceShipmentReviews, []);
  assert.equal(state.invoices.length, 1);
}

async function verifyChannelInvoicesStayInBooks(t) {
  const sold = [];
  const { h, b } = await invoiceStock(t, {
    outboundService(request) {
      assert.equal(new URL(request.url).hostname, 'shop.example.test');
      return Response.json({ products: [], orders: sold });
    },
  });
  await h.command('sales.taxTable', { state: 'CA', rate: '8', reason: 'Reviewed tax' });
  const channel = await h.command('channel.save', { provider: 'stall', name: 'Shop', baseUrl: 'https://shop.example.test', warehouse: 'North', credentials: { accessToken: 'synthetic-channel-fixture' } });
  const link = await h.command('channel.stallKey', { channelId: channel.id, version: channel.version, customerId: b.customer.id });
  const orderPayload = { customerId: b.customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US' }, lines: [{ itemId: b.item.id, quantity: '2', price: '10' }] };
  const channelOrder = await h.command('order.create', orderPayload, { as: `pier_channel=${link.key}` });
  assert.equal(channelOrder.routing.source, `channel:${channel.id}`);
  // The shop lists its order with what the buyer paid. Books enters nothing for it before that.
  sold.push({ id: 'shop-1', currency: 'usd', customerEmail: 'buyer@example.test', shippingCents: 0, totalCents: 2000, reservation: { id: channelOrder.id }, lines: [{ sku: b.item.sku, quantity: 2, unitCents: 1000 }], payment: { intentId: null, paidAt: channelOrder.createdAt } });
  await h.command('channel.sync', {});
  const nativeOrder = await h.command('order.create', orderPayload);
  const channelShipment = await h.command('dispatch.create', dispatch(channelOrder, 'Channel shipment', '1'));
  const nativeShipment = await h.command('dispatch.create', dispatch(nativeOrder, 'Native shipment', '1'));
  const state = await h.invariant();
  assert.deepEqual(state.invoices.map(invoice => invoice.shipmentId), [nativeShipment.id]);
  assert.deepEqual(state.invoiceShipmentReviews, []);
  const response = await h.request('/api/pier/books/export.csv');
  assert.equal(response.status, 200);
  const lines = (await response.text()).split('\r\n').filter(line => line.startsWith('"invoice"'));
  const [invoices, unbilled] = [true, false].map(billed => lines.filter(line => line.includes('PIER-INV-') === billed));
  assert.equal(unbilled.length, 1, 'goods that left without an authorized invoice are named, not dropped');
  assert.equal(invoices.length, 2,'Books exports the channel invoice total and its single line');
  const reference = id => `PIER-INV-${id.replaceAll('-', '').slice(0, 24)}`;
  assert.ok(invoices.every(line => line.includes(reference(channelShipment.id))));
  assert.match(unbilled.join(), new RegExp(`Goods of ${nativeOrder.reference} left with Native shipment, but their invoice ${state.invoices[0].reference} is not authorized yet`));
}
