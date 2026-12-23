import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { installation } from './harness.mjs';

const salesName = 'sales-orders.csv';
const customerName = 'Atelier "Éclat", Québec';
const retainedRows = {
  10: 'Duplicate of row 2, confirmed against the source order.',
  11: 'Fulfilled before cutover.',
  12: 'Started in inFlow. Reconcile the remaining shipment separately.',
  13: 'Quotation only.',
  14: 'Cancelled in inFlow.',
  16: 'No reviewed conversion from the sales unit.',
  17: 'Case conversion will be reviewed separately.',
  18: 'Customer identity needs source review.',
  19: 'Invalid source time needs correction.',
  20: 'Serialized item needs separate reconciliation.',
};

async function input() {
  // Exercise the same header recognition and field maps as the upload form.
  const bundle = await build({
    stdin: {
      contents: "export { parseCSV } from './src/pier/import-csv'; export { recognise, applyPreset } from './src/pier/import-presets';",
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, format: 'esm',
  });
  const { parseCSV, recognise, applyPreset } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
  const root = new URL('../fixtures/movein/', import.meta.url);
  const names = ['inflow-sales/product-details.csv', 'inflow-sales/customers.csv', 'inflow/stock-levels.csv', 'inflow-sales/stock-check.csv', `inflow-sales/${salesName}`];
  const files = await Promise.all(names.map(async path => {
    const name = path.split('/').at(-1);
    const csv = await readFile(new URL(path, root), 'utf8');
    const rows = parseCSV(csv);
    const preset = recognise('inflow', name, rows);
    assert.ok(preset, `Missing inFlow preset for ${name}`);
    const { preset: _, ...file } = applyPreset({ name, csv }, preset, rows, 'inFlow Inventory');
    return file;
  }));
  return {
    provider: 'inflow', namespace: 'inflow:December-cutover', sourceVersion: 'inFlow Sales orders',
    exportedAt: '2026-12-01T20:00:00Z', cutoffTimezone: 'America/Chicago', mappingRevision: '1',
    currency: 'USD', filters: 'Detailed sales orders and separate opening stock evidence', files,
  };
}

async function freeze(h, batch) {
  assert.deepEqual(batch.errors, []);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
    batch = await h.command('import.review', {
      batchId: batch.id, version: batch.version, stage,
      reason: 'Checked open orders against the original and quantities and values against the stock report.',
    });
  }
  return batch;
}

