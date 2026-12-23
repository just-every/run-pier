import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { installation } from './harness.mjs';
import { salesWorkbook } from './sales-workbook.mjs';
import { applyPreset, parseCSV, recognise } from './move-in-presets.mjs';

async function fixture(provider) {
  const root = new URL(`../fixtures/movein/${provider}/`, import.meta.url);
  const map = JSON.parse(await readFile(new URL('mapping.json', root), 'utf8'));
  return { provider, namespace: `${provider}:synthetic-company`, sourceVersion: 'documented-export-layout', mappingRevision: 'reviewed-1', exportedAt: '2026-10-17T00:00:00Z', cutoffTimezone: 'America/Chicago', currency: 'USD', filters: 'Active ordinary stock, wholly unreceived POs; independent controls from separately reviewed stock report', files: await Promise.all(map.map(async file => ({ ...file, csv: await readFile(new URL(file.name, root), 'utf8') }))) };
}
async function freeze(h, batch) {
  assert.deepEqual(batch.errors, []);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) batch = await h.command('import.review', { batchId: batch.id, version: batch.version, stage, reason: 'Compared retained source rows, unsupported columns, location/unit controls and open receipts.' });
  return batch;
}
test('guided CSV move-in: review source coverage, independent totals, atomic apply, replay and safe undo', async t => {
  const h = await installation();
  t.after(() => h.close());
  for (const provider of ['cin7-core', 'inflow', 'fishbowl']) {
    await checkGuidedMoveIn(h, provider);
  }
});

/** An importer buys abroad: a supplier's currency is no obstacle, and its open lines take the owner's rate. */
async function checkForeignPurchases(h, input) {
  const foreign = structuredClone(input), purchase = foreign.files.find(f => f.kind === 'purchaseOrders'), suppliers = foreign.files.find(f => f.kind === 'suppliers');
  suppliers.csv = suppliers.csv.replace('USD', 'CNY');
  purchase.csv = purchase.csv.replaceAll('USD', 'CNY');
  const unmapped = await h.command('import.stage', foreign);
  assert.deepEqual(unmapped.errors.map(e => [e.code, e.location?.artifact]), [['CURRENCY', purchase.name], ['CURRENCY', purchase.name]]);
  purchase.columns.currency = 'Currency'; delete purchase.archivedColumns.Currency;
  const unrated = await h.command('import.stage', foreign);
  assert.ok(unrated.errors.some(e => e.code === 'CONVERSION_RATE' && /is in CNY/.test(e.message) && e.location.row === 2));
  const rated = await h.command('import.stage', { ...foreign, conversionRates: { CNY: '0.14' } });
  assert.deepEqual(rated.errors, []);
  assert.deepEqual(rated.reconciliation.expectedReceipts[0].lines.map(l => [l.price, l.source]), [
    ['0.196', { price: '1.4', currency: 'CNY', usdRate: '0.14' }], ['0.56', { price: '4', currency: 'CNY', usdRate: '0.14' }]]);
}

/** Cin7 Core's own reports: a part-received purchase and a part-shipped sale bring only what is still open, at the agreed price. */
async function checkCin7Reports(h, input) {
  const reports = {
    'InventoryList.csv': 'ProductCode,Name,Type,CostingMethod,Barcode,AverageCost,DefaultUnitOfMeasure\nCAP-B,Cap blue,Stock,FIFO,001012,1.5,ea\nOIL,Machine oil,Stock,FIFO,001013,4,kg\n',
    'Purchase Order Details.csv': 'PO #,Supplier,SKU,Quantity,Received Quantity,Cost,Unit,Required By,Currency\nPO-101,Harbor Castings,CAP-B,160,60,1.4,ea,2026-11-01,USD\n',
    'Sale Order Details.csv': 'Order #,Customer,SKU,Quantity,Shipped Quantity,Price,Total,Unit,Required By,Currency\nSO-7,Cedar Workshop,CAP-B,12,3,2.25,27.00,ea,2026-11-04,USD\nSO-7,Cedar Workshop,OIL,1,0,,,kg,2026-11-04,USD\n',
  };
  const recognised = Object.entries(reports).map(([name, csv]) => {
    const rows = parseCSV(csv), preset = recognise('cin7-core', name, rows);
    assert.ok(preset, `${name} is recognised`);
    const { preset: _, ...file } = applyPreset({ name, csv, kind: '' }, preset, rows, 'Cin7 Core');
    return file;
  });
  const source = { ...structuredClone(input), files: [...input.files.filter(f => ['positions', 'suppliers', 'customers', 'controls'].includes(f.kind)), ...recognised] };
  const batch = await h.command('import.stage', source);
  assert.deepEqual(batch.errors, []);
  assert.deepEqual(batch.reconciliation.expectedReceipts[0].lines.map(l => l.quantity), ['100']);
  assert.deepEqual(batch.reconciliation.remainingOrders[0].lines.map(l => [l.quantity, l.price]), [['9', '2.25'], ['1', null]]);
  assert.equal(batch.reconciliation.remainingOrders[0].reference, 'SO-7', 'the customer keeps quoting the number they were given');
  assert.equal(batch.reconciliation.expectedReceipts[0].reference, 'PO-101');
  // The order's own store fills it; free stock in another store stays there.
  const located = structuredClone(source), orderFile = located.files.find(f => f.kind === 'orders');
  orderFile.csv = orderFile.csv.replace('Order #,', 'Location,Order #,').replaceAll('\nSO-7', '\nWest,SO-7'); orderFile.columns.warehouse = 'Location';
  located.files.find(f => f.kind === 'purchaseOrders').constants = { warehouse: 'West' };
  const west = await h.command('import.stage', located);
  assert.deepEqual(west.errors, []);
  assert.equal(west.reconciliation.remainingOrders[0].warehouse, 'West');
  assert.equal(west.reconciliation.expectedReceipts[0].destinationWarehouse, 'West', 'the goods are expected where the order waits');
  assert.deepEqual(west.reconciliation.positions.map(p => p.reserved).sort(), ['0', '0', '0.5']);
  orderFile.csv = orderFile.csv.replace('kg,2026-11-04', 'kg,2026-12-01');
  assert.ok((await h.command('import.stage', located)).errors.some(e => e.code === 'DOCUMENT_CONFLICT' && /SO-7 differ in promise date \(2026-11-04 and 2026-12-01\)/.test(e.message)));
  const discounted = structuredClone(source);
  const sales = discounted.files.find(f => f.kind === 'orders'); sales.csv = sales.csv.replace('27.00', '24.30');
  assert.ok((await h.command('import.stage', discounted)).errors.some(e => e.code === 'PRICE' && e.location.row === 2));
}

