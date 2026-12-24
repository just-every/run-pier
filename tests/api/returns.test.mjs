import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { installation, basics, buy, receive } from './harness.mjs';
import { pantryInstallation } from './pantry-installation.mjs';

test('one-scan returns restock, quarantine and write off actual dispatches with native Pantry credits and exact costs', async () => {
  const pantry = await pantryInstallation();
  let pier, loseCreditResponse = false;
  try {
    await pantry.command('chart.start', {});
    const inventory = await pantry.command('account.save', { code: '1300', name: 'Inventory Asset', type: 'asset', subtype: 'other' });
    const cogs = await pantry.command('account.save', { code: '5000', name: 'Cost of Goods Sold', type: 'expense', subtype: 'other' });
    const damage = await pantry.command('account.save', { code: '5100', name: 'Damaged stock', type: 'expense', subtype: 'other' });
    const revenue = (await pantry.view('state')).accounts.find(a => a.code === '4000');
    pier = await installation({ async outboundService(request) {
      assert.equal(new URL(request.url).origin, pantry.origin);
      const body = request.method === 'GET' ? undefined : await request.arrayBuffer();
      const isCredit = request.method === 'POST' && request.url.endsWith('/integration/v1/invoices') && JSON.parse(new TextDecoder().decode(body)).kind === 'credit';
      const response = await fetch(request.url, { method: request.method, headers: Object.fromEntries([...request.headers].filter(([key]) => !['transfer-encoding', 'content-length', 'host', 'connection'].includes(key))), redirect: 'manual', ...(body ? { body } : {}) });
      if (loseCreditResponse && isCredit) { loseCreditResponse = false; await response.text(); throw new Error('Synthetic response loss after Pantry saved a credit'); }
      return response;
    } });
    const b = await basics(pier), po = await buy(pier, b, '12');
    await receive(pier, b, po, '12');
    const bill = await pier.command('supplierBill.save', { poId: po.id, reference: 'METALS-RETURN-STOCK', date: new Date().toISOString().slice(0, 10), quantityTolerancePercent: '0', priceTolerancePercent: '0', lines: [{ poLineId: po.lines[0].id, quantity: '12', unitPrice: '0.25' }] });
    await pier.command('supplierBill.approve', { id: bill.id, version: bill.version, receiptEvidence: bill.match.receiptEvidence });
    const credential = await pantry.command('integration.create', { name: 'Pier', scopes: ['contacts:write', 'invoices:write', 'bills:write', 'journals:write', 'documents:write', 'payments:read', 'payments:write', 'reports:read', 'post'] });
    const accounts = { baseUrl: pantry.origin, inventoryAccountId: inventory.id, cogsAccountId: cogs.id, revenueAccountId: revenue.id, writeOffAccountId: damage.id, taxCode: 'exempt' };
    const connected = await pier.command('book.connect', { ...accounts, integrationToken: credential.token });
    await pantry.keepBoth(); await pier.command('book.sync', {});
    const defaultReason = { code: 'damaged', accountId: damage.id, approvalLimit: '0', approvedBy: connected.approvedBy, approvedAt: connected.writeOffReasons[0].approvedAt };
    assert.deepEqual(connected.writeOffReasons, [defaultReason]);
    assert.deepEqual((await pier.state()).bookConnections[0].writeOffReasons, [defaultReason]);
    const business = async () => {
      const state = await pier.invariant();
      const response = await pier.request('/api/pier/export');
      assert.equal(response.status, 200);
      const exported = await response.json();
      return { returns: state.returns, movements: state.movements, positions: state.positions,
        reservations: state.reservations, shipments: state.shipments, orders: state.orders,
        jobs: state.bookJobs, connections: state.bookConnections, commands: exported.commands };
    };
    const refusedWithoutEffects = async (type, payload, error, options = {}) => {
      const before = await business();
      await pier.command(type, payload, { ...options, error });
      assert.deepEqual(await business(), before, `${type}: ${error} changes no business records or successful command results`);
    };
    const order = await pier.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '4', price: '2' }] });
    const shipment = await pier.command('dispatch.create', { orderId: order.id, shipmentReference: 'SYNTHETIC-RETURN-LABEL', lines: [{ orderLineId: order.lines[0].id, quantity: '4' }] });
    const lookup = async code => {
      const response = await pier.request(`/api/pier/returns/lookup?code=${encodeURIComponent(code)}`);
      assert.equal(response.status, 200);
      return response.json();
    };
    const label = await lookup(order.reference), item = await lookup(b.item.barcode);
    assert.deepEqual(label.map(r => r.shipmentLineId), [shipment.lines[0].id]);
    assert.deepEqual(item, label);
    const destination = { locationId: b.destination.id, binCode: b.destination.name, reason: 'Customer ordered too many', condition: 'sellable', disposition: 'restock' };
    const intakeId = randomUUID();
    loseCreditResponse = true;
    const restocked = await pier.command('return.scan', { code: b.item.barcode, ...destination }, { commandId: intakeId });
    assert.equal(restocked.status, 'restocked');
    let state = await pier.invariant();
    assert.equal(state.positions.find(p => p.itemId === b.item.id && p.locationId === b.destination.id && p.status === 'sellable').available, '1');
    assert.equal(state.bookJobs.find(j => j.key === `credit:${restocked.id}`).status, 'uncertain');
    await pier.command('return.scan', { code: b.item.barcode, ...destination }, { commandId: intakeId });
    await pier.command('book.sync', {});
    state = await pier.state();
    assert.equal(state.returns.length, 1);
    assert.equal(state.bookJobs.find(j => j.key === `credit:${restocked.id}`).status, 'posted');
    let sales = await pantry.view('sales');
    assert.equal(sales.invoices.filter(i => i.kind === 'credit').length, 1);
    const invoice = sales.invoices.find(i => i.kind === 'invoice');
    const credit = sales.invoices.find(i => i.kind === 'credit');
    assert.equal(credit.credit_for, invoice.id); assert.equal(credit.total_cents, 200); assert.equal(credit.status, 'issued');
    assert.equal(invoice.open_cents, 600);
    // An order label needs a deliberate line/quantity confirmation, then posts without a second item scan.
    const fromLabel = { code: order.reference, shipmentId: shipment.id, shipmentLineId: shipment.lines[0].id, quantity: '1', ...destination, condition: 'damaged', disposition: 'writeoff', reasonCode: 'damaged', approveWriteOff: true, reason: 'Crushed in transit' };
    for (const reason of [undefined, '', '   ']) {
      await refusedWithoutEffects('return.scan', { ...fromLabel, reason }, 'INPUT');
    }
    await refusedWithoutEffects('return.scan', { ...fromLabel, reasonCode: 'unknown' }, 'WRITE_OFF_REASON');
    // One dispatched unit cost USD 0.25, so the omitted limit must require exact owner consent.
    await refusedWithoutEffects('return.scan', { ...fromLabel, reasonCode: undefined, approveWriteOff: undefined }, 'WRITE_OFF_APPROVAL');
    await refusedWithoutEffects('return.scan', { ...fromLabel, approveWriteOff: 'true' }, 'WRITE_OFF_APPROVAL');
    await pier.command('book.connect', { ...accounts, writeOffApprovalLimit: '0.10' });
    const beforeRefusal = await pier.state();
    await pier.command('return.scan', { ...fromLabel, disposition: 'restock' }, { error: 'RETURN_CONDITION' });
    const refused = await pier.state(); assert.equal(refused.returns.length, beforeRefusal.returns.length); assert.equal(refused.movements.length, beforeRefusal.movements.length);
    await pier.command('return.scan', { ...fromLabel, reasonCode: 'unknown' }, { error: 'WRITE_OFF_REASON' });
    await pier.command('return.scan', { ...fromLabel, approveWriteOff: false }, { error: 'WRITE_OFF_APPROVAL' });
    assert.equal((await pier.state()).movements.length, beforeRefusal.movements.length);
    const writeOffId = randomUUID();
    const defaultCodeWriteOff = { ...fromLabel, reasonCode: undefined };
    const writtenoff = await pier.command('return.scan', defaultCodeWriteOff, { commandId: writeOffId });
    assert.equal(writtenoff.status, 'writtenoff'); assert.equal(writtenoff.writeOffCostTotal, '0.250000000000');
    assert.equal(writtenoff.writeOffReason.code, 'damaged');
    assert.equal(writtenoff.writeOffReason.accountId, damage.id);
    assert.equal(writtenoff.writeOffReason.approvalLimit, '0.1');
    assert.ok(writtenoff.writeOffApprovedBy);
    assert.equal(writtenoff.writeOffApprovedBy, connected.approvedBy);
    const afterWriteOff = await business();
    assert.deepEqual(await pier.command('return.scan', defaultCodeWriteOff, { commandId: writeOffId }), writtenoff);
    assert.deepEqual(await business(), afterWriteOff, 'Replaying an approved write-off adds no stock or accounting effects');
    await pier.command('return.scan', { ...fromLabel, quantity: '3' }, { error: 'RETURN_LIMIT' });
    // A receiver lacking inspection authority cannot make the same scan sellable.
    const entered = await fetch(`${pier.origin}/auth/dev/enter?as=member`, { redirect: 'manual', headers: { 'x-rer-dev-key': pier.devKey } });
    assert.equal(entered.status, 303);
    const cookie = entered.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
    const session = await (await pier.request('/auth/session', { as: cookie })).json();
    await pier.command('role.set', { operatorId: session.operator.id, role: 'operator' });
    const waiting = await pier.command('return.scan', { code: b.item.barcode, ...destination }, { as: cookie });
    assert.equal(waiting.status, 'quarantine'); assert.equal(waiting.inspectedBy, undefined);
    await pier.command('return.inspect', { returnId: waiting.id, version: waiting.version, ...destination }, { as: cookie, error: 'FORBIDDEN' });
    state = await pier.invariant();
    assert.equal(state.positions.find(p => p.locationId === b.destination.id && p.status === 'sellable').quantity, '1');
    assert.equal(state.positions.find(p => p.locationId === b.destination.id && p.status === 'quarantine').quantity, '1');
    await pier.command('return.inspect', { returnId: waiting.id, version: waiting.version, ...destination });
    const quarantined = await pier.command('return.scan', { ...fromLabel, code: shipment.reference, disposition: 'writeoff', reason: 'Damaged packaging pending review' }, { as: cookie });
    assert.equal(quarantined.status, 'quarantine');
    assert.equal(quarantined.inspectedBy, undefined);
    assert.equal(quarantined.writeOffAccountId, undefined, 'An unauthorized damaged scan cannot post a write-off');
    await pier.command('book.sync', {}); await pier.command('book.sync', {});
    state = await pier.invariant(); sales = await pantry.view('sales');
    assert.equal(state.positions.find(p => p.locationId === b.destination.id && p.status === 'sellable').quantity, '2');
    assert.equal(state.positions.find(p => p.locationId === b.destination.id && p.status === 'quarantine').quantity, '1');
    assert.equal(sales.invoices.filter(i => i.kind === 'credit').length, 4);
    assert.equal(sales.invoices.find(i => i.kind === 'invoice').open_cents, 0);
    assert.equal(state.orders.find(o => o.id === order.id).books.credited, '8.000000000000');
    assert.equal(state.orders.find(o => o.id === order.id).books.status, 'reconciled');
    const tb = await pantry.view('reports/trial-balance');
    assert.equal(tb.balanced, true); assert.equal(tb.rows.find(r => r.id === inventory.id).net, 275);
    // Pantry omits zero-net accounts from trial balance; its general ledger
    // proves both the original COGS and all four reversals, rather than treating a missing row as zero.
    const cogsLedger = await pantry.view(`reports/general-ledger?from=2000-01-01&to=${new Date().toISOString().slice(0, 10)}&account=${encodeURIComponent(cogs.id)}`);
    const cogsAccount = cogsLedger.accounts.find(a => a.id === cogs.id);
    assert.ok(cogsAccount);
    assert.equal(cogsAccount.rows.reduce((n, r) => n + r.debit_cents, 0), 100);
    assert.equal(cogsAccount.rows.reduce((n, r) => n + r.credit_cents, 0), 100);
    assert.equal(cogsAccount.closing, 0); assert.equal(tb.rows.find(r => r.id === damage.id).net, 25);
    assert.equal(state.bookJobs.find(j => j.key === 'inventory-reconciliation').status, 'reconciled');
    assert.equal(state.bookJobs.filter(j => ['review', 'uncertain'].includes(j.status)).length, 0);
    const inspectWriteOff = { returnId: quarantined.id, version: quarantined.version, condition: 'damaged', disposition: 'writeoff', reason: 'Owner inspected damaged packaging', reasonCode: 'damaged', approveWriteOff: false };
    for (const reason of [undefined, '', '   ']) {
      await refusedWithoutEffects('return.inspect', { ...inspectWriteOff, reason }, 'INPUT');
    }
    await refusedWithoutEffects('return.inspect', { ...inspectWriteOff, reasonCode: 'unknown' }, 'WRITE_OFF_REASON');
    await refusedWithoutEffects('return.inspect', inspectWriteOff, 'WRITE_OFF_APPROVAL');
    await pier.command('role.set', { operatorId: session.operator.id, role: 'warehouse' });
    await refusedWithoutEffects('return.inspect', { ...inspectWriteOff, approveWriteOff: true }, 'WRITE_OFF_APPROVAL', { as: cookie });
    const equalityConnection = await pier.command('book.connect', { ...accounts, writeOffApprovalLimit: '0.25' });
    assert.equal(equalityConnection.writeOffReasons[0].approvalLimit, '0.25');
    const inspectionId = randomUUID();
    const equalWriteOff = await pier.command('return.inspect', inspectWriteOff, { commandId: inspectionId });
    assert.equal(equalWriteOff.status, 'writtenoff');
    assert.equal(equalWriteOff.quantity, '1');
    assert.equal(equalWriteOff.writeOffCostTotal, '0.250000000000');
    assert.equal(equalWriteOff.writeOffReason.approvalLimit, '0.25');
    assert.equal(equalWriteOff.writeOffReason.accountId, damage.id);
    assert.equal(equalWriteOff.writeOffApprovedBy, connected.approvedBy);
    const afterEquality = await business();
    assert.deepEqual(await pier.command('return.inspect', inspectWriteOff, { commandId: inspectionId }), equalWriteOff);
    assert.deepEqual(await business(), afterEquality, 'Equality inspection replay preserves the one write-off');
    await pier.command('book.sync', {}); await pier.command('book.sync', {});
    state = await pier.invariant();
    assert.equal(state.returns.find(r => r.id === writtenoff.id).writeOffReason.approvalLimit, '0.1', 'Later settings do not rewrite the earlier approved return');
    assert.equal(state.bookJobs.filter(j => j.key === `return-writeoff:${equalWriteOff.id}`).length, 1);
    assert.equal(state.bookJobs.find(j => j.key === `return-writeoff:${equalWriteOff.id}`).status, 'posted');
    assert.equal((await pantry.view('sales')).invoices.filter(i => i.kind === 'credit').length, 4);
    const finalBalance = await pantry.view('reports/trial-balance');
    assert.equal(finalBalance.balanced, true);
    assert.equal(finalBalance.rows.find(r => r.id === inventory.id).net, 250);
    assert.equal(finalBalance.rows.find(r => r.id === damage.id).net, 50);
    const damageLedger = await pantry.view(`reports/general-ledger?from=2000-01-01&to=${new Date().toISOString().slice(0, 10)}&account=${encodeURIComponent(damage.id)}`);
    const damageAccount = damageLedger.accounts.find(a => a.id === damage.id);
    assert.equal(damageAccount.rows.reduce((n, r) => n + r.debit_cents, 0), 50);
    assert.equal(damageAccount.rows.reduce((n, r) => n + r.credit_cents, 0), 0);
    assert.equal(damageAccount.closing, 50);
  } finally { await pier?.close(); await pantry.close(); }
});

