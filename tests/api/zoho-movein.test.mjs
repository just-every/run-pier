import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { installation } from './harness.mjs';

const provider = 'zoho-inventory';
const name = 'Items.csv';
const namespace = 'zoho-inventory:boréal-supply';

async function exportInput() {
  const csv = await readFile(new URL('../fixtures/movein/zoho-inventory/Items.csv', import.meta.url), 'utf8');
  const { outputFiles: [bundle] } = await build({
    stdin: {
      contents: "export { recognise, applyPreset } from './import-presets'; export { parseCSV } from './import-csv';",
      resolveDir: 'src/pier',
    },
    bundle: true, write: false, format: 'esm',
  });
  const { recognise, applyPreset, parseCSV } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
  const rows = parseCSV(csv);
  const preset = recognise(provider, name, rows);
  assert.equal(preset?.id, 'items');
  const { preset: _, ...file } = applyPreset({ name, csv, kind: '' }, preset, rows, 'Zoho Inventory');
  return {
    provider, namespace, currency: 'USD', sourceVersion: 'Zoho Inventory Items export',
    mappingRevision: '1', exportedAt: '2026-11-30T16:00:00Z', cutoffTimezone: 'America/Toronto',
    filters: 'All items, catalogue only', files: [file],
  };
}

async function commit(h, input) {
  let batch = await h.command('import.stage', input);
  assert.deepEqual(batch.errors, []);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
    batch = await h.command('import.review', { batchId: batch.id, version: batch.version, stage, reason: 'Reviewed source items and retained rows.' });
  }
  return h.command('import.commit', { batchId: batch.id, version: batch.version });
}

test('Zoho Items move-in maps a catalogue, retains source exceptions and replays within its installation', async t => {
  const input = await exportInput();
  const h = await installation();
  t.after(() => h.close());
  const other = await installation();
  t.after(() => other.close());

  const refused = await h.command('import.stage', input);
  for (const [code, row, message] of [
    ['INPUT', 12, /SKU/],
    ['ZOHO_ITEM_TYPE', 13, /type Inventory/],
    ['ZOHO_ITEM_STATUS', 14, /active Zoho/],
    ['DUPLICATE', 15, /781230000000000002/],
  ]) {
    assert.match(refused.errors.find(error => error.code === code && error.location?.artifact === name && error.location?.row === row)?.message ?? '', message);
  }
  await h.command('import.review', { batchId: refused.id, version: refused.version, stage: 'mapped', reason: 'Unresolved source rows.' }, { error: 'IMPORT_ERRORS' });
  await h.command('import.stage', { ...input, files: [...input.files, { ...input.files[0], kind: 'positions' }] }, { error: 'CSV_KIND' });
  assert.deepEqual((await h.state()).items, []);

  const file = input.files[0];
  const remapped = await h.command('import.stage', {
    ...input,
    files: [{ ...file, columns: { ...file.columns, key: 'SKU', openingCost: 'Purchase Price' } }],
  });
  assert.ok(remapped.errors.some(error => error.code === 'ZOHO_ITEM_MAPPING' && error.location?.row === 1));
  assert.ok(remapped.errors.some(error => error.code === 'MAPPING_FIELD' && error.field === 'openingCost'));
  await h.command('import.review', { batchId: remapped.id, version: remapped.version, stage: 'mapped', reason: 'Changed source key and cost mapping.' }, { error: 'IMPORT_ERRORS' });

  input.files[0].excludedRows = {
    12: 'Missing SKU, assign in Zoho before moving this item.',
    13: 'Service, no physical inventory.',
    14: 'Discontinued before cutover.',
    15: 'Duplicate of source row 3.',
  };
  const posted = await commit(h, input);
  assert.equal(posted.reconciliation.distinctSkus, 10);
  assert.deepEqual(posted.moveIn.controls, []);
  assert.deepEqual(posted.moveIn.excluded.map(entry => entry.location.row), [12, 13, 14, 15]);
  assert.equal(Buffer.from(posted.source.artifacts[0].original.base64, 'base64').toString('utf8'), input.files[0].csv);
  const first = posted.source.records[0];
  assert.equal(first.sourceId, '781230000000000001');
  assert.equal(first.location.row, 2);
  assert.equal(posted.moveIn.sourceRows[0].original['Created Time'], '2025-03-17');
  assert.equal(posted.moveIn.sourceRows[0].original['Sales Description'], 'Clear glass, "Boreal" series');
  assert.equal(posted.moveIn.sourceRows[0].original.Currency, 'EUR');
  assert.equal(posted.moveIn.sourceRows[0].original['Purchase Price'], '1.25');
  for (const column of ['Currency', 'Purchase Price']) {
    const coverage = posted.moveIn.coverage.find(entry => entry.column === column);
    assert.equal(coverage?.disposition, 'retained only');
    assert.match(coverage.reason, /retained original/);
  }
  assert.deepEqual(posted.reconciliation.costEvidence, []);

  const { items, movements, positions, orders } = await h.invariant();
  assert.equal(items.length, 10);
  const { name: itemName, unit, barcode, packSize } = items.find(item => item.sku === 'JAR-250');
  assert.deepEqual({ itemName, unit, barcode, packSize }, { itemName: 'Bocal « Boréal », 250 mL', unit: 'pcs', barcode: '000123450001', packSize: '1' });
  assert.equal(items.find(item => item.sku === 'CAP-63').name, 'Couvercle de rechange "Twist"');
  assert.equal(items.find(item => item.sku === 'WAX-RFL').unit, 'kg');
  for (const collection of [movements, positions, orders]) assert.deepEqual(collection, []);

  const replay = await commit(h, input);
  assert.equal(replay.reconciliation.unchangedRows, 10);
  assert.deepEqual((await h.state()).items, items);

  const conflict = await h.command('import.stage', { ...input, namespace: `${namespace}:other` });
  assert.ok(conflict.errors.some(error => error.code === 'DUPLICATE' && error.location?.artifact === name && error.location?.row === 2));

  await other.command('import.commit', { batchId: posted.id, version: posted.version }, { error: 'NOT_FOUND' });
  const originalPath = `/api/pier/imports/${posted.id}/originals/${posted.source.artifacts[0].sha256}`;
  const foreignOriginal = await other.request(originalPath);
  assert.equal(foreignOriginal.ok, false);
  assert.equal((await foreignOriginal.json()).error.code, 'NOT_FOUND');
  const otherState = await other.state();
  assert.deepEqual(otherState.imports, []);
  assert.deepEqual(otherState.items, []);
  await commit(other, input); // The same source identity is local to each company's database.
  const otherItems = (await other.state()).items;
  assert.equal(otherItems.length, items.length);
  assert.ok(otherItems.every(item => items.every(original => original.id !== item.id)));
});
