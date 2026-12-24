import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { installation, basics } from './harness.mjs';
import { pantryInstallation } from './pantry-installation.mjs';

async function shortInvoice(pier, b, reference) {
  let po = await pier.command('po.draft', {
    supplierId: b.supplier.id, promiseDate: '2026-11-01', reason: 'Replenish bolts',
    lines: [{ itemId: b.item.id, quantity: '500', price: '4.20' }],
  });
  await pier.command('po.approve', { poId: po.id, version: po.version });
  po = await pier.command('po.commit', { poId: po.id, version: po.version });
  const poLineId = po.lines[0].id;
  const receive = quantity => pier.command('receipt.create', {
    poId: po.id, supplierReference: `Delivery ${reference}-${quantity}`,
    lines: [{ poLineId, locationId: b.source.id, quantity, cost: '4.20' }],
  });
  const receipt = await receive('480');
  const invoice = {
    poId: po.id, reference, date: '2026-10-27', quantityTolerancePercent: '0', priceTolerancePercent: '0',
    lines: [{ poLineId, quantity: '500', unitPrice: '4.20' }],
    documents: {
      invoice: { reference, original: 'Billed 500 bolts at USD 4.20', lines: [{ poLineId, quantity: '500', packSize: '1', unit: 'each' }] },
      bol: { reference: `BOL-${reference}`, original: 'Delivered 480 bolts', lines: [{ poLineId, quantity: '480', packSize: '1', unit: 'each' }] },
    },
  };
  const bill = await pier.command('supplierBill.save', invoice);
  return { po, receipt, receive, invoice, bill };
}

const credit = (bill) => ({
  id: bill.id, version: bill.version, receiptEvidence: bill.match.receiptEvidence,
  reference: 'CM-311', amount: '84.00', evidence: 'Credit memo CM-311 covers 20 undelivered bolts.',
});