/** Old stock whose cost the source never recorded comes across counted and named as unvalued, never at zero. */
async function checkUnknownCost(h, input) {
  const partial = structuredClone(input), file = kind => partial.files.find(f => f.kind === kind);
  file('positions').csv = file('positions').csv.replace('OIL,East,A1,2.5,kg,4', 'OIL,East,A1,2.5,kg,');
  const overstated = await h.command('import.stage', partial);
  assert.ok(overstated.errors.some(e => e.code === 'CONTROL_MISMATCH' && /2\.5 units have no cost/.test(e.message)));
  file('controls').csv = file('controls').csv.replace('kg,2.5,10', 'kg,2.5,0');
  const batch = await h.command('import.stage', partial);
  assert.deepEqual(batch.errors, []);
  assert.deepEqual(batch.moveIn.controls.map(c => c.unvaluedQuantity), [undefined, undefined, '2.5']);
  assert.deepEqual(batch.reconciliation.costEvidence.map(c => c.cost), ['1.5', '1.5', null]);
}

async function checkGuidedMoveIn(h, provider) {
  const input = await fixture(provider);
  if (provider === 'inflow') {
    // Keep originals intact while explicitly naming a bin for blank sublocations,
    // reading local source times and subtracting evidenced fulfilled quantities.
    const normalized = structuredClone(input), stockFile = normalized.files.find(f => f.kind === 'positions');
    stockFile.csv = stockFile.csv.replaceAll(',East,A1,', ',East,,'); stockFile.blankBin = 'Main stock';
    normalized.files.find(f => f.kind === 'controls').csv = normalized.files.find(f => f.kind === 'controls').csv.replaceAll('A1', 'Main stock');
    const purchase = normalized.files.find(f => f.kind === 'purchaseOrders');
    purchase.csv = purchase.csv.trim().split(/\r?\n/).map((line, index) => `${line}${index === 0 ? ',ReceivedUnits' : index === 1 ? ',1' : ',0.5'}`).join('\n').replaceAll('11/1/2026', '11/1/2026 14:18');
    purchase.columns.fulfilled = 'ReceivedUnits'; purchase.quantityMeaning = 'ordered-less-fulfilled';
    const normalizedBatch = await h.command('import.stage', normalized);
    assert.deepEqual(normalizedBatch.errors, []);
    assert.deepEqual(normalizedBatch.reconciliation.expectedReceipts[0].lines.map(l => l.quantity), ['2', '1']);
    assert.equal(normalizedBatch.reconciliation.expectedReceipts[0].promiseDate, '2026-11-01');
    assert.ok(Object.values(normalizedBatch.reconciliation.names).includes('Main stock'));
    const units = structuredClone(normalized); units.files.find(f => f.kind === 'purchaseOrders').csv = purchase.csv.replace(',ea,', ',case,');
    const unitBatch = await h.command('import.stage', units);
    assert.ok(unitBatch.errors.some(e => e.code === 'UNIT' && e.location.artifact === purchase.name && e.location.row === 2));
    const missingSku = structuredClone(input); missingSku.files.find(f => f.kind === 'items').csv = missingSku.files.find(f => f.kind === 'items').csv.replace(',CAP-B,', ',,');
    const skuBatch = await h.command('import.stage', missingSku);
    assert.ok(skuBatch.errors.some(e => e.code === 'INPUT' && /SKU/.test(e.message) && e.location.row === 2 && e.location.artifact === input.files.find(f => f.kind === 'items').name));
    const partial = structuredClone(normalized), completed = partial.files.find(f => f.kind === 'purchaseOrders');
    completed.csv = completed.csv.replace('PO-101,Unfulfilled', 'PO-101,Fulfilled').replace(',ea,1.4,1', ',ea,1.4,3');
    const completeBatch = await h.command('import.stage', partial);
    assert.ok(completeBatch.errors.some(e => e.code === 'OPEN_DOCUMENT' && e.location.row === 2));
    completed.excludedRows = { '2': 'Already received in full before cutoff; retained as source history only.' };
    const retained = await h.command('import.stage', partial);
    assert.deepEqual(retained.errors, []);
    assert.equal(retained.moveIn.excluded[0].location.row, 2);
    assert.equal(retained.source.records.find(r => r.kind === 'purchaseOrders').sourceId, 'PO-101:line:2');
    assert.equal(Buffer.from(retained.source.artifacts.find(a => a.name === purchase.name).original.base64, 'base64').toString('utf8'), completed.csv);
    assert.deepEqual((await h.state()).positions, []);
  }
  if (provider === 'cin7-core') { await checkForeignPurchases(h, input); await checkCin7Reports(h, input); await checkUnknownCost(h, input); }
  const bad = structuredClone(input);
  bad.files.find(f => f.kind === 'controls').csv = bad.files.find(f => f.kind === 'controls').csv.replace('15.75', '15.76');
  let batch = await h.command('import.stage', bad);
  assert.ok(batch.errors.some(e => e.code === 'CONTROL_MISMATCH'));
  await h.command('import.review', { batchId: batch.id, version: batch.version, stage: 'mapped', reason: 'Must refuse mismatched valuation' }, { error: 'IMPORT_ERRORS' });
  assert.deepEqual((await h.state()).positions, []);
  const unknown = structuredClone(input);
  unknown.files[0].columns.sku = 'No such column';
  const unknownBatch = await h.command('import.stage', unknown);
  assert.ok(unknownBatch.errors.some(e => e.code === 'MISSING_COLUMN' && e.field === 'No such column'));
  assert.ok(unknownBatch.errors.some(e => e.location.artifact === input.files[0].name));
  const duplicate = structuredClone(input), stock = duplicate.files.find(f => f.kind === 'positions');
  stock.csv += stock.csv.split(/\r?\n/)[1] + '\n';
  const dup = await h.command('import.stage', duplicate);
  assert.ok(dup.errors.some(e => e.code === 'DUPLICATE' && e.location.row > 1));
  const orphan = structuredClone(input), orphanStock = orphan.files.find(f => f.kind === 'positions');
  orphanStock.csv = orphanStock.csv.replace(provider === 'inflow' ? 'cap-blue' : 'CAP-B', 'ORPHAN');
  const orphanBatch = await h.command('import.stage', orphan);
  assert.ok(orphanBatch.errors.some(e => e.code === 'ORPHAN' || e.code === 'REQUIRED'));
  const unexplained = structuredClone(input);
  const retainedFile = unexplained.files.find(file => Object.keys(file.archivedColumns ?? {}).length);
  const [retainedColumn] = Object.keys(retainedFile.archivedColumns);
  delete retainedFile.archivedColumns[retainedColumn];
  const unexplainedBatch = await h.command('import.stage', unexplained);
  assert.ok(unexplainedBatch.errors.some(error =>
    error.code === 'UNMAPPED_COLUMN' && error.field === retainedColumn && error.location.artifact === retainedFile.name));
  await h.command('import.review', { batchId: unexplainedBatch.id, version: unexplainedBatch.version, stage: 'mapped', reason: 'Attempt to leave a source column unexplained' }, { error: 'IMPORT_ERRORS' });
  batch = await freeze(h, await h.command('import.stage', input));
  assert.equal(batch.moveIn.controls.every(control => control.matched), true);
  assert.equal(batch.moveIn.controls.length, 3);
  for (const file of input.files) {
    for (const [column, reason] of Object.entries(file.archivedColumns ?? {})) {
      const coverage = batch.moveIn.coverage.find(entry => entry.artifact === file.name && entry.column === column);
      assert.equal(coverage?.disposition, 'retained only', `${file.name}: ${column}`);
      assert.equal(coverage.reason, reason);
    }
  }
  assert.equal(batch.reconciliation.distinctSkus, 2);
  assert.equal(batch.reconciliation.expectedReceipts.length, 1);
  assert.deepEqual(batch.reconciliation.expectedReceipts[0].lines.map(l => l.quantity), ['3', '1.5']);
  for (const submitted of input.files) {
    const original = batch.source.artifacts.find(artifact => artifact.name === submitted.name);
    assert.ok(original, `The batch retains ${submitted.name}`);
    assert.equal(Buffer.from(original.original.base64, 'base64').toString('utf8'), submitted.csv);
  }
  const commandId = randomUUID(), payload = { batchId: batch.id, version: batch.version };
  if (provider === 'cin7-core') {
    await h.db.prepare("CREATE TRIGGER stop_movein BEFORE INSERT ON pier_import_graphs BEGIN SELECT RAISE(ABORT,'interrupted move-in'); END").run();
    await h.command('import.commit', payload, { commandId, error: 'TRANSACTION' });
    const interrupted = await h.state();
    assert.equal(interrupted.items.length, 0); assert.equal(interrupted.locations.length, 0);
    assert.equal(interrupted.purchaseOrders.length, 0); assert.deepEqual(interrupted.positions, []);
    await h.db.prepare('DROP TRIGGER stop_movein').run();
  }
  const posted = await h.command('import.commit', payload, { commandId });
  assert.deepEqual(await h.command('import.commit', payload, { commandId }), posted);
  const beforeReplay = await h.invariant();
  assert.equal(beforeReplay.items.length, 2); assert.equal(beforeReplay.locations.length, 2);
  assert.equal(beforeReplay.positions.length, 3); assert.equal(beforeReplay.parties.length, 2);
  assert.deepEqual(beforeReplay.positions.map(p => p.quantity).sort(), ['0.5', '10.5', '2.5']);
  const replay = await freeze(h, await h.command('import.stage', input));
  const replayed = await h.command('import.commit', { batchId: replay.id, version: replay.version });
  const afterReplay = await h.state();
  assert.deepEqual(afterReplay.positions, beforeReplay.positions); assert.deepEqual(afterReplay.movements, beforeReplay.movements);
  assert.deepEqual(afterReplay.purchaseOrders, beforeReplay.purchaseOrders);
  await h.command('import.undo', { batchId: replayed.id, version: replayed.version, reason: 'Undo no-op replay first' });
  await h.command('import.undo', { batchId: posted.id, version: posted.version, reason: 'Withdraw untouched move-in' });
  const undone = await h.invariant();
  assert.equal(undone.items.length, 0); assert.equal(undone.locations.length, 0); assert.equal(undone.parties.length, 0);
  assert.equal(undone.purchaseOrders.length, 0); assert.deepEqual(undone.positions, []);
  assert.ok(undone.imports.find(b => b.id === posted.id).source.artifacts.every(a => a.original.base64));
}

