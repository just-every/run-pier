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

function editFile(input, name, edit) {
  const file = input.files.find(f => f.name === name);
  const data = JSON.parse(file.json);
  edit(data);
  file.json = JSON.stringify(data);
}

// A small complete snapshot keeps multi-batch revision checks independent of D1's blob limit.
async function smallSnapshot() {
  const input = await cin7Input(manifest);
  const keep = {
    'products-1.json': ['Products', [0]],
    'products-2.json': ['Products', [39]],
    'customers-1.json': ['CustomerList', [0, 1]],
    'suppliers.json': ['SupplierList', [0]],
    'availability-1.json': ['ProductAvailabilityList', [0]],
    'sale-list.json': ['SaleList', [0]],
    'purchase-list.json': ['PurchaseList', [0]],
  };
  input.files = input.files.filter(f => Object.hasOwn(keep, f.name) ||
    ['locations.json', 'me.json', 'sale-1.json', 'purchase-1.json'].includes(f.name));
  for (const [name, [key, indices]] of Object.entries(keep)) editFile(input, name, data => {
    data[key] = indices.map(i => data[key][i]);
    data.Total = key === 'Products' ? 2 : indices.length;
  });
  input.controls.csv = 'Warehouse,Bin,Unit,Quantity,Value\nCascadia West,West B-02,Item,10.125,21.515625\n';
  return input;
}

test('Cin7 reconciles the working document against source money, ownership and fulfilment evidence', async t => {
  const h = await installation();
  t.after(() => h.close());
  const cases = [
    ['rounded sale line', 'sale-1.json', d => { d.Order.Lines[0].Total = 8.91; }, 'orders'],
    ['purchase total', 'purchase-1.json', d => { d.Order.Total = 32; }, 'purchaseOrders'],
    ['header tax', 'sale-1.json', d => { d.Order.Tax = 1; }, 'orders'],
    ['prepaid PO', 'purchase-1.json', d => { d.Order.Prepayments = [{ Amount: 10 }]; }, 'purchaseOrders'],
    ['deposit on sale quote', 'sale-1.json', d => { d.Quote = { Prepayments: [{ Amount: 3 }] }; }, 'orders'],
    ['invoiced sale', 'sale-1.json', d => { d.Invoices = [{ Status: 'AUTHORISED', Lines: [], Payments: [{ Amount: 2 }] }]; }, 'orders'],
    ['paid sale index', 'sale-list.json', d => { d.SaleList[0].PaidAmount = 5; }, 'orders'],
    ['conflicting customer in index', 'sale-list.json', d => { d.SaleList[0].CustomerID = '00000000-0000-4000-8000-0000000003ea'; }, 'orders'],
    ['partially shipped sale', 'sale-1.json', d => { d.CombinedShippingStatus = 'PARTIALLY SHIPPED'; }, 'orders'],
  ];
  for (const [label, name, edit, kind] of cases) await t.test(label, async () => {
    const input = await smallSnapshot();
    editFile(input, name, edit);
    const batch = await stageCin7(h.command, input);
    assert.equal(batch.moveIn.counts[kind].carried, 0);
    assert.equal(batch.moveIn.counts[kind].reportedNotCarried, 1);
    assert.ok(batch.moveIn.excluded.some(row => row.kind === kind && row.sourceId && row.reason));
    assert.ok(!batch.source.records.some(r => r.kind === kind));
    if (label === 'prepaid PO' || label === 'deposit on sale quote' || label === 'invoiced sale') {
      const pointer = { 'prepaid PO': '/Order/Prepayments/0', 'deposit on sale quote': '/Quote/Prepayments/0', 'invoiced sale': '/Invoices/0/Payments/0' }[label];
      assert.ok(batch.moveIn.excluded.some(r => r.location.artifact === name && r.location.pointer === pointer));
    }
  });
});