test('native inFlow Sales Orders preserve open demand, report exceptions and replay only inside the owner installation', async t => {
  const h = await installation();
  t.after(() => h.close());
  const payload = await input();
  const sale = payload.files.find(f => f.name === salesName);
  sale.csv = '\uFEFF' + sale.csv.replace('Blue cap for line B,3,ea,4.50,,', 'Blue cap for line B,3,ea,4.50,10%,12.15');
  const products = payload.files.find(f => f.name === 'product-details.csv');
  assert.equal(products.columns.name, 'Description');
  products.csv = products.csv.replace('oil,Machine oil,', 'oil,,');
  assert.equal(sale.kind, 'orders');
  assert.equal(sale.columns.promiseDate, 'RequestedShipDate');
  const blocked = await h.command('import.stage', payload);
  const expected = [
    [10, 'DUPLICATE', /repeats CSV row 2/],
    [11, 'OPEN_DOCUMENT', /Only Unfulfilled/],
    [12, 'OPEN_DOCUMENT', /Only Unfulfilled/],
    [13, 'OPEN_DOCUMENT', /quoted/],
    [14, 'OPEN_DOCUMENT', /cancelled/],
    [15, 'DATE', /blank source date/],
    [16, 'UNIT', /ProductQuantityUoM is blank/],
    [17, 'UNIT', /does not match its base unit/],
    [18, 'ORPHAN', /Unresolved source reference/],
    [19, 'DATE', /optionally followed by a time/],
    [20, 'UNSUPPORTED_TRACKING', /lot\/serial/],
  ];
  for (const [row, code, message] of expected) {
    const diagnostic = blocked.errors.find(e => e.code === code && e.location?.artifact === salesName && e.location?.row === row);
    assert.match(diagnostic?.message ?? '', message, `Expected ${code} on CSV row ${row}`);
  }
  await h.command('import.review', { batchId: blocked.id, version: blocked.version, stage: 'mapped', reason: 'Unresolved source errors' }, { error: 'IMPORT_ERRORS' });
  assert.deepEqual((await h.state()).orders, []);

  const fulfilledLine = sale.csv.split('\n').find(line => line.startsWith('SO-62007,Fulfilled,'));
  const mixedStatus = structuredClone(payload);
  const mixedSale = mixedStatus.files.find(f => f.name === salesName);
  mixedSale.csv += fulfilledLine.replace('SO-62007', 'SO-62001') + '\n';
  mixedSale.excludedRows = { ...retainedRows, 21: 'Marked fulfilled in the source.' };
  const mixed = await h.command('import.stage', mixedStatus);
  assert.ok(mixed.errors.some(e => e.code === 'OPEN_DOCUMENT' && e.location?.row === 2 && /row 21/.test(e.message)));

  sale.excludedRows = retainedRows;
  sale.inflowPromiseDates = { 'SO-62011': '2026-02-30', 'SO-62001': '2026-12-06' };
  const invalidDates = await h.command('import.stage', payload);
  assert.ok(invalidDates.errors.some(e => e.code === 'DATE' && e.location?.row === 15));
  assert.ok(invalidDates.errors.some(e => e.code === 'DATE' && /SO-62001/.test(e.message)));

  sale.inflowPromiseDates = { 'SO-62011': '2026-12-16' };
  const frozen = await freeze(h, await h.command('import.stage', payload));
  assert.equal(frozen.moveIn.excluded.length, expected.length - 1);
  assert.ok(frozen.moveIn.coverage.some(c => c.artifact === salesName && /unnamed/i.test(c.column) && c.disposition === 'retained only'));
  assert.equal(frozen.moveIn.controls.every(c => c.matched), true);
  const firstRow = frozen.moveIn.sourceRows.find(r => r.kind === 'orders');
  assert.equal(firstRow.original.Customer, customerName);
  assert.equal(firstRow.original.ProductDescription, 'Blue cap, 4" thread');
  assert.equal(firstRow.original.OrderRemarks, 'Call at receiving, use door "B".\nLeave with dispatch.');
  assert.equal(firstRow.original.RequestedShipDate, '12/7/2026 4:05:00 PM');
  const reviewedDateRow = frozen.moveIn.sourceRows.find(r => r.kind === 'orders' && r.location.row === 15);
  assert.equal(reviewedDateRow.original.RequestedShipDate, '');
  assert.equal(reviewedDateRow.mapped.promiseDate, '2026-12-16');

  const committed = await h.command('import.commit', { batchId: frozen.id, version: frozen.version });
  const original = frozen.source.artifacts.find(a => a.name === salesName);
  const download = `/api/pier/imports/${frozen.id}/originals/${original.sha256}`;
  const response = await h.request(download);
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(sale.csv));

  const before = await h.invariant();
  assert.equal(before.orders.length, 7);
  assert.equal(before.movements.length, 3);
  assert.equal(committed.postedRows.filter(row => row.kind === 'orders').length, 9);
  const linkedOrder = key => committed.links.find(link => link.kind === 'orders' && link.key === key)?.id;
  const order = before.orders.find(row => row.id === linkedOrder('SO-62001:line:1'));
  assert.ok(order);
  assert.equal(order.id, linkedOrder('SO-62001:line:2'));
  assert.equal(order.promiseDate, '2026-12-07');
  assert.equal(before.parties.find(p => p.id === order.customerId).name, customerName);
  assert.deepEqual(order.lines.map(line => [before.items.find(i => i.id === line.itemId).sku, line.quantity, line.dispatched]), [
    ['CAP-B', '2', '0'], ['OIL', '0.75', '0'],
  ]);
  assert.equal(before.items.find(i => i.sku === 'OIL').name, 'oil');
  const repeatedSku = before.orders.find(row => row.id === linkedOrder('SO-62002:line:1'));
  assert.ok(repeatedSku);
  assert.equal(repeatedSku.promiseDate, '2026-12-08');
  assert.deepEqual(repeatedSku.lines.map(line => line.quantity), ['3', '3']);
  assert.deepEqual(repeatedSku.lines.map(line => line.price), ['4.5', '4.05']);
  const baseUnitOrder = committed.postedRows.find(row => row.key === 'SO-62003:line:1');
  assert.equal(baseUnitOrder.payload.unit, 'ea');
  assert.equal(baseUnitOrder.payload.quantity, '4.5');
  assert.equal(before.orders.find(row => row.id === linkedOrder('SO-62011:line:1')).promiseDate, '2026-12-16');
  assert.ok(before.reservations.some(r => r.orderId === order.id));

  const replay = await freeze(h, await h.command('import.stage', payload));
  const noOp = await h.command('import.commit', { batchId: replay.id, version: replay.version });
  assert.deepEqual(noOp.postedRows, []);
  const after = await h.invariant();
  for (const kind of ['orders', 'reservations', 'movements', 'positions']) assert.deepEqual(after[kind], before[kind]);

  const other = await installation();
  t.after(() => other.close());
  assert.equal((await other.request(download)).status, 409);
  await other.command('import.commit', { batchId: frozen.id, version: frozen.version }, { error: 'NOT_FOUND' });
  const login = await other.request('/auth/dev/enter?as=owner', { as: '', headers: { 'x-rer-dev-key': other.devKey } });
  assert.equal(login.status, 303);
  const foreign = login.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
  assert.equal((await h.request(download, { as: foreign })).status, 401);
  assert.equal((await h.request('/api/pier/state', { as: foreign })).status, 401);
  const empty = await other.state();
  for (const kind of ['items', 'orders', 'reservations', 'movements', 'imports']) assert.deepEqual(empty[kind], []);
  await verifyLotMoveIn(t);
  await verifyOpenOrderTerms(t);
});