async function cin7WorkbookInput() {
  const root = new URL('../fixtures/movein/cin7-core/', import.meta.url);
  const name = 'Product Availability.xlsx';
  const bytes = await readFile(new URL(name, root));
  return {
    bytes,
    input: {
      provider: 'cin7-core',
      namespace: 'cin7-core:synthetic-company',
      sourceVersion: 'Cin7 Core stock export',
      mappingRevision: '1',
      exportedAt: '2026-12-06T23:59:00Z',
      cutoffTimezone: 'America/Toronto',
      currency: 'USD',
      filters: 'Ordinary stock on hand at cutoff',
      files: [
        { name, kind: 'positions', xlsxBase64: bytes.toString('base64'), blankBin: 'Main stock' },
        {
          name: 'Inventory List.csv', kind: 'items',
          csv: await readFile(new URL('Inventory List.csv', root), 'utf8'),
          columns: { key: 'Product SKU', sku: 'Product SKU', name: 'Product Name', unit: 'Unit of Measure', barcode: 'Barcode' },
          constants: { packSize: '1' },
          archivedColumns: { Type: 'Stock products checked', Category: 'Retained product grouping', 'Costing Method': 'FIFO dates unavailable in the stock report' },
        },
        {
          name: 'workbook-stock-check.csv', kind: 'controls',
          csv: await readFile(new URL('workbook-stock-check.csv', root), 'utf8'),
          columns: { warehouse: 'Warehouse', bin: 'Bin', unit: 'Unit', quantity: 'Quantity', value: 'Value' },
        },
      ],
    },
  };
}

