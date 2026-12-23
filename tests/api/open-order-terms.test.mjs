import test from 'node:test';
import assert from 'node:assert/strict';
import { installation } from './harness.mjs';

const orders = `Order,Customer,Product,Open,Ship,Price,Discount,ProductSubtotal,PO,Street,City,State,Country
SO-1,Maple Pantry,Sencha,8,2027-01-04,5.25,,,PO 881,100 Main St,Salem,or,USA
SO-1,Maple Pantry,Tin,4,2027-01-04,2,10%,7.2,,,,,
SO-2,Copper Pantry,Tin,2,2027-01-04,,,,,,,,
`;
const contacts = `Name,Email,ContactName,Phone,BillingAddress1,BillingCity,BillingState,DefaultPaymentTerms,Custom1
Maple Pantry,accounts@maple.example.com,A. Birch,(503) 555-0110,100 Main St,Salem,OR,NET 30,60.00
Copper Pantry,,,,,,,,
`;
const input = (csv, customers = contacts) => ({
  provider: 'inflow', namespace: 'inflow:synthetic-shops', sourceVersion: 'open orders', mappingRevision: '1', exportedAt: '2026-12-23T00:00:00Z', cutoffTimezone: 'America/Los_Angeles', currency: 'USD',
  files: [
    { name: 'products.csv', kind: 'items', csv: 'ProductName,SKU,Uom,Cost,UnitPrice\nSencha,SEN,ea,2.35,5.60\nTin,TIN,ea,0.5,0\n', columns: { key: 'ProductName', sku: 'SKU', name: 'ProductName', unit: 'Uom', openingCost: 'Cost', salesPrice: 'UnitPrice' }, constants: { packSize: '1' } },
    { name: 'stock.csv', kind: 'positions', csv: 'Product,Warehouse,Bin,Quantity\nSencha,Main,A1,20\nTin,Main,A1,20\n', columns: { itemKey: 'Product', warehouse: 'Warehouse', bin: 'Bin', quantity: 'Quantity' }, constants: { status: 'sellable' } },
    { name: 'check.csv', kind: 'controls', csv: 'Warehouse,Bin,Unit,Quantity,Value\nMain,A1,ea,40,57\n', columns: { warehouse: 'Warehouse', bin: 'Bin', unit: 'Unit', quantity: 'Quantity', value: 'Value' } },
    { name: 'customers.csv', kind: 'customers', csv: customers, columns: { key: 'Name', name: 'Name', email: 'Email', contact: 'ContactName', phone: 'Phone', address1: 'BillingAddress1', city: 'BillingCity', state: 'BillingState', paymentTerms: 'DefaultPaymentTerms', creditLimit: 'Custom1' } },
    { name: 'vendors.csv', kind: 'suppliers', csv: 'Name,Email\nHarbor Leaf,orders@harbor-leaf.example.com\nQuiet Mill,\n', columns: { key: 'Name', name: 'Name', email: 'Email' } },
    { name: 'orders.csv', kind: 'orders', csv, layout: '', columns: { orderKey: 'Order', customerKey: 'Customer', itemKey: 'Product', quantity: 'Open', promiseDate: 'Ship', price: 'Price', customerPO: 'PO', shipAddress1: 'Street', shipCity: 'City', shipState: 'State', shipCountry: 'Country' }, archivedColumns: { Discount: 'Included in the price', ProductSubtotal: 'Line total' }, lineIdentity: 'document-ordinal', quantityMeaning: 'remaining' },
  ],
});
const approve = async (h, batch) => {
  assert.deepEqual(batch.errors, []);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) batch = await h.command('import.review', { batchId: batch.id, version: batch.version, stage, reason: 'Compared open orders with the source' });
  return h.command('import.commit', { batchId: batch.id, version: batch.version });
};

