import assert from 'node:assert/strict';
import { basics, installation } from './harness.mjs';
import { pantryInstallation } from './pantry-installation.mjs';

/** A company without books learns the true cost when customs bills late; books connected afterwards agree to the cent. */
export async function lateCostBeforeBooks() {
  const pantry = await pantryInstallation();
  let pier;
  try {
    await pantry.command('chart.start', {});
    const account = (code, name, type) => pantry.command('account.save', { code, name, type, subtype: 'other' });
    const inventory = await account('1300', 'Inventory Asset', 'asset'), cogs = await account('5000', 'Cost of Goods Sold', 'expense'), freight = await account('5200', 'Freight and duty in', 'expense'), damage = await account('5300', 'Damaged stock', 'expense');
    const revenue = (await pantry.view('state')).accounts.find(a => a.code === '4000');
    pier = await installation({ async outboundService(request) {
      const body = request.method === 'GET' ? undefined : await request.arrayBuffer();
      return fetch(request.url, { method: request.method, headers: Object.fromEntries([...request.headers].filter(([key]) => !['transfer-encoding', 'content-length', 'host', 'connection'].includes(key))), redirect: 'manual', ...(body ? { body } : {}) });
    } });
    const b = await basics(pier), report = async () => (await pier.request('/api/pier/reports')).json();
    const broker = await pier.command('party.save', { name: 'Customs broker', kind: 'supplier' });
    const po = await pier.command('po.draft', { supplierId: b.supplier.id, promiseDate: '2026-11-01', reason: 'Container', lines: [{ itemId: b.item.id, quantity: '10', price: '2' }] });
    await pier.command('po.approve', { poId: po.id, version: po.version });
    await pier.command('po.commit', { poId: po.id, version: po.version });
    const receipt = await pier.command('receipt.create', { poId: po.id, supplierReference: 'CONTAINER-1', lines: [{ poLineId: po.lines[0].id, locationId: b.source.id, quantity: '10', cost: '2' }] });
    const order = await pier.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '4', price: '10' }] });
    const sent = await pier.command('dispatch.create', { orderId: order.id, shipmentReference: 'OUT-1', lines: [{ orderLineId: order.lines[0].id, quantity: '4' }] });
    // One comes back broken and the owner writes it off, still without books.
    await pier.command('return.scan', { code: order.reference, shipmentId: sent.id, shipmentLineId: sent.lines[0].id, quantity: '1', locationId: b.source.id, reason: 'Arrived broken', condition: 'damaged', disposition: 'writeoff', approveWriteOff: true });
    const late = { receiptId: receipt.id, version: receipt.version, supplierId: broker.id, reference: 'DUTY-1', reason: 'Customs bill came three days later', landedCost: { duty: '5', allocation: 'value' } };
    // Older stock nobody has a cost for sits on another shelf; it does not hold up this bill.
    let old = await pier.command('import.stage', { namespace: 'old-stock', sourceVersion: '1', exportedAt: new Date().toISOString(), filters: 'all', cutoffTimezone: 'UTC', mappingRevision: '1', files: [
      { name: 'items.csv', kind: 'items', csv: 'key,sku,name,barcode,unit,packSize\nold,OLD-LAMP,Old lamp,,each,1\n' },
      { name: 'locations.csv', kind: 'locations', csv: 'key,name,warehouse,kind\nshelf,Attic,North,bin\n' },
      { name: 'positions.csv', kind: 'positions', csv: 'key,itemKey,locationKey,status,quantity,unit,cost\np,old,shelf,sellable,5,each,\n' },
    ] });
    for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) old = await pier.command('import.review', { batchId: old.id, version: old.version, stage, reason: 'Counted, cost unknown' });
    old = await pier.command('import.commit', { batchId: old.id, version: old.version });
    const bill = await pier.command('receipt.landed', late);
    await pier.command('import.undo', { batchId: old.id, version: old.version, reason: 'Old stock belongs to another company' });
    assert.deepEqual(bill.impacts, { inventory: '3.000000000000', cogs: '1.500000000000', expense: '0.500000000000' });
    await pier.command('receipt.landed', { ...late, version: receipt.version + 1 }, { error: 'DUPLICATE' });
    let costs = await report();
    assert.equal(costs.valuation.total, '15.000000000000');
    assert.equal(costs.margin.cost, '10.000000000000');
    assert.equal(costs.valuation.reconciliation.difference, '0.000000000000');
    assert.equal((await pier.state()).bookJobs.length, 0);

    const goods = await pier.command('supplierBill.save', { poId: po.id, reference: 'GOODS-1', date: new Date().toISOString().slice(0, 10), quantityTolerancePercent: '0', priceTolerancePercent: '0', lines: [{ poLineId: po.lines[0].id, quantity: '10', unitPrice: '2' }] });
    await pier.command('supplierBill.approve', { id: goods.id, version: goods.version, receiptEvidence: goods.match.receiptEvidence });
    const credential = await pantry.command('integration.create', { name: 'Pier', scopes: ['contacts:write', 'invoices:write', 'bills:write', 'journals:write', 'documents:write', 'payments:read', 'payments:write', 'reports:read', 'post'] });
    await pier.command('book.connect', { baseUrl: pantry.origin, integrationToken: credential.token, inventoryAccountId: inventory.id, cogsAccountId: cogs.id, revenueAccountId: revenue.id, landedCostAccountId: freight.id, writeOffAccountId: damage.id, taxCode: 'exempt' });
    await pier.command('book.sync', {});
    const net = Object.fromEntries((await pantry.view('./reports/trial-balance')).rows.map(row => [row.id, row.net]));
    costs = await report();
    assert.equal(costs.valuation.total, '15.000000000000');
    assert.deepEqual([net[inventory.id], net[cogs.id], net[damage.id], net[freight.id] ?? 0], [1500, 750, 250, 0], 'the late duty reaches inventory, cost of goods and the earlier write-off once');

    // Goods of unknown cost were sold: that sale waits for its cost, and a duty bill for other goods still goes through.
    old = await pier.command('import.stage', { namespace: 'old-stock-2', sourceVersion: '1', exportedAt: new Date().toISOString(), filters: 'all', cutoffTimezone: 'UTC', mappingRevision: '1', files: [
      { name: 'items.csv', kind: 'items', csv: 'key,sku,name,barcode,unit,packSize\nold,OLD-VASE,Old vase,,each,1\n' },
      { name: 'locations.csv', kind: 'locations', csv: 'key,name,warehouse,kind\nshelf,Cellar,North,bin\n' },
      { name: 'positions.csv', kind: 'positions', csv: 'key,itemKey,locationKey,status,quantity,unit,cost\np,old,shelf,sellable,5,each,\n' },
    ] });
    for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) old = await pier.command('import.review', { batchId: old.id, version: old.version, stage, reason: 'Counted, cost unknown' });
    await pier.command('import.commit', { batchId: old.id, version: old.version });
    const vase = (await pier.state()).items.find(i => i.sku === 'OLD-VASE');
    const sold = await pier.command('order.create', { customerId: b.customer.id, lines: [{ itemId: vase.id, quantity: '1', price: '10' }] });
    const unknown = await pier.command('dispatch.create', { orderId: sold.id, shipmentReference: 'OUT-2', lines: [{ orderLineId: sold.lines[0].id, quantity: '1' }] });
    const further = await pier.command('receipt.landed', { ...late, version: (await pier.state()).receipts[0].version, reference: 'DUTY-3' });
    assert.deepEqual(further.impacts, bill.impacts);
    assert.deepEqual(further.expenseImpacts, [{ accountId: damage.id, amount: '0.500000000000' }]);
    const waiting = (await pier.state()).bookJobs.find(j => j.key === `cogs:${unknown.id}`);
    assert.deepEqual([waiting.status, waiting.document, waiting.costBasisPinned ?? false], ['review', null, false]);

    await pier.command('book.disconnect', {});
    await pier.command('receipt.landed', { ...late, version: (await pier.state()).receipts[0].version, reference: 'DUTY-2' }, { error: 'BOOK_CONNECTION' });
  } finally { await pier?.close(); await pantry.close(); }
}