test('Cin7 Core stock workbooks open reviewed on-hand stock once in the signed-in company', async t => {
  await checkProductAvailability(t);
  await checkProductsStockLevel(t);
});

async function checkProductAvailability(t) {
  const h = await installation();
  t.after(() => h.close());
  const other = await installation();
  t.after(() => other.close());
  await other.command('item.save', { sku: 'CAP-BLU', name: 'Other company cap', unit: 'ea', packSize: '1' });
  const otherBefore = await other.state();
  const { bytes, input } = await cin7WorkbookInput();
  const workbook = input.files[0];

  const bad = await h.command('import.stage', input);
  assert.ok(bad.errors.some(error => error.code === 'DUPLICATE' && error.location.artifact === workbook.name && error.location.row === 15));
  assert.ok(bad.errors.some(error => error.code === 'UNSUPPORTED_TRACKING' && error.location.artifact === workbook.name && error.location.row === 16));
  await h.command('import.review', { batchId: bad.id, version: bad.version, stage: 'mapped', reason: 'Unresolved duplicate and tracked stock' }, { error: 'IMPORT_ERRORS' });
  assert.deepEqual((await h.state()).positions, []);

  workbook.excludedRows = { 15: 'Duplicate of worksheet row 2', 16: 'Tracked lot stays in a separate reconciliation' };
  const staged = await freeze(h, await h.command('import.stage', input));
  assert.deepEqual(staged.moveIn.excluded.map(row => row.location.row), [15, 16]);
  assert.equal(staged.moveIn.excluded[1].original['Expiry Date'], '4/30/2027');
  assert.ok(staged.moveIn.sourceRows.some(row => row.location.row === 2 && row.original['Next Delivery'] === '12/7/2026'));
  assert.equal(staged.moveIn.controls.length, 8);
  assert.ok(staged.moveIn.controls.every(row => row.matched));
  const west = staged.moveIn.controls.find(row => row.locationKey === '["West","B-02"]' && row.unit === 'ea');
  assert.equal(west.expectedValue, '13.125000000000');
  assert.equal(west.actualValue, '13.125000000000');
  assert.equal(west.roundedValue, '13.130000000000');
  assert.equal(west.roundingDifference, '0.005000000000');
  const remapped = structuredClone(input);
  remapped.files[0] = { ...workbook, ...staged.moveIn.mappings[0], columns: { ...staged.moveIn.mappings[0].columns, quantity: 'Available' } };
  const wrongQuantity = await h.command('import.stage', remapped);
  assert.ok(wrongQuantity.errors.some(error => error.code === 'MAPPING_FIELD' && error.field === 'quantity' && /On Hand/.test(error.message)));
  await h.command('import.review', { batchId: wrongQuantity.id, version: wrongQuantity.version, stage: 'mapped', reason: 'Wrong quantity column' }, { error: 'IMPORT_ERRORS' });
  const original = staged.source.artifacts.find(file => file.name === workbook.name);
  const originalPath = `/api/pier/imports/${staged.id}/originals/${original.sha256}`;
  const download = await h.request(originalPath);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  assert.notEqual((await other.request(originalPath)).status, 200);
  await other.command('import.commit', { batchId: staged.id, version: staged.version }, { error: 'NOT_FOUND' });

  await h.command('import.commit', { batchId: staged.id, version: staged.version });
  const opened = await h.invariant();
  assert.deepEqual(opened.items.map(item => [item.sku, item.name, item.unit, item.barcode ?? '']).sort(), [
    ['BN-DARK', 'Café torréfié – noir', 'kg', ''],
    ['CAP-BLU', 'Bouchon, bleu "Éco"', 'ea', '000891230011'],
    ['GL-250', 'Verre 250 mL', 'ea', '000891230029'],
  ]);
  assert.equal(opened.positions.length, 12);
  const cap = opened.items.find(item => item.sku === 'CAP-BLU');
  const bin = opened.locations.find(location => location.warehouse === 'Québec, "Nord"' && location.name === 'A-01');
  assert.equal(opened.positions.find(position => position.itemId === cap.id && position.locationId === bin.id).quantity, '4.5');
  assert.equal(opened.movements.length, 12);
  assert.ok(opened.locations.some(location => location.warehouse === 'West' && location.name === 'Main stock'));
  const report = await h.request('/api/pier/reports');
  assert.equal(report.status, 200);
  const { valuation } = await report.json();
  assert.equal(valuation.total, '100.130000000000');
  assert.equal(valuation.reconciliation.openings, '100.130000000000');

  const replay = await freeze(h, await h.command('import.stage', input));
  await h.command('import.commit', { batchId: replay.id, version: replay.version });
  const afterReplay = await h.state();
  const otherAfter = await other.state();
  assert.deepEqual(otherAfter.imports, otherBefore.imports);
  for (const key of ['items', 'locations', 'positions', 'movements']) {
    assert.deepEqual(afterReplay[key], opened[key], key);
    assert.deepEqual(otherAfter[key], otherBefore[key], `other company ${key}`);
  }
}

