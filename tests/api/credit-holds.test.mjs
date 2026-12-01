import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { basics, buy, installation, receive } from './harness.mjs';

test('wholesale credit holds use native receivables and only an owner can override a single order', async t => {
  await verifyOverdueAndLimitHolds(t);
  await verifyCadQuoteCreditHold(t);
});

async function verifyOverdueAndLimitHolds(t) {
  const h = await installation({ now: '2026-10-15T12:00:00Z' });
  t.after(() => h.close());
  const b = await basics(h);
  const payload = (price, customerId = b.customer.id) => ({
    customerId, warehouse: 'North', shipTo: { state: 'CA', country: 'US' },
    lines: [{ itemId: b.item.id, quantity: '1', price }],
  });
  await h.command('sales.taxTable', { state: 'CA', rate: '0', reason: 'Synthetic no-tax sale' });
  const billed = await h.command('order.create', payload('60'));
  await h.command('invoice.policy', { orderId: billed.id, mode: 'prepay', reason: 'Reviewed terms' });
  let invoice = await h.command('invoice.draft', { orderId: billed.id, invoiceDate: '2026-10-14' });
  invoice = await h.command('invoice.review', { invoiceId: invoice.id, version: invoice.version });
  invoice = await h.command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version });
  assert.equal(invoice.dueDate, '2026-10-14');
  let credit = await h.command('invoice.credit.draft', {
    invoiceId: invoice.id, kind: 'price', reason: 'Reviewed price adjustment',
    lines: [{ invoiceLineId: invoice.lines[0].id, amount: '10.00' }],
  });
  credit = await h.command('invoice.credit.review', { creditId: credit.id, version: credit.version });
  await h.command('invoice.credit.authorize', { creditId: credit.id, version: credit.version });
  const receipt = await receive(h, b, await buy(h, b), '10');

  const policy = { customerId: b.customer.id, version: b.customer.version, creditLimit: '100', holdOverdue: false, reason: 'Reviewed limit' };
  let customer = await h.command('customer.creditPolicy', policy);
  const atLimit = await h.command('order.create', payload('50'));
  assert.equal(atLimit.creditHeld, false);
  assert.equal(atLimit.lines[0].reserved, '1');
  const overLimit = await h.command('order.create', payload('50.01'));
  assert.deepEqual(overLimit.creditHold.reasons, ['Credit limit exceeded.']);
  assert.equal(overLimit.creditHold.balance, '50.000000000000');
  assert.equal(overLimit.creditHold.exposure, '100.010000000000');
  const unpriced = await h.command('order.create', payload(undefined));
  assert.deepEqual(unpriced.creditHold.reasons, ['Order total is unpriced.']);
  assert.equal(unpriced.lines[0].reserved, '0');

  customer = await h.command('customer.creditPolicy', { ...policy, version: customer.version, creditLimit: null, holdOverdue: true });
  let held = await h.command('order.create', payload('20'));
  assert.equal(held.creditHeld, true);
  assert.equal(held.lines[0].reserved, '0');
  assert.equal(held.creditHold.overdue, '50.000000000000');
  assert.deepEqual(held.creditHold.reasons, ['Customer has overdue invoices.']);
  const originalVersion = held.version;
  held = await h.command('order.reroute', { orderId: held.id, version: originalVersion, warehouse: 'North', reason: 'Confirm order routing' });
  assert.ok(held.version > originalVersion);
  assert.equal(held.lines[0].reserved, '0');
  const other = await h.command('party.save', { name: 'Another wholesaler', kind: 'customer' });
  assert.equal((await h.command('order.create', payload('20', other.id))).lines[0].reserved, '1');

  const before = await h.invariant();
  assert.equal(before.reservations.filter(r => [held.id, overLimit.id].includes(r.orderId)).length, 0);
  await h.command('order.reserve', { orderId: held.id }, { error: 'CREDIT_HOLD' });
  await h.command('dispatch.create', { orderId: held.id, shipmentReference: 'Held shipment', lines: [{ orderLineId: held.lines[0].id, quantity: '1' }] }, { error: 'CREDIT_HOLD' });
  await h.command('order.repromise', { orderId: held.id, version: held.version }, { error: 'CREDIT_HOLD' });
  await h.command('order.confirm', { orderId: held.id, version: held.version, recipient: 'buyer@example.test' }, { error: 'CREDIT_HOLD' });
  await h.command('print.generate', { kind: 'order-confirmation', sourceId: held.id }, { error: 'CREDIT_HOLD' });
  const nativeExit = await h.request('/api/pier/native-export');
  assert.equal(nativeExit.status, 409);
  assert.equal((await nativeExit.json()).error.code, 'NATIVE_CREDIT_HOLD');
  const release = await h.command('backorder.prepare', { receiptId: receipt.id, warehouse: 'North', reason: 'Fill eligible demand' });
  assert.ok(release.orders.every(o => ![held.id, overLimit.id].includes(o.orderId)));
  const proposal = await h.command('proposal.prepare', {
    kind: 'reallocation', evidence: [atLimit.id, held.id], assumptions: 'Test reservation transfer',
    plan: { fromOrderId: atLimit.id, toOrderId: held.id, itemId: b.item.id, quantity: '1' },
  });
  await h.command('proposal.approve', { proposalId: proposal.id, version: proposal.version });
  await h.command('proposal.execute', { proposalId: proposal.id, version: proposal.version }, { error: 'CREDIT_HOLD' });

  const entered = await fetch(h.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  const as = entered.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  const session = await (await h.request('/auth/session', { as })).json();
  await h.command('role.set', { operatorId: session.operator.id, role: 'operator' });
  const reason = 'Owner approved a one-order exception';
  const override = { orderId: held.id, version: held.version, reason };
  await h.command('customer.creditPolicy', { ...policy, version: customer.version }, { as, error: 'FORBIDDEN' });
  await h.command('order.overrideCreditHold', override, { as, error: 'FORBIDDEN' });
  const staff = await (await h.request('/api/pier/state', { as })).json();
  assert.equal(staff.orders.find(o => o.id === held.id).creditHeld, true);
  assert.equal(staff.orders.find(o => o.id === held.id).creditHold, undefined);
  assert.equal(staff.parties.find(p => p.id === customer.id).creditPolicy, undefined);
  await h.command('order.overrideCreditHold', { ...override, reason: '   ' }, { error: 'INPUT' });
  await h.command('order.overrideCreditHold', { ...override, version: originalVersion }, { error: 'STALE' });

  const commandId = randomUUID();
  const released = await h.command('order.overrideCreditHold', override, { commandId });
  assert.equal(released.creditHeld, false);
  assert.equal(released.creditOverride.reason, reason);
  assert.equal(released.creditOverride.actorId, before.actor.id);
  assert.equal(released.lines[0].reserved, '1');
  await h.restart();
  assert.deepEqual(await h.command('order.overrideCreditHold', override, { commandId }), released);
  await h.command('order.overrideCreditHold', { ...override, version: released.version }, { error: 'CREDIT_HOLD_STATE' });
  const after = await h.invariant();
  assert.equal(after.movements.length, before.movements.length);
  assert.equal(after.reservations.filter(r => r.orderId === held.id).length, 1);
  assert.equal(after.orders.find(o => o.id === overLimit.id).creditHeld, true);
  assert.equal((await h.command('order.create', payload('1'))).creditHeld, true);
  const audit = await (await h.request('/api/pier/audit?documentId=' + held.id)).json();
  assert.equal(audit.filter(event => event.commandId === commandId).length, 1);
  assert.equal(audit.find(event => event.commandId === commandId).reason, reason);
  await h.command('dispatch.create', {
    orderId: released.id, shipmentReference: 'Partial shipment after credit review',
    lines: [{ orderLineId: released.lines[0].id, quantity: '0.5' }],
  });
  const shipped = (await h.invariant()).orders.find(o => o.id === released.id);
  assert.equal(shipped.lines[0].dispatched, '0.5');
  assert.equal(shipped.lines[0].reserved, '0.5');
}