test('Cin7 keeps rejected stock, bins and surviving warehouse counts consistent', async t => {
  const h = await installation();
  t.after(() => h.close());
  await t.test('allocation on excluded position still blocks cutover', async () => {
    const input = await smallSnapshot();
    editFile(input, 'availability-1.json', data => {
      data.ProductAvailabilityList.push({ ...data.ProductAvailabilityList[0], OnHand: 0, Allocated: 1, Batch: 'held-lot' });
      data.Total++;
    });
    const batch = await stageCin7(h.command, input);
    assert.ok(batch.errors.some(e => e.code === 'CIN7_ALLOCATION' && e.location.pointer === '/ProductAvailabilityList/1'));
    await h.command('import.review', { batchId: batch.id, version: batch.version, stage: 'mapped', reason: reviewReason }, { error: 'IMPORT_ERRORS' });
  });
  await t.test('a warehouse with only retired bins cannot be counted as carried', async () => {
    const input = await smallSnapshot();
    editFile(input, 'locations.json', d => { d.LocationList[4].Bins[0].IsDeprecated = d.LocationList[5].IsDeprecated = true; });
    const batch = await stageCin7(h.command, input);
    assert.equal(batch.moveIn.counts.warehouses.carried, 2);
    assert.ok(batch.moveIn.excluded.some(r => r.kind === 'warehouses' && r.location.pointer === '/LocationList/4'));
  });
  await t.test('a nested bin cannot silently move to another parent in the flat list', async () => {
    const input = await smallSnapshot();
    editFile(input, 'locations.json', d => { d.LocationList[5].ParentID = d.LocationList[0].ID; });
    const batch = await stageCin7(h.command, input);
    assert.ok(batch.errors.some(e => e.code === 'CIN7_LOCATION'));
  });
});

test('Cin7 restaging exposes a previously posted opening that disappeared from the mapping', async t => {
  const h = await installation();
  t.after(() => h.close());
  const input = await smallSnapshot();
  const first = await stageCin7(h.command, input);
  assert.deepEqual(first.errors, []);
  await applyCin7(h.command, first.id, first.version, reviewReason);
  editFile(input, 'availability-1.json', d => { Object.assign(d.ProductAvailabilityList[0], { OnHand: 0, StockOnHand: 0, Available: 0 }); });
  input.controls.csv = 'Warehouse,Bin,Unit,Quantity,Value\nCascadia West,West B-02,Item,0,0\n';
  const revised = await stageCin7(h.command, input);
  assert.ok(revised.errors.some(e => e.kind === 'positions' && e.sourceId));
  await h.command('import.review', { batchId: revised.id, version: revised.version, stage: 'mapped', reason: reviewReason }, { error: 'IMPORT_ERRORS' });
  assert.equal((await h.state()).positions[0].quantity, '10.125');
});

test('Cin7 reviewed profile replacement clears a removed default email and stale payment terms', async t => {
  const h = await installation();
  t.after(() => h.close());
  const input = await smallSnapshot();
  const first = await stageCin7(h.command, input);
  assert.deepEqual(first.errors, []);
  await applyCin7(h.command, first.id, first.version, reviewReason);
  editFile(input, 'customers-1.json', d => { d.CustomerList[0].Contacts = []; d.CustomerList[0].PaymentTerm = 'Custom schedule'; });
  const next = await stageCin7(h.command, input);
  const key = next.source.records.find(r => r.kind === 'parties' && r.payload.name === 'Atelier Ångström').sourceId;
  const revised = await h.command('import.revise', { batchId: next.id, version: next.version, decisions: [{ kind: 'parties', key, action: 'replace' }], reason: reviewReason });
  assert.deepEqual(revised.errors, []);
  await applyCin7(h.command, revised.id, revised.version, reviewReason);
  const customer = (await h.state()).parties.find(p => p.kind === 'customer' && !p.contacts.length);
  assert.equal(customer.email, null);
  assert.equal(customer.paymentTerms ?? null, null);
});

test('Cin7 rejects unreadable or credential-bearing originals before retention', async t => {
  const h = await installation();
  t.after(() => h.close());
  for (const invalid of ['credential field', 'malformed JSON']) await t.test(invalid, async () => {
    const input = await smallSnapshot();
    if (invalid === 'credential field') editFile(input, 'me.json', d => { d.apiKey = 'ordinary inert test marker'; });
    else input.files.find(f => f.name === 'me.json').json = '{invalid';
    const response = await h.request('/api/pier/commands', { method: 'POST', body: { commandId: crypto.randomUUID(), type: 'import.stage', payload: input } });
    assert.ok(response.status >= 400);
    assert.equal((await h.state()).imports.length, 0);
  });
});

test('Cin7 schema accepts an explicit full backorder quantity without the optional flag', async t => {
  const h = await installation();
  t.after(() => h.close());
  const input = await smallSnapshot();
  editFile(input, 'sale-1.json', d => {
    for (const line of d.Order.Lines) {
      delete line.Backorder;
      line.Total = 8.90625;
    }
    Object.assign(d.Order, { Total: 17.8125, TotalBeforeTax: 17.8125, Tax: 0 });
  });
  const batch = await stageCin7(h.command, input);
  assert.deepEqual(batch.errors, []);
  const applied = await applyCin7(h.command, batch.id, batch.version, reviewReason);
  assert.equal(applied.moveIn.counts.orders.carried, 1);
  const [order] = (await h.state()).orders;
  assert.equal(order.total, '17.812500000000');
  assert.deepEqual(order.lines.map(l => l.backorder), ['1.25', '1.25']);
});

