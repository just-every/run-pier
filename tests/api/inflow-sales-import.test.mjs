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
});