const commit = async (h, batch) => {
  batch = await freeze(h, batch);
  return h.command('import.commit', { batchId: batch.id, version: batch.version });
};

const teaProducts = 'ProductName,SKU,Uom,Cost,TrackLots,TrackExpiry,UnitPrice\nSencha,SEN,ea,2.35,TRUE,TRUE,4.1\nRooibos,ROO,ea,1.1,TRUE,TRUE,2\nTin,TIN,ea,0.5,FALSE,FALSE,\n';
const teaStock = 'ProductName,Location,Sublocation,LotNumber,ExpiryDate,Quantity\nSencha,Main,A1,S-1,6/30/2027,10\nSencha,Main,A1,S-2,3/31/2027,5\nSencha,Shop,F1,S-1,6/30/2027,4\nTin,Main,A1,,,7\n';
const teaCheck = 'Warehouse,Bin,Unit,Quantity,Value\nMain,A1,ea,22,38.75\nShop,F1,ea,4,9.4\n';
const teaMove = (stock = {}) => ({
  provider: 'inflow', namespace: 'inflow:synthetic-tea', sourceVersion: 'lot export', mappingRevision: '1', exportedAt: '2026-12-23T00:00:00Z', cutoffTimezone: 'America/Los_Angeles', currency: 'USD',
  files: [
    { name: 'products.csv', kind: 'items', csv: teaProducts, columns: { key: 'ProductName', sku: 'SKU', name: 'ProductName', unit: 'Uom', openingCost: 'Cost', lotTracking: 'TrackLots', salesPrice: 'UnitPrice' }, constants: { packSize: '1' }, archivedColumns: { TrackExpiry: 'Expiry dates move with each lot.' } },
    { name: 'stock.csv', kind: 'positions', csv: teaStock, columns: { itemKey: 'ProductName', warehouse: 'Location', bin: 'Sublocation', quantity: 'Quantity', lot: 'LotNumber', expiry: 'ExpiryDate' }, constants: { status: 'sellable' }, dateFormat: 'M/D/YYYY', ...stock },
    { name: 'check.csv', kind: 'controls', csv: teaCheck, columns: { warehouse: 'Warehouse', bin: 'Bin', unit: 'Unit', quantity: 'Quantity', value: 'Value' } },
    { name: 'customers.csv', kind: 'customers', csv: 'Name\nMaple Pantry\n', columns: { key: 'Name', name: 'Name' } },
    { name: 'orders.csv', kind: 'orders', csv: 'Order,Customer,Product,Open,Ship\nSO-1,Maple Pantry,Sencha,8,1/4/2027\n', columns: { orderKey: 'Order', customerKey: 'Customer', itemKey: 'Product', quantity: 'Open', promiseDate: 'Ship' }, lineIdentity: 'document-ordinal', quantityMeaning: 'remaining', dateFormat: 'M/D/YYYY' },
  ],
});
const lotsOf = (state, itemId) => state.tracePositions.filter(p => p.itemId === itemId && p.quantity !== '0').map(p => [p.lot, p.expiry, state.locations.find(l => l.id === p.locationId).name, p.quantity]).sort();

