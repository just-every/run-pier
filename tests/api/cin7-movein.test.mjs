import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { cin7Input, stageCin7, applyCin7 } from '../../scripts/move-in-cin7.mjs';
import { installation } from './harness.mjs';

const manifest = new URL('../fixtures/movein/cin7-core-v2/manifest.json', import.meta.url);
const totals = {
  items: [142, 141, 1], customers: [110, 109, 1], suppliers: [12, 12, 0], contacts: [123, 122, 1],
  addresses: [110, 109, 1], warehouses: [4, 3, 1], bins: [3, 3, 0], positions: [170, 169, 1],
  orders: [4, 3, 1], orderLines: [5, 4, 1], purchaseOrders: [3, 2, 1], purchaseOrderLines: [4, 3, 1],
  attachments: [1, 0, 1], purchaseReceipts: [1, 0, 1],
};
const reviewReason = 'Owner compared exact Cin7 file pointers and independent stock controls at cutoff.';

test('Cin7 API v2 move-in reconciles company data through Worker, D1 and the scoped customer door', async t => {
  const outbound = [];
  const h = await installation({
    now: '2026-12-02T08:00:00Z',
    bindings: { MAIL_PROVIDER: 'resend', MAIL_FROM: 'pier@example.com', MAIL_API_KEY: 'synthetic-local-test' },
    outboundService: async request => {
      const url = new URL(request.url);
      outbound.push(url.pathname);
      if (url.origin === 'http://127.0.0.1:44443' && url.pathname === '/api/stall/state')
        return Response.json({ products: [], orders: [] });
      throw new Error('Unexpected outbound request');
    },
  });
  t.after(() => h.close());
  const input = await cin7Input(manifest);
  let started = performance.now();
  const preview = await stageCin7(h.command, input);
  t.diagnostic(`dry run: ${(performance.now() - started).toFixed(0)} ms`);
  assert.deepEqual(preview.errors, []);
  assert.deepEqual(Object.fromEntries(Object.entries(preview.moveIn.counts).map(([entity, c]) => [entity, [c.in, c.carried, c.reportedNotCarried]])), totals);
  assert.equal(preview.moveIn.excluded.length, Object.values(totals).reduce((sum, c) => sum + c[2], 0));
  assert.ok(preview.moveIn.excluded.every(row => row.sourceId && row.reason && row.location.artifact && row.location.pointer !== undefined));
  assert.ok(preview.moveIn.retainedFields.some(field => field.field === 'MarketingConsent'));
  assert.ok(preview.moveIn.retainedFields.some(field => field.field === 'Description'));
  assert.ok(preview.moveIn.controls.every(row => row.matched));
  assert.equal((await h.state()).items.length, 0);
  started = performance.now();
  const applied = await applyCin7(h.command, preview.id, preview.version, reviewReason);
  t.diagnostic(`review and apply: ${(performance.now() - started).toFixed(0)} ms`);
  assert.equal(applied.status, 'committed');
  const state = await h.invariant();
  assert.equal(state.items.length, totals.items[1]);
  assert.equal(state.parties.filter(p => p.kind === 'customer').length, totals.customers[1]);
  assert.equal(state.parties.filter(p => p.kind === 'supplier').length, totals.suppliers[1]);
  assert.equal(state.parties.reduce((sum, p) => sum + (p.contacts?.length ?? Number(!!p.email)), 0), totals.contacts[1]);
  assert.equal(state.parties.reduce((sum, p) => sum + (p.addresses?.length ?? 0), 0), totals.addresses[1]);
  assert.equal(new Set(state.locations.map(l => l.warehouse)).size, totals.warehouses[1]);
  assert.equal(state.locations.length, totals.bins[1]);
  assert.equal(state.positions.length, totals.positions[1]);
  assert.equal(state.orders.length, totals.orders[1]);
  assert.equal(state.orders.flatMap(o => o.lines).length, totals.orderLines[1]);
  assert.equal(state.purchaseOrders.length, totals.purchaseOrders[1]);
  assert.equal(state.purchaseOrders.flatMap(o => o.lines).length, totals.purchaseOrderLines[1]);
  assert.equal(state.receipts.length, 0);
  assert.equal(state.movements.length, totals.positions[1]);
  assert.equal(state.reservations.length, 0);
  assert.equal(state.correspondence.length, 0);
  assert.deepEqual(outbound, []);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM oa_tokens').first()).n, 0);

  const [customer, sameName] = state.parties.filter(p => p.name === 'Atelier Ångström').sort((a, b) => a.email.localeCompare(b.email));
  assert.notEqual(customer.id, sameName.id);
  assert.deepEqual({ kind: customer.kind, contacts: customer.contacts, addresses: customer.addresses, terms: customer.paymentTerms }, {
    kind: 'customer', contacts: ['Zoë Lin · buyer001@example.com · +1 202 555 0107', 'Renée Mar · backup001@example.com'],
    addresses: ['Shipping · 71 Rue des Érables · Port Oriel · ME · 04101 · United States'], terms: { kind: 'net30', earlyDiscount: null },
  });
  const item = state.items.find(i => i.sku === 'TL-0001'), archived = state.items.find(i => i.sku === 'TL-0141');
  const itemFields = ({ sku, name, unit, barcode, packSize, category, archived }) => ({ sku, name, unit, barcode, packSize, category, archived });
  assert.deepEqual(itemFields(item), { sku: 'TL-0001', name: 'Raccord «été», acier 雪', unit: 'Item', barcode: '00001000001', packSize: '6', category: 'Pipe fittings', archived: false });
  assert.deepEqual(itemFields(archived), { sku: 'TL-0141', name: 'Ternline Valve 141', unit: 'Item', barcode: '00001000141', packSize: '1', category: 'Workshop stock', archived: true });
  const order = state.orders.find(o => o.reference === 'SO-01701'), backorder = state.items.find(i => i.sku === 'TL-0140');
  assert.deepEqual({ customerId: order.customerId, warehouse: order.warehouse, promiseDate: order.promiseDate, total: order.total, currency: order.currency }, {
    customerId: customer.id, warehouse: 'Québec · East', promiseDate: '2026-12-09', total: '17.812500000000', currency: 'USD',
  });
  assert.equal(new Set(order.lines.map(l => l.id)).size, 2);
  for (const { itemId, quantity, price, reserved, backorder: remaining, dispatched, cancelled } of order.lines)
    assert.deepEqual({ itemId, quantity, price, reserved, remaining, dispatched, cancelled },
      { itemId: backorder.id, quantity: '1.25', price: '7.125', reserved: '0', remaining: '1.25', dispatched: '0', cancelled: '0' });
  const purchase = state.purchaseOrders.find(p => p.reference === 'PO-00711');
  assert.deepEqual({ supplier: purchase.supplierSnapshot.name, warehouse: purchase.destinationWarehouse, promiseDate: purchase.promiseDate,
    status: purchase.status, lines: purchase.lines.map(({ itemId, quantity, price, received }) => ({ itemId, quantity, price, received })) }, {
    supplier: 'Fonderie Estérel', warehouse: 'Québec · East', promiseDate: '2026-12-12', status: 'committed',
    lines: [{ itemId: item.id, quantity: '6.5', price: '2.125', received: '0' }, { itemId: backorder.id, quantity: '9', price: '2.125', received: '0' }],
  });

  const original = applied.source.artifacts.find(a => a.name === 'products-1.json');
  const originalPath = `/api/pier/imports/${applied.id}/originals/${original.sha256}`;
  const downloaded = await h.request(originalPath);
  assert.match(downloaded.headers.get('content-type'), /^application\/json/);
  assert.equal(await downloaded.text(), input.files.find(f => f.name === original.name).json);
  assert.equal((await h.request(originalPath, { as: '' })).status, 401);

  started = performance.now();
  const restaged = await stageCin7(h.command, input);
  assert.equal(restaged.id, preview.id);
  assert.equal((await applyCin7(h.command, restaged.id, restaged.version, reviewReason)).id, applied.id);
  assert.deepEqual(await h.state(), state);
  t.diagnostic(`identical replay: ${(performance.now() - started).toFixed(0)} ms`);

  // Exercise the destination's existing customer read path with a local,
  // separately provisioned buyer grant. Import itself creates no credential.
  const channel = await h.command('channel.save', { provider: 'stall', name: 'Local trade', baseUrl: 'http://127.0.0.1:44443', warehouse: 'Québec · East', credentials: { accessToken: randomBytes(32).toString('hex') } });
  const credential = randomBytes(32).toString('hex');
  const keyHash = createHash('sha256').update('pier-trade-buyer\0' + credential).digest('hex');
  await h.command('trade.grant', { channelId: channel.id, version: channel.version, buyerId: 'fixture-buyer', customerId: customer.id, keyHash, itemIds: [backorder.id] });
  const result = await h.request('/api/pier/trade/catalog', { as: '', headers: { authorization: `Bearer ${credential}` } });
  assert.equal(result.status, 200);
  const view = await result.json();
  assert.deepEqual(view.terms.paymentTerms, customer.paymentTerms);
  assert.deepEqual(view.orders.map(({ reference, promiseDate, total, lines }) => ({ reference, promiseDate, total, lines })), [{
    reference: order.reference, promiseDate: order.promiseDate, total: order.total,
    lines: order.lines.map(({ itemId, quantity, price, dispatched, cancelled }) => ({ itemId, quantity, price, dispatched, cancelled })),
  }]);
  assert.equal((await h.request('/api/pier/trade/catalog', { as: '' })).status, 401);
  assert.ok(outbound.every(path => path === '/api/stall/state'));
});

