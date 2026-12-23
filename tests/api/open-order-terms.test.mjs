import test from 'node:test';
import assert from 'node:assert/strict';
import { installation } from './harness.mjs';

const orders = `Order,Customer,Product,Open,Ship,Price,Discount,ProductSubtotal,PO,Street,City,State,Country
SO-1,Maple Pantry,Sencha,8,2027-01-04,5.25,,,PO 881,100 Main St,Salem,or,USA
SO-1,Maple Pantry,Tin,4,2027-01-04,2,10%,7.2,,,,,
SO-2,Copper Pantry,Tin,2,2027-01-04,,,,,,,,
`;
const input = csv => ({
  provider: 'inflow', namespace: 'inflow:synthetic-shops', sourceVersion: 'open orders', mappingRevision: '1', exportedAt: '2026-12-23T00:00:00Z', cutoffTimezone: 'America/Los_Angeles', currency: 'USD',
  files: [
    { name: 'products.csv', kind: 'items', csv: 'ProductName,SKU,Uom,Cost\nSencha,SEN,ea,2.35\nTin,TIN,ea,0.5\n', columns: { key: 'ProductName', sku: 'SKU', name: 'ProductName', unit: 'Uom', openingCost: 'Cost' }, constants: { packSize: '1' } },
    { name: 'stock.csv', kind: 'positions', csv: 'Product,Warehouse,Bin,Quantity\nSencha,Main,A1,20\nTin,Main,A1,20\n', columns: { itemKey: 'Product', warehouse: 'Warehouse', bin: 'Bin', quantity: 'Quantity' }, constants: { status: 'sellable' } },
    { name: 'check.csv', kind: 'controls', csv: 'Warehouse,Bin,Unit,Quantity,Value\nMain,A1,ea,40,57\n', columns: { warehouse: 'Warehouse', bin: 'Bin', unit: 'Unit', quantity: 'Quantity', value: 'Value' } },
    { name: 'customers.csv', kind: 'customers', csv: 'Name\nMaple Pantry\nCopper Pantry\n', columns: { key: 'Name', name: 'Name' } },
    { name: 'orders.csv', kind: 'orders', csv, layout: '', columns: { orderKey: 'Order', customerKey: 'Customer', itemKey: 'Product', quantity: 'Open', promiseDate: 'Ship', price: 'Price', customerPO: 'PO', shipAddress1: 'Street', shipCity: 'City', shipState: 'State', shipCountry: 'Country' }, archivedColumns: { Discount: 'Included in the price', ProductSubtotal: 'Line total' }, lineIdentity: 'document-ordinal', quantityMeaning: 'remaining' },
  ],
});
const approve = async (h, batch, reviewedRevisions) => {
  assert.deepEqual(batch.errors.filter(e => e.code !== 'REVISION_REVIEW'), []);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) batch = await h.command('import.review', { batchId: batch.id, version: batch.version, stage, reason: 'Compared open orders with the source', ...(reviewedRevisions && stage === 'mapped' ? { reviewedRevisions } : {}) });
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

  await h.command('sales.taxTable', { state: 'OR', rate: '0', reason: 'No sales tax in Oregon' });
  const shipment = await h.command('dispatch.create', { orderId: first.id, shipmentReference: 'First', lines: first.lines.map(line => ({ orderLineId: line.id, quantity: line.quantity })) });
  const invoice = await h.command('invoice.draft', { orderId: first.id, shipmentId: shipment.id });
  assert.equal(invoice.total, '50.000000000000');
});