async function checkProductsStockLevel(t) {
  const h = await installation();
  t.after(() => h.close());
  const { input } = await cin7WorkbookInput();
  const report = salesWorkbook([
    ['SKU', 'Product', 'Unit', 'Quantity On Hand', 'Location', 'Unit Cost', 'Available', 'Allocated', 'On Order', 'Stock On Hand', 'Reorder Quantity', 'Barcode'],
    ['CAP-BLU', 'Bouchon, bleu "Éco"', 'ea', '4.5', 'West', '2.5', '3', '1.5', '12', '11.25', '12', '000891230011'],
  ]);
  input.files[0] = { name: 'Products Stock Level.xlsx', kind: 'positions', xlsxBase64: Buffer.from(report).toString('base64') };
  input.files[2].csv = 'Warehouse,Bin,Unit,Quantity,Value\nWest,Receiving,ea,4.5,11.25\n';
  const noBin = await h.command('import.stage', input);
  assert.ok(noBin.errors.some(error => error.location?.row === 2 && /Bin/.test(error.message)));
  input.files[0].blankBin = 'Receiving';
  input.files[0].archivedColumns = { 'Reorder Quantity': 'Compare against the future Pier reorder list.' };
  const batch = await freeze(h, await h.command('import.stage', input));
  assert.equal(batch.moveIn.mappings[0].columns.quantity, 'Quantity On Hand');
  assert.equal(batch.moveIn.coverage.find(row => row.column === 'Reorder Quantity').reason, 'Compare against the future Pier reorder list.');
  assert.equal(batch.moveIn.controls[0].actualValue, '11.250000000000');
  await h.command('import.commit', { batchId: batch.id, version: batch.version });
  const opened = await h.invariant();
  assert.equal(opened.positions.length, 1);
  assert.equal(opened.positions[0].quantity, '4.5');
  assert.equal(opened.locations[0].name, 'Receiving');
}