test('Cin7 dry run names duplicate IDs, missing pages and allocations it cannot preserve', async t => {
  const h = await installation();
  t.after(() => h.close());
  const input = await cin7Input(manifest);
  const mutate = (name, edit) => {
    const file = input.files.find(f => f.name === name);
    const data = JSON.parse(file.json);
    edit(data);
    file.json = JSON.stringify(data);
  };
  input.files = input.files.filter(f => f.name !== 'customers-2.json');
  input.files = input.files.filter(f => f.name !== 'sale-2.json');
  mutate('products-1.json', data => { data.Products[1].ID = data.Products[0].ID; });
  mutate('availability-1.json', data => { data.ProductAvailabilityList[0].Allocated = 1; });
  const preview = await stageCin7(h.command, input);
  assert.ok(preview.errors.some(e => e.code === 'CIN7_PAGE' && e.kind === 'customers'));
  assert.ok(preview.errors.some(e => e.code === 'CIN7_DETAIL' && e.location.pointer === '/SaleList/1'));
  assert.ok(preview.errors.some(e => e.code === 'CIN7_DUPLICATE' && e.location.pointer === '/Products/1'));
  assert.ok(preview.errors.some(e => e.code === 'CIN7_ALLOCATION' && e.location.pointer === '/ProductAvailabilityList/0'));
  await h.command('import.review', { batchId: preview.id, version: preview.version, stage: 'mapped', reason: reviewReason }, { error: 'IMPORT_ERRORS' });
  assert.equal((await h.state()).movements.length, 0);
});
