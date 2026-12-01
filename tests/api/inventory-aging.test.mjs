import assert from 'node:assert/strict';
import test from 'node:test';
import { basics, installation, parse } from './harness.mjs';

const cents = value => {
  assert.match(value, /^\d+\.\d{2}0{10}$/);
  return BigInt(value.replace('.', '').slice(0, -10));
};
const sorted = entries => [...entries].sort(([a], [b]) => a.localeCompare(b));

function csvRecords(text) {
  const [header, ...rows] = text.split('\r\n').map(line =>
    [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replaceAll('""', '"')));
  return rows.map(row => {
    assert.equal(row.length, header.length);
    return Object.fromEntries(header.map((key, i) => [key, row[i]]));
  });
}

test('REPORT-002: dated FIFO layers, transferred stock and assembled kits reconcile to aging, valuation and saved CSV', async t => {
  const h = await installation();
  t.after(() => h.close());
  const { item, source, destination, transit, supplier, customer } = await basics(h);
  const kit = await h.command('item.save', { sku: 'BOLT-KIT', name: 'Bolt kit', unit: 'kit', packSize: '1' });
  const washer = await h.command('item.save', { sku: 'WASHER', name: 'Washer', unit: 'each', packSize: '1' });
  const today = new Date().toISOString().slice(0, 10);
  const dated = age => new Date(Date.parse(today) - (age + 1) * 86400000 + 18 * 3600000).toISOString();
  const at = age => ({ headers: { 'x-pier-test-now': dated(age) } });
  const cutoff = dated(0).slice(0, 10);

  async function receive(age, sku, bin, quantity, price) {
    const clock = at(age);
    let po = await h.command('po.draft', {
      supplierId: supplier.id, destinationWarehouse: bin.warehouse, promiseDate: cutoff, reason: 'Aging receipt fixture',
      lines: [{ itemId: sku.id, quantity, price }],
    }, clock);
    await h.command('po.approve', { poId: po.id, version: po.version }, clock);
    po = await h.command('po.commit', { poId: po.id, version: po.version }, clock);
    await h.command('receipt.create', {
      poId: po.id, supplierReference: `Aging fixture ${age} ${sku.sku}`,
      lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity, cost: price }],
    }, clock);
  }

  await receive(380, item, source, '8.5', '2');
  await receive(200, item, source, '5', '4');
  await receive(100, item, source, '7', '3');
  await receive(45, item, source, '8', '1');
  await receive(30, item, source, '4', '5');
  await h.command('kit.define', {
    itemId: kit.id, components: [{ itemId: item.id, quantity: '2', unit: 'each' }],
    shortagePolicy: 'backorder', reason: 'Two bolts per kit',
  }, at(20));
  const task = await h.command('kitting.plan', {
    itemId: kit.id, locationId: source.id, bins: { [item.id]: source.id },
    quantity: '1', direction: 'assemble', reason: 'Prepare one bolt kit',
  }, at(20));
  await h.command('kitting.approve', { taskId: task.id, version: task.version }, at(20));
  await h.command('kitting.post', { taskId: task.id, version: task.version }, at(20));
  await receive(10, item, source, '6', '6');
  const transfer = await h.command('transfer.send', {
    itemId: item.id, fromLocationId: source.id, toLocationId: destination.id, transitLocationId: transit.id,
    quantity: '2.5', reason: 'Move the oldest bolts to South',
  }, at(5));
  await h.command('transfer.receive', { transferId: transfer.id }, at(4));
  const kitOrder = await h.command('order.create', {
    customerId: customer.id, warehouse: source.warehouse, lines: [{ itemId: kit.id, quantity: '1', price: '8' }],
  }, at(3));
  const kitShipment = await h.command('dispatch.create', {
    orderId: kitOrder.id, shipmentReference: 'Aging kit shipment',
    lines: [{ orderLineId: kitOrder.lines[0].id, quantity: '1' }],
  }, at(3));
  const returnedKit = await h.command('return.create', {
    shipmentId: kitShipment.id, shipmentLineId: kitShipment.lines[0].id, locationId: source.id,
    quantity: '1', reason: 'Customer returned the assembled kit',
    inspection: [{ itemId: item.id, condition: 'sellable', reason: 'Intact' }],
  }, at(2));
  await h.command('return.approve', { returnId: returnedKit.id, version: returnedKit.version }, at(1));
  await h.command('return.restock', { returnId: returnedKit.id, version: returnedKit.version }, at(1));
  await receive(0, washer, destination, '1', '7');
  await receive(-1, item, source, '2', '100');

  const response = await h.request('/api/pier/export');
  assert.equal(response.status, 200);
  const { movements } = await response.json();
  const locations = new Map([source, destination, transit].map(bin => [bin.id, bin.warehouse]));
  // Independent FIFO control: the kit took 2 x $2 and the transfer took a
  // further 2.5 x $2 out of the first 8.5 units. Later layers stayed intact.
  const remaining = [
    [item.id, source.id, 380, '4', 800n],
    [item.id, destination.id, 380, '2.5', 500n],
    [item.id, source.id, 200, '5', 2000n],
    [item.id, source.id, 100, '7', 2100n],
    [item.id, source.id, 45, '8', 800n],
    [item.id, source.id, 30, '4', 2000n],
    [item.id, source.id, 10, '6', 3600n],
    [kit.id, source.id, 20, '1', 400n],
    [washer.id, destination.id, 0, '1', 700n],
  ];
  const report = async filters => {
    const result = await h.request('/api/pier/reports?' + new URLSearchParams({ asOf: cutoff, ...filters }));
    assert.equal(result.status, 200, await result.clone().text());
    return result.json();
  };
  const bucketTotals = rows => sorted(rows.map(row =>
    [`${row.itemId}:${row.minDays}`, [parse(row.quantity), cents(row.value)]]));
  const quantities = (rows, quantityOf) => {
    const result = new Map();
    for (const row of rows) result.set(row.itemId, (result.get(row.itemId) ?? 0n) + quantityOf(row));
    return sorted([...result].filter(([, quantity]) => quantity !== 0n));
  };

  for (const [cutoffs, filters] of [
    [[30, 60, 90, 180], {}],
    [[30, 90, 360], { agingCutoffs: '30, 90, 360' }],
    [[30, 90, 360], { agingCutoffs: '30,90,360', warehouse: 'South', itemId: item.id }],
  ]) {
    const current = await report(filters);
    const aging = current.inventoryAging;
    assert.deepEqual(aging.cutoffs, cutoffs);
    const inScope = (itemId, locationId) =>
      (!filters.itemId || itemId === filters.itemId) && (!filters.warehouse || locations.get(locationId) === filters.warehouse);
    const expected = new Map();
    for (const [itemId, locationId, age, quantity, value] of remaining) {
      if (!inScope(itemId, locationId)) continue;
      const min = (cutoffs.filter(bound => age > bound).at(-1) ?? -1) + 1;
      const key = `${itemId}:${min}`;
      const [priorQuantity, priorValue] = expected.get(key) ?? [0n, 0n];
      expected.set(key, [priorQuantity + parse(quantity), priorValue + value]);
    }
    assert.deepEqual(bucketTotals(aging.rows), sorted(expected));
    assert.equal(aging.rows.reduce((sum, row) => sum + cents(row.value), 0n), cents(current.valuation.total));
    assert.deepEqual(quantities(aging.rows, row => parse(row.quantity)), quantities(current.valuation.rows, row => parse(row.quantity)));
    assert.deepEqual(quantities(aging.rows, row => parse(row.quantity)), quantities(
      movements.filter(row => row.createdAt.slice(0, 10) <= cutoff && inScope(row.itemId, row.locationId)),
      row => BigInt(row.quantity),
    ));

    const saved = await h.command('report.save', { name: 'Dated aging', parameters: { asOf: cutoff, ...filters } });
    assert.equal(saved.parameters.agingCutoffs, cutoffs.join(','));
    const snapshot = await h.command('report.run', { reportId: saved.id, version: saved.version });
    assert.deepEqual(snapshot.result.inventoryAging, aging);
    const file = await h.request(`/api/pier/report-snapshots/${snapshot.id}.csv`);
    assert.equal(file.status, 200);
    const csv = csvRecords(await file.text()).filter(row => row.report === 'inventory-aging');
    assert.deepEqual(bucketTotals(csv), sorted(expected));
    assert.deepEqual(csv.map(row => [row.sku, row.bucket, row.maxDays, row.value]),
      aging.rows.map(row => [row.sku, row.bucket, String(row.maxDays ?? ''), row.value]));
    assert.ok(csv.every(row => row.asOf === cutoff && row.timezone === 'UTC' &&
      row.warehouse === (filters.warehouse ?? '') && row.filterSku === (filters.itemId ? item.sku : '') &&
      row.agingCutoffs === cutoffs.join(',') && row.agingBasis === aging.basis));
  }
  const inTransit = await report({ asOf: dated(5).slice(0, 10), warehouse: transit.warehouse, itemId: item.id });
  assert.deepEqual(inTransit.inventoryAging.rows.map(row => [row.bucket, row.quantity, cents(row.value)]), [['Over 180', '2.5', 500n]]);
  const kitFilters = { itemId: kit.id, agingCutoffs: '10,30,360' };
  assert.deepEqual((await report({ ...kitFilters, asOf: dated(3).slice(0, 10) })).inventoryAging.rows, []);
  for (const age of [2, 1, 0]) {
    const kitAging = await report({ ...kitFilters, asOf: dated(age).slice(0, 10) });
    assert.deepEqual(kitAging.inventoryAging.rows.map(row => [row.bucket, row.quantity, cents(row.value)]), [['11–30', '1', 400n]]);
  }
  assert.deepEqual((await report({ warehouse: 'South', itemId: kit.id })).inventoryAging.rows, []);
  for (const input of ['30,30', '90,30', '0,30', '30,', '1.5,30']) {
    const invalid = await h.request('/api/pier/reports?' + new URLSearchParams({ agingCutoffs: input }));
    assert.equal((await invalid.json()).error.code, 'REPORT_AGING_CUTOFFS');
  }
  await h.command('report.save', { name: 'Invalid aging', parameters: { agingCutoffs: '90,30' } }, { error: 'REPORT_AGING_CUTOFFS' });
  assert.equal((await h.request('/api/pier/reports?agingCutoffs=30,90,360', { as: '' })).status, 401);
});