test('MIGRATE-001: open orders keep their agreed prices, ship-to and old number, so their shipments can be invoiced', async t => {
  const h = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => h.close());
  const refused = async (csv, code, row) => {
    const batch = await h.command('import.stage', input(csv));
    assert.ok(batch.errors.some(e => e.code === code && (!row || e.location?.row === row)), JSON.stringify(batch.errors));
  };
  await refused(orders.replace(',5.25,', ',5.25 USD,'), 'PRICE', 2);
  await refused(orders.replace('10%,7.2,,,,,', '10%,7.2,,9 Other St,,,'), 'DOCUMENT_CONFLICT');

  await approve(h, await h.command('import.stage', input(orders)));
  let state = await h.invariant();
  const open = reference => state.orders.find(o => o.sourceReference === reference);
  const first = open('SO-1');
  assert.deepEqual(first.lines.map(line => line.price), ['5.25', '2']);
  assert.equal(first.total, '50.000000000000');
  assert.equal(first.customerPO, 'PO 881');
  assert.deepEqual(first.shipTo, { address1: '100 Main St', city: 'Salem', state: 'OR', country: 'US' });
  // A price the source does not state stays unknown.
  assert.deepEqual([open('SO-2').total, open('SO-2').pricingStatus, open('SO-2').lines[0].price], [null, 'unpriced', null]);

  // New orders take the general price, unless the customer has a price of their own. A zero price was no price.
  const itemId = sku => state.items.find(i => i.sku === sku).id;
  const priced = async () => (await h.command('order.create', { customerId: first.customerId, lines: [{ itemId: itemId('SEN'), quantity: '2' }, { itemId: itemId('TIN'), quantity: '1' }] })).lines.map(line => line.price);
  assert.deepEqual(await priced(), ['5.6', null]);
  await h.command('priceList.save', { customerId: null, itemId: itemId('SEN'), minimumQuantity: '2', price: '5.4' });
  await h.command('priceList.save', { customerId: first.customerId, itemId: itemId('SEN'), price: '5.5' });
  assert.deepEqual(await priced(), ['5.5', null]);

  await h.command('sales.taxTable', { state: 'OR', rate: '0', reason: 'No sales tax in Oregon' });
  const shipment = await h.command('dispatch.create', { orderId: first.id, shipmentReference: 'First', lines: first.lines.map(line => ({ orderLineId: line.id, quantity: line.quantity })) });
  const invoice = await h.command('invoice.draft', { orderId: first.id, shipmentId: shipment.id });
  assert.equal(invoice.total, '50.000000000000');
  assert.equal(invoice.dueDate, '2027-01-22');
});

test('MIGRATE-001: customers keep their email, address, payment terms and credit limit', async t => {
  const h = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => h.close());
  for (const [from, to, code] of [['NET 30', 'NET 45', 'INVOICE_TERMS'], ['60.00', 'sixty', 'CREDIT_POLICY'], ['accounts@maple.example.com', 'accounts at maple', 'EMAIL']]) {
    const batch = await h.command('import.stage', input(orders, contacts.replace(from, to)));
    assert.ok(batch.errors.some(e => e.code === code && e.location?.row === 2), JSON.stringify(batch.errors));
  }
  const posted = await approve(h, await h.command('import.stage', input(orders)));
  let state = await h.invariant();
  const party = name => state.parties.find(p => p.name === name);
  const maple = party('Maple Pantry'), copper = party('Copper Pantry');
  assert.deepEqual([maple.email, maple.contacts, maple.addresses, maple.paymentTerms.kind, maple.creditPolicy.creditLimit, maple.creditPolicy.holdOverdue],
    ['accounts@maple.example.com', ['A. Birch, (503) 555-0110'], ['100 Main St, Salem, OR'], 'net30', '60', false]);
  assert.deepEqual([copper.email, copper.paymentTerms, copper.creditPolicy], [null, undefined, undefined]);
  assert.deepEqual(['Harbor Leaf', 'Quiet Mill'].map(name => party(name).email), ['orders@harbor-leaf.example.com', null]);
  const item = state.items.find(i => i.sku === 'TIN');
  const held = await h.command('order.create', { customerId: maple.id, lines: [{ itemId: item.id, quantity: '31', price: '2' }] });
  assert.equal(held.creditHeld, true);
  await h.command('order.cancel', { orderId: held.id, reason: 'Only a limit check' });

  assert.equal(posted.status, 'committed');

  // A corrected export replaces the price and limit only after each changed row is reviewed.
  let revised = await h.command('import.stage', input(orders.replace(',5.25,', ',5.5,'), contacts.replace('60.00', '80.00')));
  const changed = [];
  while (revised.errors.length) {
    const [{ code, details }] = revised.errors;
    assert.equal(code, 'REVISION_REVIEW');
    changed.push(details.key);
    revised = await h.command('import.revise', { batchId: revised.id, version: revised.version, reason: 'Corrected in the source', decisions: [{ kind: details.kind, key: details.key, action: 'replace' }] });
  }
  assert.deepEqual(changed, ['customers:Maple Pantry', 'SO-1:line:1']);
  await approve(h, revised);
  state = await h.invariant();
  assert.equal(party('Maple Pantry').creditPolicy.creditLimit, '80');
  const order = state.orders.find(o => o.sourceReference === 'SO-1');
  assert.deepEqual([order.lines[0].price, order.total], ['5.5', '52.000000000000']);
});
