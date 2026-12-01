import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inactiveRecord } from '../../scripts/installer/archive-policy.mjs';
import { installation, basics, buy, receive } from './harness.mjs';

test('named customer grants filter commercial reads and revoke access in the same session', async t => {
  const h = await installation();
  t.after(() => h.close());
  const stock = await basics(h);
  await receive(h, stock, await buy(h, stock), '4');
  const other = await h.command('party.save', { kind: 'customer', name: 'Juniper Market' });
  const customers = [stock.customer, other].map((customer, index) => ({
    customer, contact: `Sales contact ${index}`, address: `Private address ${index}`, terms: index ? 'net60' : 'net30',
  }));
  for (const { customer, contact, address, terms } of customers) {
    await h.command('customer.profile', { customerId: customer.id, version: customer.version,
      contacts: [contact], addresses: [address], paymentTerms: { kind: terms, privateMemo: 'Private terms memo' }, reason: 'Synthetic profile' });
  }
  const entered = await fetch(h.origin + '/auth/dev/enter?as=member', { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const session = await (await h.request('/auth/session', { as })).json();
  const role = { operatorId: session.operator.id, role: 'sales' };
  const read = async (query = '') => {
    const response = await h.request('/api/pier/state' + query, { as });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  await h.command('role.set', role);
  const commandId = randomUUID();
  for (const [index, data] of customers.entries()) {
    data.orderInput = { customerId: data.customer.id, warehouse: 'North', lines: [{ itemId: stock.item.id, quantity: '2', price: '41.25' }] };
    data.order = await h.command('order.create', data.orderInput, index ? {} : { as, commandId });
    data.shipment = await h.command('dispatch.create', { orderId: data.order.id, shipmentReference: `Synthetic shipment ${index}`,
      lines: [{ orderLineId: data.order.lines[0].id, quantity: '1' }] });
  }
  const [allowed, foreign] = customers;
  const shipDate = new Date().toISOString().slice(0, 10);
  let drop = await h.command('dropship.create', {
    customerId: foreign.customer.id, supplierId: stock.supplier.id, shipTo: 'Private dropship address', promiseDate: shipDate,
    reason: 'Synthetic direct shipment', lines: [{ itemId: stock.item.id, quantity: '1', price: '81.75', cost: '62.35' }],
  });
  const po = (await h.state()).purchaseOrders.find(po => po.id === drop.poId);
  await h.command('po.approve', { poId: po.id, version: po.version });
  await h.command('po.commit', { poId: po.id, version: po.version });
  drop = await h.command('dropship.confirm', { dropshipId: drop.id, version: drop.version, supplierReference: 'Synthetic confirmation', shipDate });
  drop = await h.command('dropship.ship', { dropshipId: drop.id, version: drop.version, supplierReference: 'Synthetic supplier shipment',
    shipDate, carrier: 'Synthetic carrier', tracking: 'Private tracking', lines: [{ orderLineId: drop.lines[0].orderLineId, quantity: '1' }] });
  const [supplierShipment] = drop.shipments;
  assert.equal((await read()).parties.length, 2, 'legacy Sales access still shows basic identities');
  const grant = customerIds => h.command('role.set', { ...role, customerGrant: { customerIds } });

  const separate = await installation();
  const separateCustomer = await separate.command('party.save', { kind: 'customer', name: 'Separate installation customer' })
    .finally(() => separate.close());
  for (const invalid of [stock.supplier.id, randomUUID(), separateCustomer.id]) {
    await h.command('role.set', { ...role, customerGrant: { customerIds: [invalid] } }, { error: 'CUSTOMER_SCOPE' });
  }
  await h.command('role.set', { ...role, role: 'viewer', customerGrant: { customerIds: [allowed.customer.id] } }, { error: 'CUSTOMER_SCOPE' });
  assert.deepEqual((await grant([allowed.customer.id, allowed.customer.id])).customerGrant.customerIds, [allowed.customer.id]);
  const scoped = await read(`?customerId=${foreign.customer.id}&commandId=${commandId}`);
  assert.equal(scoped.customerScoped, true);
  assert.deepEqual(scoped.parties.map(party => party.id), [allowed.customer.id]);
  assert.deepEqual(scoped.parties[0].contacts, [allowed.contact]);
  assert.deepEqual(scoped.parties[0].paymentTerms, { kind: allowed.terms });
  assert.deepEqual(scoped.orders.map(order => order.id), [allowed.order.id]);
  assert.deepEqual(scoped.shipments.map(shipment => shipment.id), [allowed.shipment.id]);
  assert.equal(scoped.orders[0].lines[0].dispatched, '1');
  assert.equal(scoped.shipments[0].lines[0].quantity, '1');
  for (const marker of [foreign.customer.id, foreign.customer.name, foreign.contact, foreign.terms, foreign.order.id,
    foreign.order.reference, foreign.shipment.id, foreign.shipment.reference, supplierShipment.reference, allowed.address, 'Private terms memo', '41.25']) {
    assert.ok(!JSON.stringify(scoped).includes(marker), `Scoped response contains ${marker}`);
  }
  for (const collection of ['invoices', 'roles', 'operators', 'movements', 'reservations', 'commands']) assert.deepEqual(scoped[collection], []);
  for (const path of ['/export', '/scope-export', '/native-export', '/questions?kind=orders', '/stock-changes?consumer=sales',
    `/orders/${foreign.order.id}/packing-slip`, `/orders/${allowed.order.id}/packing-slip`]) {
    const response = await h.request('/api/pier' + path, { as });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'CUSTOMER_SCOPE');
  }
  const before = await h.state();
  await h.command('order.create', allowed.orderInput, { as, commandId, error: 'CUSTOMER_SCOPE' });
  await h.command('order.create', foreign.orderInput, { as, error: 'CUSTOMER_SCOPE' });
  await h.command('role.set', { ...role, customerGrant: { customerIds: [foreign.customer.id] } }, { as, error: 'CUSTOMER_SCOPE' });
  assert.equal((await h.state()).version, before.version);

  await h.command('role.set', role);
  assert.deepEqual((await read()).parties.map(party => party.id), [allowed.customer.id], 'omitting an existing scope keeps it in place');
  await grant([foreign.customer.id]);
  const reassigned = await read();
  assert.deepEqual(reassigned.shipments.map(shipment => shipment.id), [foreign.shipment.id, supplierShipment.id]);
  assert.equal(reassigned.shipments[1].orderId, drop.orderId);
  for (const marker of ['Private dropship address', 'Private tracking', '81.75', '62.35']) assert.ok(!JSON.stringify(reassigned).includes(marker));
  await grant([]);
  const revoked = await read();
  for (const collection of ['parties', 'orders', 'shipments', 'items']) assert.deepEqual(revoked[collection], []);
  assert.equal((await (await h.request('/auth/session', { as })).json()).operator.id, session.operator.id);
  const events = await (await h.request('/api/pier/audit')).json();
  const revocation = events.find(event => event.type === 'role.set' && event.changes.some(change =>
    change.before?.customerGrant?.customerIds.includes(foreign.customer.id) && change.after?.customerGrant?.customerIds.length === 0));
  assert.equal(revocation?.outcome, 'accepted');
});

test('re-export keeps the previous and freshly authorized customer grants as inactive evidence', () => {
  const first = { customerIds: ['original-customer'] };
  const second = { customerIds: ['new-customer'] };
  const restored = inactiveRecord('roles', { role: 'sales', customerGrant: first });
  const reauthorized = { ...restored, role: 'sales', customerGrant: second };
  const archived = inactiveRecord('roles', reauthorized);
  assert.deepEqual(archived, {
    role: 'viewer',
    archiveAuthority: { role: 'sales', customerGrant: second, previousCustomerGrants: [first] },
  });
  assert.deepEqual(inactiveRecord('roles', archived), archived);
});