test('Cin7 shipped sales and linked credits feed day-one net velocity after exact approval without stock or financial writes', async t => {
  const now = '2026-10-17T18:00:00Z';
  const h = await installation({ now }); t.after(() => h.close());
  const { files, ...source } = await fixture('cin7-core');
  const approve = async batch => {
    const frozen = await freeze(h, batch);
    return h.command('import.commit', { batchId: frozen.id, version: frozen.version });
  };
  const opening = await approve(await h.command('import.stage', { ...source, files }));
  const opened = await h.state();
  const caps = opened.items.find(item => item.sku === 'CAP-B');
  const oil = opened.items.find(item => item.sku === 'OIL');
  const supplier = opened.parties.find(party => party.kind === 'supplier');
  await h.command('supplierItem.save', { itemId: caps.id, supplierId: supplier.id, code: 'CAP-B', packSize: '1', minimum: '1', price: '1.5', leadDays: 10 });
  const baseline = await h.state();
  const historyFile = async (name, kind, columns) => ({
    name, kind, columns, csv: await readFile(new URL(`../fixtures/movein/cin7-core/${name}`, import.meta.url), 'utf8'),
  });
  const sales = await historyFile('shipped-sales.csv', 'shippedSales', {
    key: 'Shipped Line ID', orderKey: 'Sales Order', invoiceNumber: 'Invoice', customerKey: 'Customer', channel: 'Channel',
    channelOrderId: 'Channel Order ID', warehouse: 'Location', bin: 'Bin', date: 'Ship Date', itemKey: 'SKU',
    quantity: 'Shipped Quantity', unit: 'Unit', price: 'Net Unit Price', currency: 'Currency', cost: 'Unit Cost', salesRep: 'Sales Rep',
  });
  const credits = await historyFile('sales-credits.csv', 'salesCredits', {
    key: 'Credit Line ID', saleKey: 'Shipped Line ID', creditNumber: 'Credit Note', date: 'Credit Date', quantity: 'Credited Quantity',
  });
  const history = { ...source, exportedAt: now, files: [credits, sales] };
  const stage = (input = history) => h.command('import.stage', input);
  await h.db.prepare('CREATE TABLE history_sync_attempts (source TEXT NOT NULL)').run();
  for (const source of ['book', 'channel']) {
    await h.db.prepare(`CREATE TRIGGER history_observe_${source}_sync BEFORE INSERT ON pier_${source}_locks
      BEGIN INSERT INTO history_sync_attempts VALUES ('${source}'); END`).run();
  }
  const syncAttempts = async () => (await h.db.prepare('SELECT source FROM history_sync_attempts').all()).results;
  const forecasts = async () => {
    const response = await h.request('/api/pier/replenishment');
    assert.equal(response.status, 200);
    return response.json();
  };
  const forecastAt = async (item, warehouse) => (await forecasts()).find(f => f.itemId === item.id && f.warehouse === warehouse);
  const staged = await stage();
  const stagedAgain = await stage();
  assert.deepEqual(staged.moveIn.historyPeriod, { from: '2024-10-17', through: '2026-10-17' });
  assert.deepEqual(Object.keys(staged.reconciliation), ['salesHistory']);
  const missingMapping = structuredClone(history);
  delete missingMapping.files[1].columns.date;
  missingMapping.files[1].archivedColumns = { 'Ship Date': 'Test omits the shipment-date mapping.' };
  const incomplete = await stage(missingMapping);
  assert.ok(incomplete.errors.some(e => e.code === 'HISTORY_MAPPING' && e.field === 'date' && e.location.row === 1));
  await h.command('import.review', { batchId: incomplete.id, version: incomplete.version, stage: 'mapped', reason: 'Missing mapped ship date' }, { error: 'IMPORT_ERRORS' });
  assert.ok(staged.reconciliation.salesHistory.some(r => r.sourceId === 'S6' && r.status === 'ready'));
  assert.deepEqual(staged.moveIn.excluded.map(r => r.location.row), [8, 9]);
  assert.deepEqual(staged.reconciliation.salesHistory.filter(r => r.status === 'retained').map(r => r.sourceId).sort(), ['C-orphan', 'S-unit', 'S-unknown']);
  assert.ok(staged.reconciliation.salesHistory.find(r => r.sourceId === 'S-unknown').reason);
  assert.equal((await forecastAt(caps, 'East')).observedSold, '0');
  assert.equal(staged.source.records.find(r => r.sourceId === 'S3').payload.currency, 'CAD');
  assert.equal(staged.source.records.find(r => r.sourceId === 'S1').payload.channelOrderId, 'shop-10');
  await h.command('import.commit', { batchId: staged.id, version: staged.version }, { error: 'IMPORT_REVIEW' });
  const frozen = await freeze(h, staged);
  await h.command('import.commit', { batchId: frozen.id, version: frozen.version - 1 }, { error: 'STALE' });
  const effects = ['positions', 'movements', 'reservations', 'orders', 'shipments', 'invoices', 'invoiceCredits', 'invoicePayments', 'bookJobs', 'correspondence', 'purchaseOrders'];
  const noOperationalWrites = async () => {
    const state = await h.state();
    for (const key of effects) {
      assert.ok(Array.isArray(baseline[key]), key);
      assert.deepEqual(state[key], baseline[key], key);
    }
  };
  for (const table of ['pier_movements', 'pier_reservations', 'pier_records']) {
    const predicate = table === 'pier_records' ? "WHEN NEW.kind IN ('invoices','invoiceCredits','invoicePayments','bookJobs','orders','shipments','correspondence')" : '';
    for (const op of ['INSERT', 'UPDATE', 'DELETE'])
      await h.db.prepare(`CREATE TRIGGER guard_history_${table}_${op} BEFORE ${op} ON ${table} ${op === 'DELETE' ? predicate.replace('NEW.', 'OLD.') : predicate} BEGIN SELECT RAISE(ABORT,'unexpected operational write from history'); END`).run();
  }
  const posted = await h.command('import.commit', { batchId: frozen.id, version: frozen.version });
  assert.equal(posted.postedRows.length, 9);
  assert.equal(posted.approval.version, frozen.version);
  assert.equal(posted.postedRows.find(r => r.key === 'C1').history.saleId, posted.postedRows.find(r => r.key === 'S1').id);
  assert.deepEqual(await syncAttempts(), []);
  await h.command('import.review', { batchId: stagedAgain.id, version: stagedAgain.version, stage: 'mapped', reason: 'Stale duplicate review' }, { error: 'STALE_IMPORT' });

  const east = await forecastAt(caps, 'East'), west = await forecastAt(caps, 'West'), eastOil = await forecastAt(oil, 'East');
  // Independent arithmetic from the source quantities and opening stock in these fixtures.
  const expectedNet = 24 + 4.5 - 6 - 1.5;
  assert.equal(Number(east.observedSold), expectedNet);
  assert.equal(Number(east.soldPerDay), expectedNet / 30);
  assert.equal(Number(east.daysOfCover), 10.5 * 30 / expectedNet);
  assert.equal(east.projectedStockoutDate, '2026-11-01');
  assert.equal(Number(east.windows.find(w => w.days === 90).sold), expectedNet + 20);
  assert.equal(Number(eastOil.observedSold), 4.2 - 1.2);
  assert.equal(Number(west.observedSold), 15);
  assert.deepEqual(east.windows[0].importedHistoryIds.sort(), posted.postedRows.filter(r => ['S1','S2','C1','C2'].includes(r.key)).map(r => r.id).sort());
  assert.equal(east.windows[0].nativeShippedQuantity, '0');
  const stateVersion = (await h.state()).version;
  const reviewPolicy = { version: 0, itemId: caps.id, warehouse: 'East', supplierId: supplier.id, method: 'fixed', safetyStock: '2', leadDays: 10, applyLearned: true };
  await h.command('replenishment.save', { ...reviewPolicy, stateVersion: stateVersion - 1 }, { error: 'STALE' });
  const policy = await h.command('replenishment.save', { ...reviewPolicy, stateVersion });
  assert.equal(Number(policy.reorderPoint), Math.ceil(expectedNet * 10 / 30) + 2);
  assert.deepEqual(policy.learnedApplication.importedHistoryIds.sort(), east.windows[0].importedHistoryIds);
  assert.deepEqual((await syncAttempts()).map(r => r.source).sort(), ['book', 'channel']);
  await h.db.prepare('DELETE FROM history_sync_attempts').run();
  const replay = await approve(await stage());
  assert.deepEqual(replay.postedRows, []);
  assert.equal((await forecastAt(caps, 'East')).observedSold, east.observedSold);
  await noOperationalWrites();
  await h.restart();
  assert.equal((await forecastAt(caps, 'East')).observedSold, east.observedSold);

  const changed = await stage({ ...history, files: [{ ...sales, csv: sales.csv.replace(',24,ea,', ',25,ea,') }] });
  assert.ok(changed.errors.some(e => e.code === 'HISTORY_CONFLICT'));
  const otherCompany = await stage({ ...history, namespace: 'other-company' });
  assert.equal(otherCompany.reconciliation.salesHistory.every(r => r.status === 'retained'), true);
  const creditOnly = await stage({ ...history, namespace: 'other-company', files: [credits] });
  assert.ok(creditOnly.reconciliation.salesHistory.every(r => r.status === 'retained' && /source company/.test(r.reason)));
  assert.deepEqual((await approve(creditOnly)).postedRows, []);
  const deltaCSV = credits.csv.split('\n')[0] + '\nC-delta,S1,CR-20,2026-10-10,2\nC-excess,S1,CR-21,2026-10-11,100\n';
  const delta = await stage({ ...history, files: [{ ...credits, csv: deltaCSV }] });
  assert.match(delta.reconciliation.salesHistory.find(r => r.sourceId === 'C-excess').reason, /exceed/);
  const appliedDelta = await approve(delta);
  assert.equal(appliedDelta.postedRows.length, 1);
  assert.equal(Number((await forecastAt(caps, 'East')).observedSold), expectedNet - 2);
  await h.command('import.undo', { batchId: posted.id, version: posted.version, reason: 'Later credit still links to this shipment' }, { error: 'IMPORT_DEPENDENCY' });
  await h.command('import.undo', { batchId: opening.id, version: opening.version, reason: 'Sales history still relies on its item/bin/customer mappings' }, { error: 'IMPORT_DEPENDENCY' });
  await h.command('import.undo', { batchId: appliedDelta.id, version: appliedDelta.version, reason: 'Withdraw delta in reverse dependency order' });
  await h.command('import.undo', { batchId: posted.id, version: posted.version, reason: 'Withdraw only approved history' });
  assert.equal((await forecastAt(caps, 'East')).observedSold, '0');
  const original = await h.request(`/api/pier/imports/${posted.id}/originals/${posted.source.artifacts.find(a => a.name === sales.name).sha256}`);
  assert.equal(await original.text(), sales.csv);
  await noOperationalWrites();
  assert.deepEqual(await syncAttempts(), []);
  await checkHistorySourceCalendar(h, source, caps);
});