test('BUY-004: a buyer releases the reviewed shortfall credit once and leaves later receipts billable', async t => {
  const pier = await installation();
  t.after(() => pier.close());
  const b = await basics(pier);
  const { po, receipt, receive, invoice, bill } = await shortInvoice(pier, b, '7731');
  assert.equal(bill.match.received, false);
  assert.equal(bill.creditOffer.payableTotal, '2016.000000000000');
  assert.equal(bill.creditOffer.amount, '84.000000000000');
  await pier.command('supplierBill.approve', credit(bill), { error: 'SUPPLIER_BILL_MATCH' });
  const held = await pier.command('supplierBill.hold', { id: bill.id, version: bill.version, reason: 'Waiting for the supplier credit memo' });
  const payload = credit(held);
  const entered = await fetch(pier.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': pier.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const session = await (await pier.request('/auth/session', { as })).json();
  const memberState = async () => {
    const response = await pier.request('/api/pier/state', { as });
    assert.equal(response.status, 200);
    return response.json();
  };
  await pier.command('role.set', { operatorId: session.operator.id, role: 'warehouse' });
  assert.deepEqual((await memberState()).supplierBills, []);
  await pier.command('supplierBill.releaseWithCredit', payload, { as, error: 'FORBIDDEN' });
  await pier.command('role.set', { operatorId: session.operator.id, role: 'buyer', visibility: { costs: false } });
  assert.deepEqual((await memberState()).supplierBills, []);
  await pier.command('supplierBill.releaseWithCredit', payload, { as, error: 'VISIBILITY' });
  await pier.command('role.set', { operatorId: session.operator.id, role: 'buyer' });
  const review = (await memberState()).supplierBills.find(row => row.id === bill.id);
  assert.deepEqual(review.creditOffer, bill.creditOffer);
  assert.equal(review.match.receiptEvidence, held.match.receiptEvidence);
  assert.equal((await pier.request('/api/pier/books/export.csv', { as })).status, 403);
  await pier.command('supplierBill.releaseWithCredit', { ...payload, amount: '83.99' }, { as, error: 'SUPPLIER_BILL_CREDIT' });
  await pier.command('supplierBill.releaseWithCredit', { ...payload, receiptEvidence: 'stale' }, { as, error: 'SUPPLIER_BILL_STALE' });
  const before = await pier.state();
  assert.equal(before.supplierBills[0].status, 'held');
  assert.equal(before.supplierBills[0].shortfallCredit, undefined);

  const commandId = randomUUID();
  const released = await pier.command('supplierBill.releaseWithCredit', payload, { as, commandId });
  assert.deepEqual(await pier.command('supplierBill.releaseWithCredit', payload, { as, commandId }), released);
  assert.equal(released.approval.actorId, session.operator.id);
  assert.equal(released.approval.supplier, undefined);
  assert.equal(released.approval.purchaseOrder, undefined);
  const buyerState = await memberState();
  assert.deepEqual(buyerState.supplierBills.find(row => row.id === bill.id).shortfallCredit, released.shortfallCredit);
  assert.deepEqual(buyerState.bookConnections, []);
  assert.deepEqual(buyerState.bookJobs, []);
  assert.equal(released.status, 'approved');
  assert.equal(released.readyToPay, true);
  assert.equal(released.total, '2100.000000000000');
  assert.deepEqual(released.documents, bill.documents);
  assert.deepEqual(released.lines, bill.lines);
  assert.deepEqual(released.shortfallCredit, {
    ...bill.creditOffer, reference: payload.reference, evidence: payload.evidence,
    actorId: session.operator.id, at: released.approval.at,
  });
  assert.deepEqual(released.match.lines[0].receiptAllocations.map(a => [a.receiptId, a.quantity]), [[receipt.id, '480']]);
  const after = await pier.invariant();
  assert.equal(after.supplierBills.length, 1);
  assert.deepEqual(after.receipts, before.receipts);
  assert.deepEqual(after.movements, before.movements);
  assert.deepEqual(after.purchaseOrders, before.purchaseOrders);
  const accounting = await pier.request('/api/pier/books/export.csv');
  assert.equal(accounting.status, 200);
  const csv = await accounting.text();
  assert.equal(csv.match(/"Bill total","Accounts Payable","1","","2016.00"/g)?.length, 1);
  assert.match(csv, /"Inventory Asset","480","2016.00"/);

  const other = await shortInvoice(pier, b, '7732');
  await pier.command('supplierBill.releaseWithCredit', { ...credit(other.bill), reference: 'cm-311' }, { error: 'SUPPLIER_BILL_CREDIT_DUPLICATE' });
  await other.receive('5');
  await pier.command('supplierBill.releaseWithCredit', { ...credit(other.bill), reference: 'CM-312' }, { error: 'SUPPLIER_BILL_STALE' });
  const finalReceipt = await receive('20');
  const overbilled = await pier.command('supplierBill.save', { ...invoice, reference: '7731-OVERBILLED', documents: null });
  assert.equal(overbilled.match.lines[0].quantityDifference, '480');
  assert.equal(overbilled.match.lines[0].unreceivedQuantity, '0', 'the PO is fully received, including units already invoiced');
  assert.equal(overbilled.creditOffer, null);
  await pier.command('supplierBill.releaseWithCredit', { ...credit(overbilled), amount: '2016.00', reference: 'CM-313' }, { error: 'SUPPLIER_BILL_CREDIT' });
  const second = await pier.command('supplierBill.save', {
    ...invoice, reference: '7731-FINAL', documents: null, lines: [{ poLineId: po.lines[0].id, quantity: '20', unitPrice: '4.20' }],
  });
  assert.equal(second.match.lines[0].previouslyBilledQuantity, '480');
  assert.deepEqual(second.match.lines[0].receiptAllocations.map(a => a.receiptId), [finalReceipt.id]);
  assert.equal((await pier.command('supplierBill.approve', {
    id: second.id, version: second.version, receiptEvidence: second.match.receiptEvidence,
  })).status, 'approved');
});

test('BUY-004: local Pantry reads back one $2,016 payable after the $84 credit and replay', async t => {
  const pantry = await pantryInstallation();
  t.after(() => pantry.close());
  await pantry.command('chart.start', {});
  const inventory = await pantry.command('account.save', { code: '1300', name: 'Inventory Asset', type: 'asset', subtype: 'other' });
  const cogs = await pantry.command('account.save', { code: '5000', name: 'Cost of Goods Sold', type: 'expense', subtype: 'other' });
  const revenue = (await pantry.view('state')).accounts.find(a => a.code === '4000');
  const pier = await installation({
    async outboundService(request) {
      return fetch(request.url, {
        method: request.method,
        headers: Object.fromEntries([...request.headers].filter(([key]) => !['transfer-encoding', 'content-length', 'host', 'connection'].includes(key))),
        ...(request.method === 'GET' ? {} : { body: await request.arrayBuffer() }),
      });
    },
  });
  t.after(() => pier.close());
  const b = await basics(pier);
  const { bill, receipt } = await shortInvoice(pier, b, '7731');
  const credential = await pantry.command('integration.create', { name: 'Pier', scopes: ['contacts:write', 'invoices:write', 'bills:write', 'journals:write', 'documents:write', 'payments:read', 'payments:write', 'reports:read', 'post'] });
  await pier.command('book.connect', { baseUrl: pantry.origin, integrationToken: credential.token, inventoryAccountId: inventory.id, cogsAccountId: cogs.id, revenueAccountId: revenue.id, taxCode: 'exempt' });
  assert.equal((await pantry.view('sales')).bills.length, 0);

  const payload = credit(bill), commandId = randomUUID();
  await pier.command('supplierBill.releaseWithCredit', payload, { commandId });
  await pier.command('book.sync', {}); await pantry.keepBoth(); await pier.command('book.sync', {});
  const first = (await pantry.view('sales')).bills;
  assert.equal(first.length, 1);
  assert.deepEqual([first[0].total_cents, first[0].open_cents], [201600, 201600]);
  assert.deepEqual([first[0].received, first[0].ready_to_pay], [1, 1]);
  const attachment = first[0].documents.find(d => d.name.endsWith('-approved-invoice.txt'));
  assert.ok(attachment);
  const source = await (await fetch(pantry.origin + '/api/pantry/integration/v1/documents/' + attachment.id, {
    headers: { authorization: `Bearer ${credential.token}` },
  })).json();
  assert.deepEqual([source.total, source.shortfallCredit.amount, source.shortfallCredit.reference], ['2100.000000000000', '84.000000000000', 'CM-311']);
  assert.deepEqual(source.documents, bill.documents);
  assert.equal(source.approval.match.lines[0].receiptAllocations[0].receiptId, receipt.id);

  await pier.command('supplierBill.releaseWithCredit', payload, { commandId });
  await pier.command('book.sync', {});
  const replay = (await pantry.view('sales')).bills;
  assert.deepEqual(replay.map(r => [r.id, r.open_cents]), [[first[0].id, 201600]]);
  const state = await pier.state();
  const jobs = state.bookJobs.filter(j => j.kind === 'bill');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].remoteId, first[0].id);
  assert.equal(jobs[0].open, '2016.00');
  assert.equal(jobs[0].paid, '0.00');
});
