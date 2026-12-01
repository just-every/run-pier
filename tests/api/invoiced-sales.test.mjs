import test from 'node:test';
import assert from 'node:assert/strict';
import { installation } from './harness.mjs';

test('net invoiced sales and snapshot CSV follow the retained rep and currency', async t => {
  const today = '2026-10-15', previous = '2026-10-14';
  const h = await installation({ now: today + 'T12:00:00Z' });
  t.after(() => h.close());
  for (const warehouse of ['North', 'South']) {
    await h.command('location.save', { name: warehouse + ' bin', warehouse, kind: 'bin' });
  }
  const customer = await h.command('party.save', { name: 'Report customer', kind: 'customer' });
  const item = await h.command('item.save', { sku: 'REPORT-SALE', name: 'Report item', unit: 'each', packSize: '1' });
  const rep = await h.command('salesRep.save', { name: 'Original rep', kind: 'outside' });
  const nextRep = await h.command('salesRep.save', { name: 'Reassigned rep', kind: 'outside' });
  await h.command('sales.taxTable', { state: 'CA', rate: '8', reason: 'Reviewed local sales tax' });

  const makeDraft = async ({ assigned = rep, warehouse = 'North', ...invoiceFields } = {}) => {
    let order = await h.command('order.create', {
      customerId: customer.id, warehouse, shipTo: { state: 'CA', country: 'US' },
      lines: [{ itemId: item.id, quantity: '1', price: '10' }],
    });
    if (assigned) order = await h.command('order.salesRep', { orderId: order.id, version: order.version, salesRepId: assigned.id, reason: 'Assign this sale' });
    await h.command('invoice.policy', { orderId: order.id, mode: 'prepay', reason: 'Payment before shipment' });
    const invoice = await h.command('invoice.draft', {
      orderId: order.id, ...invoiceFields,
      ...(invoiceFields.currency === 'CAD' ? {
        usdRate: '0.75', unitPrices: [{ orderLineId: order.lines[0].id, price: '12' }], priceReason: 'Reviewed CAD price',
      } : {}),
    });
    return { order, invoice };
  };
  const authorize = async invoice => {
    invoice = await h.command('invoice.review', { invoiceId: invoice.id, version: invoice.version });
    return h.command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version });
  };
  const original = await makeDraft({ invoiceDate: previous, charges: [{ kind: 'freight', amount: '1.25', taxable: true }] });
  const invoice = await authorize(original.invoice);
  assert.equal(invoice.total, '12.150000000000');
  assert.equal(invoice.sourceSnapshot.warehouse, 'North');
  const reassigned = await h.command('order.salesRep', {
    orderId: original.order.id, version: original.order.version, salesRepId: nextRep.id, reason: 'Audited reassignment',
  });
  assert.equal(reassigned.salesRepId, nextRep.id);
  assert.equal((await h.state()).invoices.find(row => row.id === invoice.id).salesRepId, rep.id);
  const draftCredit = (invoiceId, value) => h.command('invoice.credit.draft', {
    invoiceId, kind: 'price', reason: 'Partial price adjustment', lines: [{ invoiceLineId: invoice.lines[0].id, amount: value }],
  });
  let credit = await draftCredit(invoice.id, '2.50');
  credit = await h.command('invoice.credit.review', { creditId: credit.id, version: credit.version });
  credit = await h.command('invoice.credit.authorize', { creditId: credit.id, version: credit.version });
  assert.equal(credit.total, '2.700000000000');
  await draftCredit(invoice.id, '1');
  await authorize((await makeDraft({ currency: 'CAD' })).invoice);
  await authorize((await makeDraft({ assigned: nextRep, warehouse: 'South' })).invoice);
  await makeDraft();
  const voided = await authorize((await makeDraft()).invoice);
  await h.command('invoice.void', { invoiceId: voided.id, version: voided.version, reason: 'Void an unpaid duplicate' });

  const parameters = { from: previous, to: today, asOf: today };
  const sales = async filters => {
    const response = await h.request('/api/pier/reports?' + new URLSearchParams({ ...parameters, ...filters }));
    assert.equal(response.status, 200);
    return (await response.json()).netInvoicedSalesByRep;
  };
  const originalUSD = {
    salesRepId: rep.id, salesRepName: rep.name, currency: 'USD',
    invoiceSubtotal: '11.250000000000', creditSubtotal: '2.500000000000', netSales: '8.750000000000',
  };
  const cad = {
    salesRepId: rep.id, salesRepName: rep.name, currency: 'CAD',
    invoiceSubtotal: '12.000000000000', creditSubtotal: '0.000000000000', netSales: '12.000000000000',
  };
  const next = {
    salesRepId: nextRep.id, salesRepName: nextRep.name, currency: 'USD',
    invoiceSubtotal: '10.000000000000', creditSubtotal: '0.000000000000', netSales: '10.000000000000',
  };
  assert.deepEqual((await sales({})).rows, [cad, originalUSD, next]);
  assert.deepEqual((await sales({ from: today })).rows, [
    cad, { ...originalUSD, invoiceSubtotal: '0.000000000000', netSales: '-2.500000000000' }, next,
  ], 'a credit stays with the original invoice rep even when the invoice date is outside the period');
  assert.deepEqual((await sales({ to: previous })).rows, [
    { ...originalUSD, creditSubtotal: '0.000000000000', netSales: '11.250000000000' },
  ]);
  assert.deepEqual((await sales({ to: previous, asOf: previous })).rows, [], 'a backdated invoice was not yet authorized at the cutoff');
  assert.deepEqual((await sales({ warehouse: 'North' })).rows, [cad, originalUSD]);
  assert.equal(await sales({ variantFamily: 'Some variants' }), null);

  const saved = await h.command('report.save', { name: 'Net sales by rep', parameters });
  const snapshot = await h.command('report.run', { reportId: saved.id, version: saved.version });
  assert.deepEqual(snapshot.result.netInvoicedSalesByRep.rows, [cad, originalUSD, next]);
  const path = '/api/pier/report-snapshots/' + snapshot.id + '.csv';
  const exported = await h.request(path);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /text\/csv/);
  // Fixture cells contain no commas or escaped quotes.
  const [fields, ...rows] = (await exported.text()).split('\r\n').map(line => line.slice(1, -1).split('","'));
  const csvSales = rows.map(row => Object.fromEntries(fields.map((field, index) => [field, row[index]])))
    .filter(row => row.report === 'net-invoiced-sales-by-rep');
  assert.deepEqual(csvSales.map(({ salesRepId, salesRepName, currency, invoiceSubtotal, creditSubtotal, netSales }) =>
    ({ salesRepId, salesRepName, currency, invoiceSubtotal, creditSubtotal, netSales })), [cad, originalUSD, next]);
  assert.ok(csvSales.every(row => row.from === previous && row.to === today && row.asOf === today));
  assert.equal((await h.request(path, { as: '' })).status, 401);
});