test('Cin7 refuses inconsistent product identity in stock and order evidence', async t => {
  const h = await installation();
  t.after(() => h.close());
  for (const [file, change] of [
    ['availability-1.json', d => { d.ProductAvailabilityList[0].SKU = 'TL-0140'; }],
    ['purchase-1.json', d => { d.Order.Lines[0].SKU = 'TL-0140'; }],
  ]) {
    const input = await smallSnapshot();
    editFile(input, file, change);
    const batch = await stageCin7(h.command, input);
    assert.ok(batch.errors.some(e => e.code === 'CIN7_PRODUCT' && e.location.artifact === file));
    await h.command('import.review', { batchId: batch.id, version: batch.version, stage: 'mapped', reason: reviewReason }, { error: 'IMPORT_ERRORS' });
  }
});

test('Cin7 CLI checks transport before opening an owner session file', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  await assert.rejects(run(process.execPath, ['scripts/move-in-cin7.mjs', 'preview', 'http://example.invalid',
    '/missing-cin7-owner-session', 'manifest.json']), error => /HTTPS/.test(error.stderr) && !error.stderr.includes('ENOENT'));
});

test('Cin7 manifest rejects unrecognized metadata before packaging a command', async t => {
  const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const dir = await mkdtemp(join(tmpdir(), 'cin7-manifest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const copy = JSON.parse(await readFile(manifest, 'utf8'));
  copy.headers = { authorization: 'inert test field' };
  copy.files = [];
  const url = pathToFileURL(join(dir, 'manifest.json'));
  await writeFile(url, JSON.stringify(copy));
  await writeFile(join(dir, copy.controls), '');
  await assert.rejects(cin7Input(url), /manifest/i);
});

test('Cin7 name correction preserves destination email and terms absent from both snapshots', async t => {
  const h = await installation();
  t.after(() => h.close());
  const input = await smallSnapshot();
  editFile(input, 'customers-1.json', d => { d.CustomerList[0].Contacts = []; d.CustomerList[0].PaymentTerm = 'Custom schedule'; });
  const first = await stageCin7(h.command, input);
  await applyCin7(h.command, first.id, first.version, reviewReason);
  const customer = (await h.state()).parties.find(p => p.kind === 'customer' && !p.contacts.length);
  const local = await h.command('party.save', { ...customer, email: 'local@example.test' });
  await h.command('customer.profile', { customerId: local.id, version: local.version, contacts: [], addresses: local.addresses, paymentTerms: 'net60', reason: reviewReason });
  editFile(input, 'customers-1.json', d => { d.CustomerList[0].DisplayName = 'Corrected name'; });
  const next = await stageCin7(h.command, input);
  const key = next.source.records.find(r => r.payload.name === 'Corrected name').sourceId;
  const revised = await h.command('import.revise', { batchId: next.id, version: next.version, decisions: [{ kind: 'parties', key, action: 'replace' }], reason: reviewReason });
  await applyCin7(h.command, revised.id, revised.version, reviewReason);
  const updated = (await h.state()).parties.find(p => p.id === local.id);
  assert.deepEqual([updated.email, updated.paymentTerms?.kind], ['local@example.test', 'net60']);
});

test('Cin7 accounts for contact and address IDs absent from native text profiles', async t => {
  const h = await installation();
  t.after(() => h.close());
  const input = await smallSnapshot();
  const batch = await stageCin7(h.command, input);
  assert.deepEqual(batch.errors, []);
  const customers = JSON.parse(input.files.find(f => f.name === 'customers-1.json').json).CustomerList;
  const suppliers = JSON.parse(input.files.find(f => f.name === 'suppliers.json').json).SupplierList;
  const retained = batch.moveIn.retainedFields.filter(f => f.field === 'ID');
  const parties = [...customers, ...suppliers];
  for (const [source, kind] of [['Contacts', 'contacts'], ['Addresses', 'addresses']]) {
    const ids = parties.flatMap(party => party[source]).filter(row => row.ID);
    assert.equal(retained.find(f => f.kind === kind)?.affectedRows, ids.length);
  }
});