test('customer terms, currency aging and invoice representatives retain their own source history', async t => {
  const now = '2026-10-15T12:00:00Z';
  const h = await installation({ now }); t.after(() => h.close());
  const b = await basics(h);
  const rep = await h.command('salesRep.save', { name: 'synthetic-pier-outside-rep', kind: 'outside' });
  const nextRep = await h.command('salesRep.save', { name: 'synthetic-pier-next-rep', kind: 'outside' });
  let customer = await h.command('customer.profile', { customerId: b.customer.id, version: b.customer.version, contacts: ['Accounts contact'], addresses: ['Synthetic delivery address'], paymentTerms: { kind: 'net30' }, reason: 'Reviewed customer terms' });
  customer = await h.command('customer.rep', { customerId: customer.id, version: customer.version, salesRepId: rep.id, reason: 'Assigned outside representative' });
  await h.command('sales.taxTable', { state: 'CA', rate: '0', reason: 'Reviewed synthetic no-tax table' });
  const today = now.slice(0, 10), day = n => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
  const invoices = [], orders = [];
  for (const days of [0, 1, 31, 61, 91]) {
    let order = await h.command('order.create', { customerId: customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US' }, lines: [{ itemId: b.item.id, quantity: '1', price: '10' }] });
    assert.equal(order.salesRepId, rep.id); orders.push(order);
    await h.command('invoice.policy', { orderId: order.id, mode: 'prepay', reason: 'Reviewed prepayment' });
    let invoice = await h.command('invoice.draft', { orderId: order.id, invoiceDate: day(days + 30) });
    assert.equal(invoice.dueDate, day(days)); assert.equal(invoice.salesRepId, rep.id);
    invoice = await h.command('invoice.review', { invoiceId: invoice.id, version: invoice.version });
    invoice = await h.command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version }); invoices.push(invoice);
  }
  const current = (await h.state()).orders.find(o => o.id === orders[0].id);
  await h.command('order.salesRep', { orderId: current.id, version: current.version, salesRepId: nextRep.id, reason: 'Audited per-order reassignment' });
  const s = await h.state(), profile = s.customerProfiles.find(p => p.customerId === customer.id);
  assert.deepEqual(profile.aging.USD, { current: '10.000000000000', '1-30': '10.000000000000', '31-60': '10.000000000000', '61-90': '10.000000000000', over90: '10.000000000000' });
  assert.equal(profile.balance.USD, '50.000000000000');
  assert.equal(s.invoices.find(i => i.id === invoices[0].id).salesRepId, rep.id, 'an order reassignment does not rewrite an authorized invoice');
  assert.equal(s.orders.find(o => o.id === current.id).repHistory.at(-1).reason, 'Audited per-order reassignment');
  let cadOrder = await h.command('order.create', { customerId: customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US' }, lines: [{ itemId: b.item.id, quantity: '1', price: '10' }] });
  cadOrder = await h.command('order.salesRep', { orderId: cadOrder.id, version: cadOrder.version, salesRepId: nextRep.id, reason: 'Rep for this invoice' });
  await h.command('invoice.policy', { orderId: cadOrder.id, mode: 'prepay', reason: 'Reviewed CAD prepayment' });
  let cad = await h.command('invoice.draft', { orderId: cadOrder.id, currency: 'CAD', usdRate: '0.75', unitPrices: [{ orderLineId: cadOrder.lines[0].id, price: '12' }], priceReason: 'Reviewed CAD price', terms: { kind: 'dueReceipt' } });
  cad = await h.command('invoice.review', { invoiceId: cad.id, version: cad.version }); await h.command('invoice.authorize', { invoiceId: cad.id, version: cad.version });
  const last = await h.state(), separated = last.customerProfiles.find(p => p.customerId === customer.id);
  assert.equal(separated.aging.CAD.current, '12.000000000000'); assert.equal(separated.balance.USD, '50.000000000000');
  assert.equal(last.invoices.find(i => i.id === cad.id).salesRepId, nextRep.id);
  const entered = await fetch(`${h.origin}/auth/dev/enter?as=member`, { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  const cookie = entered.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  assert.deepEqual((await (await h.request('/api/pier/state', { as: cookie })).json()).customerProfiles, []);
  await h.command('salesRep.save', { name: 'Denied', kind: 'outside' }, { as: cookie, error: 'FORBIDDEN' });
});
