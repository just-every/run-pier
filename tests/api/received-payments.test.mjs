import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { installation, basics, buy, receive } from './harness.mjs';

const authorize = async (h, order, reference, quantity) => {
  const shipment = await h.command('dispatch.create', { orderId: order.id, shipmentReference: reference, lines: [{ orderLineId: order.lines[0].id, quantity }] });
  let invoice = (await h.state()).invoices.find(i => i.shipmentId === shipment.id);
  invoice = await h.command('invoice.review', { invoiceId: invoice.id, version: invoice.version });
  return h.command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version });
};
const wholesaler = async (t, options = {}) => {
  const h = await installation({ now: '2026-11-06T12:00:00.000Z', ...options }); t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '10'), '10');
  await h.command('sales.taxTable', { state: 'OR', rate: '0', reason: 'No sales tax in Oregon' });
  await h.command('invoice.policy', { customerId: b.customer.id, mode: 'shipment', terms: { kind: 'net30' }, reason: 'Invoice each shipment' });
  const order = await h.command('order.create', { customerId: b.customer.id, shipTo: { state: 'OR', country: 'US' }, lines: [{ itemId: b.item.id, quantity: '5', price: '10' }] });
  return { h, b, order };
};

test('PIER-012: an owner takes invoices, credits, payments and open work to another service as plain tables', async t => {
  const { h, b, order } = await wholesaler(t);
  const invoice = await authorize(h, order, 'First', '2');
  let credit = await h.command('invoice.credit.draft', { invoiceId: invoice.id, kind: 'price', reason: '=Agreed, "short" measure', lines: [{ invoiceLineId: invoice.lines[0].id, amount: '4.50' }] });
  credit = await h.command('invoice.credit.review', { creditId: credit.id, version: credit.version });
  await h.command('invoice.credit.authorize', { creditId: credit.id, version: credit.version });
  const { version } = (await h.state()).invoices.find(row => row.id === invoice.id);
  await h.command('payment.received', { invoiceId: invoice.id, version, amount: '5.25', method: 'bank', reference: 'STATEMENT-7', receivedOn: '2026-11-06' });
  const list = async (name, options) => (await h.request(`/api/pier/lists/${name}.csv`, options)).text();
  const rows = async name => (await list(name)).trim().split('\r\n').slice(1);
  assert.deepEqual(await rows('invoices'), [`"${invoice.reference}","${b.customer.name}","${order.reference}","2026-11-06","2026-12-06","authorized","USD","20.00","4.50","5.25","10.25"`]);
  assert.match((await rows('credits'))[0], /"'=Agreed, ""short"" measure","4\.50","USD"$/);
  assert.match((await rows('payments'))[0], /"2026-11-06","bank","STATEMENT-7","5\.25","USD","succeeded"$/);
  assert.match((await rows('open-orders'))[0], /"3","each","10","USD"$/);
  assert.equal((await h.request('/api/pier/lists/everything.csv')).status, 409);
  assert.notEqual((await h.request('/api/pier/lists/invoices.csv', { as: '' })).status, 200);
});

test('PRINT-001: an owner without a payment connection emails invoices and statements that say where to pay', async t => {
  const mail = [];
  const { h, b, order } = await wholesaler(t, {
    bindings: { MAIL_PROVIDER: 'resend', MAIL_FROM: 'sales@example.test', MAIL_API_KEY: 'synthetic-pier-1' },
    outboundService: async request => { mail.push(await request.json()); return Response.json({ id: `synthetic-pier-${mail.length}` }); },
  });
  await h.command('business.save', { name: 'Harbor Wholesale', address: '30 Dock Road', shipTo: {} });
  const invoice = await authorize(h, order, 'First', '2');
  const make = (kind, sourceId) => h.command('print.generate', { kind, sourceId });
  const send = (document, options) => h.command('print.send', { documentId: document.id, version: document.version, recipient: 'buyer@example.test' }, options);
  await send(await make('invoice', invoice.id), { error: 'REMIT_TO' });
  await send(await make('customer-statement', b.customer.id), { error: 'REMIT_TO' });
  for (const kind of ['invoice', 'customer-statement']) {
    const template = (await h.state()).businessTemplates.find(row => row.kind === kind);
    await h.command('print.template.save', { ...template, remitTo: 'Harbor Bank, account ending 0042' });
  }
  const document = await make('invoice', invoice.id), statement = await make('customer-statement', b.customer.id);
  assert.equal((await send(document)).pdf, document.pdf);
  await send(statement);
  assert.deepEqual(mail.map(message => message.to), [['buyer@example.test'], ['buyer@example.test']]);
  assert.equal(document.rendered.company.remitTo, 'Harbor Bank, account ending 0042');
  assert.ok((await h.state()).deliveries.filter(row => row.phase === 'sent').length === 2);
  await h.command('payment.received', { invoiceId: invoice.id, version: invoice.version, amount: '5.00', receivedOn: '2026-11-06', method: 'check', reference: '1041' });
  await send(document, { error: 'DOCUMENT_BALANCE' });
  await send(statement, { error: 'DOCUMENT_BALANCE' });
  await send(await make('customer-statement', b.customer.id));
  await h.command('payment.configure', { consent: true, mode: 'test', secretKey: 'synthetic-pier-2', webhookSecret: 'synthetic-pier-3' });
  await send(await make('invoice', invoice.id), { error: 'PAY_LINK' });
  assert.equal(mail.length, 3);
});

