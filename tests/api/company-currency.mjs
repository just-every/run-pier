import assert from 'node:assert/strict';
import { basics, buy, installation, receive } from './harness.mjs';

/** A shop outside the US sells in its own currency; costs, margins and reports stay in USD and nothing is added across. */
export async function companyCurrency(t) {
  const h = await installation(); t.after(() => h.close());
  const b = await basics(h), customer = await h.command('party.save', { kind: 'customer', name: 'Fitzroy Knits' });
  const profile = { name: 'Yarn Shop', address: '1 Smith St, Melbourne' };
  const sell = (quantity, currency) => h.command('order.create', { customerId: customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US' }, lines: [{ itemId: b.item.id, quantity }], ...(currency ? { currency } : {}) });
  await receive(h, b, await buy(h, b), '10');

  // Nothing changes until an owner names a currency.
  await h.command('business.save', profile);
  assert.equal((await h.state()).companyCurrency, 'USD');
  await h.command('priceList.save', { customerId: customer.id, itemId: b.item.id, minimumQuantity: '0', price: '8' });
  const dollars = await sell('1');
  assert.deepEqual([dollars.currency, dollars.lines[0].price, dollars.usdRate], ['USD', '8', undefined]);
  await h.command('order.create', { customerId: customer.id, currency: 'AUD', lines: [{ itemId: b.item.id, quantity: '1' }] }, { error: 'CURRENCY' });

  await h.command('business.save', { ...profile, currency: 'AUD' }, { error: 'CONVERSION_RATE' });
  await h.command('business.save', { ...profile, currency: 'AUD', usdRate: '0.5' });
  // A USD price tier never prices an AUD order.
  assert.equal((await sell('1', 'AUD')).lines[0].price, null);
  await h.command('priceList.save', { customerId: customer.id, itemId: b.item.id, minimumQuantity: '0', price: '20', currency: 'AUD' });
  const order = await sell('2', 'AUD');
  assert.deepEqual([order.currency, order.usdRate, Number(order.total), Number(order.usdTotal)], ['AUD', '0.5', 40, 20]);

  // Saving the address again keeps the currency; a later rate changes no earlier order.
  await h.command('business.save', { ...profile, usdRate: '0.9' });
  assert.equal((await h.state()).companyCurrency, 'AUD');
  await h.command('business.save', { ...profile, currency: 'AUD', usdRate: '0.6' });
  assert.equal((await h.state()).orders.find(row => row.id === order.id).usdRate, '0.5');

  const shipment = await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'AU-1', lines: [{ orderLineId: order.lines[0].id, quantity: '2' }] });
  const report = await (await h.request('/api/pier/reports')).json(), sale = report.margin.rows.find(row => row.shipmentId === shipment.id);
  assert.deepEqual([report.currency, Number(sale.revenue), Number(sale.margin)], ['USD', 20, 20 - Number(sale.cost)]);
  const question = await (await h.request(`/api/pier/questions?kind=margin&orderId=${order.id}`)).json();
  assert.equal(Number(question.orders[0].margin), Number(sale.margin));
  // The USD ledger never receives the AUD figure.
  const ledger = await (await h.request('/api/pier/books/export.csv')).text(), sales = ledger.split('\r\n').filter(row => row.startsWith('"invoice"'));
  assert.equal(sales.length, 1); assert.match(sales[0], /This order is in AUD/);

  // Its invoice keeps the order's currency, prices and rate.
  await h.command('sales.taxTable', { state: 'CA', rate: '10', reason: 'Owner estimate' });
  const source = { orderId: order.id, shipmentId: shipment.id };
  await h.command('invoice.draft', { ...source, currency: 'USD' }, { error: 'INVOICE_CURRENCY' });
  const invoice = await h.command('invoice.draft', source);
  assert.deepEqual([invoice.currency, invoice.usdRate, Number(invoice.total), Number(invoice.usdTotal)], ['AUD', '0.5', 44, 22]);
  await h.invariant();
}
