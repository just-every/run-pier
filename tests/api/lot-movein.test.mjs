import test from 'node:test';
import assert from 'node:assert/strict';
import { installation } from './harness.mjs';

const products = 'ProductName,SKU,Uom,Cost,TrackLots,TrackExpiry,UnitPrice\nSencha,SEN,ea,2.35,TRUE,TRUE,4.1\nRooibos,ROO,ea,1.1,TRUE,TRUE,2\nTin,TIN,ea,0.5,FALSE,FALSE,\n';
const stock = 'ProductName,Location,Sublocation,LotNumber,ExpiryDate,Quantity\nSencha,Main,A1,S-1,6/30/2027,10\nSencha,Main,A1,S-2,3/31/2027,5\nSencha,Shop,F1,S-1,6/30/2027,4\nTin,Main,A1,,,7\n';
const controls = 'Warehouse,Bin,Unit,Quantity,Value\nMain,A1,ea,22,38.75\nShop,F1,ea,4,9.4\n';
const input = (changes = {}) => ({
  provider: 'inflow', namespace: 'inflow:synthetic-tea', sourceVersion: 'lot export', mappingRevision: '1', exportedAt: '2026-12-23T00:00:00Z', cutoffTimezone: 'America/Los_Angeles', currency: 'USD',
  files: [
    { name: 'products.csv', kind: 'items', csv: products, columns: { key: 'ProductName', sku: 'SKU', name: 'ProductName', unit: 'Uom', openingCost: 'Cost', lotTracking: 'TrackLots', salesPrice: 'UnitPrice' }, constants: { packSize: '1' }, archivedColumns: { TrackExpiry: 'Expiry dates move with each lot.' } },
    { name: 'stock.csv', kind: 'positions', csv: stock, columns: { itemKey: 'ProductName', warehouse: 'Location', bin: 'Sublocation', quantity: 'Quantity', lot: 'LotNumber', expiry: 'ExpiryDate' }, constants: { status: 'sellable' }, dateFormat: 'M/D/YYYY', ...changes.stock },
    { name: 'check.csv', kind: 'controls', csv: controls, columns: { warehouse: 'Warehouse', bin: 'Bin', unit: 'Unit', quantity: 'Quantity', value: 'Value' } },
    { name: 'customers.csv', kind: 'customers', csv: 'Name\nMaple Pantry\n', columns: { key: 'Name', name: 'Name' } },
    { name: 'orders.csv', kind: 'orders', csv: 'Order,Customer,Product,Open,Ship\nSO-1,Maple Pantry,Sencha,8,1/4/2027\n', columns: { orderKey: 'Order', customerKey: 'Customer', itemKey: 'Product', quantity: 'Open', promiseDate: 'Ship' }, lineIdentity: 'document-ordinal', quantityMeaning: 'remaining', dateFormat: 'M/D/YYYY' },
  ],
});
const approve = async (h, batch) => {
  assert.deepEqual(batch.errors, []);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) batch = await h.command('import.review', { batchId: batch.id, version: batch.version, stage, reason: 'Compared lots with the shelf' });
  return h.command('import.commit', { batchId: batch.id, version: batch.version });
};
const lots = (state, itemId) => state.tracePositions.filter(p => p.itemId === itemId && p.quantity !== '0').map(p => [p.lot, p.expiry, state.locations.find(l => l.id === p.locationId).name, p.quantity]).sort();