test('PAY-001: a bank transfer an owner saw arrive settles its invoice, frees credit and can be taken back', async t => {
  const { h, b, order } = await wholesaler(t);
  const first = await authorize(h, order, 'First', '2'), second = await authorize(h, order, 'Second', '1');
  const transfer = { invoiceId: first.id, version: first.version, amount: '12.50', receivedOn: '2026-11-05', method: 'bank', reference: 'ACH 4471' };
  const refused = [
    [{ amount: '20.01' }, 'PAYMENT_AMOUNT'], [{ amount: '0' }, 'PAYMENT_AMOUNT'], [{ amount: '1.005' }, 'PAYMENT_AMOUNT'],
    [{ receivedOn: '2026-11-07' }, 'PAYMENT_DATE'], [{ method: 'card' }, 'PAYMENT_METHOD'], [{ reference: ' ' }, 'INPUT'], [{ version: first.version - 1 }, 'STALE'],
  ];
  for (const [change, error] of refused) await h.command('payment.received', { ...transfer, ...change }, { error });
  assert.equal((await h.state()).invoicePayments.length, 0);

  const commandId = randomUUID();
  const part = await h.command('payment.received', transfer, { commandId });
  assert.deepEqual(await h.command('payment.received', transfer, { commandId }), part, 'a repeated request records the money once');
  let state = await h.state(), invoice = state.invoices.find(i => i.id === first.id);
  assert.equal(invoice.balance, '7.500000000000');
  assert.equal(state.customerBalances[b.customer.id].USD, '17.500000000000');
  await h.command('payment.received', { ...transfer, version: invoice.version, amount: '7.50' }, { error: 'PAYMENT_DUPLICATE' });
  await h.command('payment.received', { ...transfer, version: invoice.version, amount: '7.50', receivedOn: '2026-11-06' });
  await h.command('payment.received', { ...transfer, invoiceId: second.id, version: second.version, amount: '10.00', receivedOn: '2026-11-06' });
  state = await h.state(); invoice = state.invoices.find(i => i.id === first.id);
  assert.deepEqual(state.invoices.map(i => i.balance), ['0.000000000000', '0.000000000000']);
  await h.command('invoice.void', { invoiceId: first.id, version: invoice.version, reason: 'Paid originals stay' }, { error: 'INVOICE_PAID' });

  const wrong = state.invoicePayments.find(p => p.invoiceId === second.id);
  await h.command('payment.received.reverse', { paymentId: wrong.id, version: wrong.version, reason: 'Belongs to another shop' });
  await h.command('payment.received.reverse', { paymentId: wrong.id, version: wrong.version + 1, reason: 'Again' }, { error: 'PAYMENT_STATE' });
  state = await h.state();
  assert.equal(state.invoicePayments.length, 3, 'the reversed entry stays in the record');
  assert.equal(state.customerBalances[b.customer.id].USD, '10.000000000000');
  const open = state.invoices.find(i => i.id === second.id);
  await h.command('invoice.void', { invoiceId: second.id, version: open.version, reason: 'Nothing was paid on it' });
});