async function verifyCadQuoteCreditHold(t) {
  const h = await installation({ now: '2026-10-15T12:00:00Z' });
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b), '10');
  await h.command('sales.taxTable', { state: 'CA', rate: '0', reason: 'Synthetic no-tax sale' });
  const policy = await h.command('customer.creditPolicy', {
    customerId: b.customer.id, version: b.customer.version, creditLimit: '44.99',
    holdOverdue: false, reason: 'Reviewed USD credit limit',
  });
  const input = {
    customerId: b.customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US' },
    currency: 'CAD', usdRate: '0.75', lines: [{ itemId: b.item.id, quantity: '2', price: '30' }],
  };
  const quote = await h.command('quote.create', input);
  assert.equal(quote.lines[0].reserved, '2', 'an unaccepted quote retains its ordinary provisional reservation');
  const approved = await h.command('quote.approve', { orderId: quote.id, version: quote.version, reason: 'Reviewed margin' });
  const held = await h.command('quote.accept', { orderId: quote.id, version: approved.version });
  assert.ok(held.acceptedAt);
  assert.equal(held.creditHeld, true);
  assert.equal(held.creditHold.exposure, '45.000000000000');
  assert.deepEqual(held.creditHold.reasons, ['Credit limit exceeded.']);
  assert.equal((await h.invariant()).reservations.filter(r => r.orderId === quote.id).length, 0);

  const reason = 'Reviewed this CAD order';
  const released = await h.command('order.overrideCreditHold', { orderId: held.id, version: held.version, reason });
  assert.equal(released.lines[0].reserved, '2');
  const exit = await (await h.request('/api/pier/native-export')).json();
  assert.match(exit.filters, /credit policies, hold and override history/);
  const archiveSource = await (await h.request('/api/pier/export')).json();
  assert.deepEqual(archiveSource.parties.find(p => p.id === b.customer.id).creditPolicy, policy.creditPolicy);
  assert.equal(archiveSource.orders.find(o => o.id === quote.id).creditOverride.reason, reason);

  const revised = await h.command('quote.revise', {
    ...input, orderId: quote.id, version: released.version, reason: 'Two more units requested',
    lines: [{ itemId: b.item.id, quantity: '4', price: '30' }],
  });
  assert.equal(revised.creditOverride, undefined);
  assert.equal(revised.creditHeld, true);
  assert.equal(revised.lines[0].reserved, '0');
  assert.equal(revised.quoteHistory.at(-1).creditOverride.reason, reason);
}
