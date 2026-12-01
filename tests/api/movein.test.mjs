import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { installation } from './harness.mjs';
import { salesWorkbook } from './sales-workbook.mjs';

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
for (const provider of ['cin7-core', 'inflow', 'fishbowl']) test(`${provider} move-in: review source coverage, independent totals, atomic apply, replay and safe undo`, async t => {
  const h = await installation(); t.after(() => h.close());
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
});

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

test('Cin7 Core Product Availability workbook opens on-hand stock once in the signed-in company', async t => {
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
});

test('Cin7 Core Products Stock Level uses Quantity On Hand, unit cost and a reviewed bin', async t => {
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
});