/** Stock kept in lots opens with each lot, expiry date and cost, ships the earliest expiry first and undoes completely. */
async function verifyLotMoveIn(t) {
  const h = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => h.close());
  const refused = async (csv, code, pattern, row, extra = {}) => {
    const batch = await h.command('import.stage', teaMove({ csv, ...extra }));
    assert.ok(batch.errors.some(e => e.code === code && pattern.test(e.message) && e.location?.row === row), JSON.stringify(batch.errors));
  };
  await refused(teaStock.replace('S-2,', ','), 'TRACE_LOT', /lot/, 3);
  await refused(teaStock.replace('S-2,3/31/2027', 'S-1,6/30/2027'), 'DUPLICATE', /lot/, 3);
  await refused(teaStock.replace('3/31/2027', '31/3/2027'), 'DATE', /expiry date/, 3);
  await refused(teaStock.replace('Tin,Main,A1,,,', 'Tin,Main,A1,,1/1/2028,'), 'TRACE_LOT', /expiry/, 5);
  await refused(teaStock.replace('Shop,F1,S-1,6/30/2027', 'Shop,F1,S-1,7/1/2027'), 'TRACE_IDENTITY', /expiry/, 4);
  const unmapped = teaMove().files[1].columns; delete unmapped.lot; delete unmapped.expiry;
  await refused(teaStock, 'UNSUPPORTED_TRACKING', /LotNumber/, 2, { columns: unmapped, archivedColumns: { LotNumber: 'Not needed', ExpiryDate: 'Not needed' } });
  assert.deepEqual((await h.state()).positions, []);

  const posted = await commit(h, await h.command('import.stage', teaMove()));
  let state = await h.invariant();
  const item = name => state.items.find(i => i.name === name);
  const sencha = item('Sencha');
  assert.deepEqual([sencha, item('Rooibos'), item('Tin')].map(i => i.tracePolicy && [i.tracePolicy.mode, i.tracePolicy.allocation]), [['lot', 'fefo'], ['lot', 'fefo'], undefined]);
  assert.deepEqual(lotsOf(state, sencha.id), [['S-1', '2027-06-30', 'A1', '10'], ['S-1', '2027-06-30', 'F1', '4'], ['S-2', '2027-03-31', 'A1', '5']]);
  const report = await (await h.request('/api/pier/reports')).json();
  assert.equal(report.valuation.total, '48.150000000000');

  const [order] = state.orders;
  await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'First', lines: [{ orderLineId: order.lines[0].id, quantity: '8' }] });
  state = await h.invariant();
  assert.deepEqual(lotsOf(state, sencha.id), [['S-1', '2027-06-30', 'A1', '7'], ['S-1', '2027-06-30', 'F1', '4']]);
  await h.command('import.undo', { batchId: posted.id, version: posted.version, reason: 'Already shipped from it' }, { error: 'IMPORT_DEPENDENCY' });

  // The way out carries each lot too, with its own cost and a recalled lot still held.
  await h.command('trace.quarantine', { identityId: state.traceIdentities.find(i => i.lot === 'S-1').id, reason: 'Supplier recall' });
  const snapshot = await (await h.request('/api/pier/native-export')).json();
  const list = async (source, name) => (await (await source.request(`/api/pier/lists/${name}.csv`)).text()).trim().split('\r\n').slice(1).sort();
  assert.deepEqual(await list(h, 'stock'), [
    '"SEN","Sencha","ea","Main","A1","quarantine","7","2.35","S-1","","2027-06-30","yes"', '"SEN","Sencha","ea","Shop","F1","quarantine","4","2.35","S-1","","2027-06-30","yes"', '"TIN","Tin","ea","Main","A1","sellable","7","0.50","","","",""',
  ]);
  assert.deepEqual((await list(h, 'lots-shipped')).map(row => row.split(',').slice(4).join()), ['"SEN","Sencha","ea","S-1","","2027-06-30","3","0"', '"SEN","Sencha","ea","S-2","","2027-03-31","5","0"']);
  const elsewhere = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => elsewhere.close());
  await commit(elsewhere, await elsewhere.command('import.stage', snapshot));
  const moved = await elsewhere.invariant(), placed = s => s.tracePositions.filter(p => p.quantity !== '0').map(p => [p.lot, p.expiry, p.status, p.quantity]).sort();
  assert.deepEqual(placed(moved), [['S-1', '2027-06-30', 'quarantine', '4'], ['S-1', '2027-06-30', 'quarantine', '7']]);
  assert.deepEqual(placed(moved), placed(await h.state()));
  const valued = async source => (await (await source.request('/api/pier/reports')).json()).valuation.total;
  assert.equal(await valued(elsewhere), await valued(h));

  const second = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => second.close());
  const again = await commit(second, await second.command('import.stage', teaMove()));
  // A price edited since the move leaves with it; any other edited record stops the undo and is named.
  const edited = (await second.state()).priceLists[0];
  await second.command('priceList.save', { ...edited, price: '9.25' });
  await second.command('import.undo', { batchId: again.id, version: again.version, reason: 'Withdraw an untouched move' });
  state = await second.invariant();
  for (const kind of ['items', 'locations', 'orders', 'positions', 'traceIdentities', 'traceEvents', 'traceReservations', 'priceLists']) assert.deepEqual(state[kind] ?? [], [], kind);
  const third = await commit(second, await second.command('import.stage', teaMove()));
  const tin = (await second.state()).items.find(i => i.sku === 'TIN');
  await second.command('item.save', { ...tin, name: 'Tea tin' });
  const stopped = await second.command('import.undo', { batchId: third.id, version: third.version, reason: 'After an edit' }, { error: 'IMPORT_DEPENDENCY' });
  assert.match(stopped.error.message, /TIN/);
}