test('MIGRATE-001: stock kept in lots opens with each lot, expiry date and cost, ships earliest expiry first and undoes completely', async t => {
  const h = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => h.close());
  const stage = changes => h.command('import.stage', input(changes));
  const refused = async (csv, code, pattern, row, extra = {}) => {
    const batch = await stage({ stock: { csv, ...extra } });
    assert.ok(batch.errors.some(e => e.code === code && pattern.test(e.message) && e.location?.row === row), JSON.stringify(batch.errors));
  };
  await refused(stock.replace('S-2,', ','), 'TRACE_LOT', /lot/, 3);
  await refused(stock.replace('S-2,3/31/2027', 'S-1,6/30/2027'), 'DUPLICATE', /lot/, 3);
  await refused(stock.replace('3/31/2027', '31/3/2027'), 'DATE', /expiry date/, 3);
  await refused(stock.replace('Tin,Main,A1,,,', 'Tin,Main,A1,,1/1/2028,'), 'TRACE_LOT', /expiry/, 5);
  await refused(stock.replace('Shop,F1,S-1,6/30/2027', 'Shop,F1,S-1,7/1/2027'), 'TRACE_IDENTITY', /expiry/, 4);
  const unmapped = input().files[1].columns; delete unmapped.lot; delete unmapped.expiry;
  await refused(stock, 'UNSUPPORTED_TRACKING', /LotNumber/, 2, { columns: unmapped, archivedColumns: { LotNumber: 'Not needed', ExpiryDate: 'Not needed' } });
  assert.deepEqual((await h.state()).positions, []);

  const posted = await approve(h, await stage());
  let state = await h.invariant();
  const item = name => state.items.find(i => i.name === name);
  const sencha = item('Sencha');
  assert.deepEqual([sencha, item('Rooibos'), item('Tin')].map(i => i.tracePolicy && [i.tracePolicy.mode, i.tracePolicy.allocation]), [['lot', 'fefo'], ['lot', 'fefo'], undefined]);
  assert.deepEqual(lots(state, sencha.id), [['S-1', '2027-06-30', 'A1', '10'], ['S-1', '2027-06-30', 'F1', '4'], ['S-2', '2027-03-31', 'A1', '5']]);
  const report = await (await h.request('/api/pier/reports')).json();
  assert.equal(report.valuation.total, '48.150000000000');

  const [order] = state.orders;
  await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'First', lines: [{ orderLineId: order.lines[0].id, quantity: '8' }] });
  state = await h.invariant();
  assert.deepEqual(lots(state, sencha.id), [['S-1', '2027-06-30', 'A1', '7'], ['S-1', '2027-06-30', 'F1', '4']]);
  await h.command('import.undo', { batchId: posted.id, version: posted.version, reason: 'Already shipped from it' }, { error: 'IMPORT_DEPENDENCY' });

  // The way out carries each lot too, with a recalled lot still held.
  await h.command('trace.quarantine', { identityId: state.traceIdentities.find(i => i.lot === 'S-1').id, reason: 'Supplier recall' });
  const snapshot = await (await h.request('/api/pier/native-export')).json();
  const list = async (source, name) => (await (await source.request(`/api/pier/lists/${name}.csv`)).text()).trim().split('\r\n').slice(1).sort();
  assert.deepEqual(await list(h, 'stock'), ['"SEN","Sencha","Main","A1","quarantine","S-1","","2027-06-30","yes","7","ea","16.45","0"', '"SEN","Sencha","Shop","F1","quarantine","S-1","","2027-06-30","yes","4","ea","9.40","0"', '"TIN","Tin","Main","A1","sellable","","","","","7","ea","3.50","0"']);
  assert.deepEqual((await list(h, 'lots-shipped')).map(row => row.replace(/^("Maple Pantry",)"[\d-]+"/, '$1')), ['S-1', 'S-2'].map((lot, index) => `"Maple Pantry",,"First","${order.reference}","SEN","Sencha","${lot}","","${index ? '2027-03-31' : '2027-06-30'}","${index ? 5 : 3}","0","ea"`));
  const elsewhere = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => elsewhere.close());
  await approve(elsewhere, await elsewhere.command('import.stage', snapshot));
  const moved = await elsewhere.invariant(), placed = s => s.tracePositions.filter(p => p.quantity !== '0').map(p => [p.lot, p.expiry, p.status, p.quantity]).sort();
  assert.deepEqual(placed(moved), [['S-1', '2027-06-30', 'quarantine', '4'], ['S-1', '2027-06-30', 'quarantine', '7']]);
  assert.deepEqual(placed(moved), placed(await h.state()));

  // A tea without a cost in the source still opens; its value is unknown, not zero.
  const unpriced = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => unpriced.close());
  const blank = input();
  blank.files[0].csv = products.replace('TIN,ea,0.5', 'TIN,ea,');
  blank.files[2].csv = controls.replace('38.75', '35.25');
  const opened = await approve(unpriced, await unpriced.command('import.stage', blank));
  assert.deepEqual(opened.moveIn.controls.map(c => [c.matched, c.unvaluedQuantity]), [[true, '7'], [true, undefined]]);
  const valuation = (await (await unpriced.request('/api/pier/reports')).json()).valuation;
  assert.deepEqual([valuation.total, valuation.unvaluedQuantity], [null, '7']);
  assert.ok((await list(unpriced, 'stock')).some(row => row.endsWith('"7","ea","","7"')));
  const named = input(); named.files[0].csv = products.replace('TIN,ea,0.5', 'TIN,ea,free');
  assert.ok((await unpriced.command('import.stage', named)).errors.some(e => e.code === 'COST'));

  const second = await installation({ now: '2026-12-23T12:00:00.000Z' }); t.after(() => second.close());
  const again = await approve(second, await second.command('import.stage', input()));
  await second.command('import.undo', { batchId: again.id, version: again.version, reason: 'Withdraw an untouched move' });
  state = await second.invariant();
  for (const kind of ['items', 'locations', 'orders', 'positions', 'traceIdentities', 'traceEvents', 'traceReservations', 'priceLists']) assert.deepEqual(state[kind] ?? [], [], kind);
  await approve(second, await second.command('import.stage', input()));
});