async function checkHistorySourceCalendar(h, openingInput, caps) {
  const now = '2026-10-17T15:00:00Z'; // October 18 in the source company.
  const history = await h.command('import.stage', {
    ...openingInput, exportedAt: now, cutoffTimezone: 'Pacific/Auckland',
    files: [{
      name: 'shipments.csv', kind: 'shippedSales', blankBin: 'A1',
      columns: { key: 'Line', orderKey: 'Order', customerKey: 'Buyer', warehouse: 'Warehouse', itemKey: 'Product', date: 'Ship day', quantity: 'Amount', unit: 'UOM' },
      archivedColumns: { 'Source memo': 'Retained for source reconciliation.', InventoryStatus: 'Reviewed shipments are fulfilled.' },
      csv: 'Line,Order,Buyer,Warehouse,Product,Ship day,Amount,UOM,InventoryStatus,Source memo\r\n'
        + 's-old,SO-01,Cedar Workshop,East,CAP-B,2026-09-18,50,ea,Fulfilled,"Outside the\r\n30-day window"\r\n\r\n'
        + 's-new,SO-02,Cedar Workshop,East,CAP-B,2026-10-18,12,ea,Fulfilled,Kept with original\r\n',
    }, {
      name: 'credits.csv', kind: 'salesCredits',
      columns: { key: 'Credit ID', saleKey: 'Line', date: 'Credit day', quantity: 'Amount', unit: 'UOM' },
      csv: 'Credit ID,Line,Credit day,Amount,UOM\nc-new,s-new,2026-10-18,2,ea\nc-wrong,s-new,2026-10-18,1,case\n',
    }],
  });
  assert.deepEqual(history.moveIn.historyPeriod, { from: '2024-10-18', through: '2026-10-18' });
  assert.equal(history.moveIn.coverage.find(c => c.column === 'Source memo').disposition, 'retained only');
  assert.equal(history.moveIn.sourceRows.find(r => r.mapped.key === 's-new').original['Source memo'], 'Kept with original');
  assert.deepEqual(history.source.records.find(r => r.sourceId === 's-new').location, { artifact: 'shipments.csv', row: 5 });
  assert.equal(history.source.records.find(r => r.sourceId === 'c-new').payload.unit, 'ea');
  assert.match(history.reconciliation.salesHistory.find(r => r.sourceId === 'c-wrong').reason, /base unit/);
  const frozen = await freeze(h, history);
  await h.command('import.commit', { batchId: frozen.id, version: frozen.version });
  const response = await h.request('/api/pier/replenishment');
  assert.equal(response.status, 200);
  const east = (await response.json()).find(f => f.itemId === caps.id && f.warehouse === 'East');
  assert.equal(Number(east.observedSold), 12 - 2);
  assert.equal(Number(east.windows.find(w => w.days === 90).sold), 50 + 12 - 2);
}