const shopOrders = `Order,Customer,Product,Open,Ship,Price,Discount,ProductSubtotal,PO,Street,City,State,Country
SO-1,Maple Pantry,Sencha,8,2027-01-04,5.25,,,PO 881,100 Main St,Salem,or,USA
SO-1,Maple Pantry,Tin,4,2027-01-04,2,10%,7.2,,,,,
SO-2,Copper Pantry,Tin,2,2027-01-04,,,,,,,,
SO-3,Copper Pantry,Sencha,1,2027-01-04,,,,,,,,
`;
const shopContacts = `Name,Email,ContactName,Phone,BillingAddress1,BillingCity,BillingState,DefaultPaymentTerms,Custom1
Maple Pantry,accounts@maple.example.com,A. Birch,(503) 555-0110,100 Main St,Salem,OR,NET 30,60.00
Copper Pantry,,,,,,,,
`;
const shopMove = (csv, customers = shopContacts) => ({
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

/** Open orders keep their number, agreed prices, PO and ship-to, so their shipments can be invoiced. */
async function verifyOpenOrderTerms(t) {
  const h = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => h.close());
  const refused = async (csv, code, row) => {
    const batch = await h.command('import.stage', shopMove(csv));
    assert.ok(batch.errors.some(e => e.code === code && (!row || e.location?.row === row)), JSON.stringify(batch.errors));
  };
  await refused(shopOrders.replace(',5.25,', ',5.25 USD,'), 'PRICE', 2);
  await refused(shopOrders.replace('10%,7.2,,,,,', '10%,7.2,,9 Other St,,,'), 'DOCUMENT_CONFLICT');

  await commit(h, await h.command('import.stage', shopMove(shopOrders)));
  const state = await h.invariant();
  const open = reference => state.orders.find(o => o.reference === reference);
  const first = open('SO-1');
  assert.deepEqual(first.lines.map(line => line.price), ['5.25', '2']);
  assert.equal(first.total, '50.000000000000');
  assert.equal(first.customerPO, 'PO 881');
  assert.deepEqual(first.shipTo, { address1: '100 Main St', city: 'Salem', state: 'OR', country: 'US' });
  // A price the source does not state stays unknown.
  assert.deepEqual([open('SO-2').total, open('SO-2').pricingStatus, open('SO-2').lines[0].price], [null, 'unpriced', null]);
  assert.equal(open('SO-3').lines[0].price, null);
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
  await verifyCustomerTerms(t);
}

/** Customers keep their email, address, payment terms and credit limit; a corrected export replaces them once reviewed. */
async function verifyCustomerTerms(t) {
  const h = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => h.close());
  for (const [from, to, code] of [['NET 30', 'NET 45', 'INVOICE_TERMS'], ['60.00', 'sixty', 'CREDIT_POLICY'], ['accounts@maple.example.com', 'accounts at maple', 'EMAIL']]) {
    const batch = await h.command('import.stage', shopMove(shopOrders, shopContacts.replace(from, to)));
    assert.ok(batch.errors.some(e => e.code === code && e.location?.row === 2), JSON.stringify(batch.errors));
  }
  await commit(h, await h.command('import.stage', shopMove(shopOrders)));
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

  // A corrected export replaces the price and limit only after each changed row is reviewed.
  let revised = await h.command('import.stage', shopMove(shopOrders.replace(',5.25,', ',5.5,'), shopContacts.replace('60.00', '80.00')));
  const changed = [];
  while (revised.errors.length) {
    const [{ code, details }] = revised.errors;
    assert.equal(code, 'REVISION_REVIEW');
    changed.push(details.key);
    revised = await h.command('import.revise', { batchId: revised.id, version: revised.version, reason: 'Corrected in the source', decisions: [{ kind: details.kind, key: details.key, action: 'replace' }] });
  }
  assert.deepEqual(changed, ['customers:Maple Pantry', 'SO-1:line:1']);
  // A price agreed after the preview would change what these orders come to, so the preview is made again.
  const frozen = await freeze(h, revised);
  await h.command('priceList.save', { customerId: copper.id, itemId: item.id, price: '2.5' });
  await h.command('import.commit', { batchId: frozen.id, version: frozen.version }, { error: 'STALE_IMPORT' });
  revised = await h.command('import.stage', shopMove(shopOrders.replace(',5.25,', ',5.5,'), shopContacts.replace('60.00', '80.00')));
  while (revised.errors.length) revised = await h.command('import.revise', { batchId: revised.id, version: revised.version, reason: 'Corrected in the source', decisions: [{ kind: revised.errors[0].details.kind, key: revised.errors[0].details.key, action: 'replace' }] });
  await commit(h, revised);
  state = await h.invariant();
  assert.equal(party('Maple Pantry').creditPolicy.creditLimit, '80');
  const order = state.orders.find(o => o.reference === 'SO-1');
  assert.deepEqual([order.lines[0].price, order.total], ['5.5', '52.000000000000']);
}
