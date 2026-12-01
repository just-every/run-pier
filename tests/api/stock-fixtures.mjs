import { basics } from './harness.mjs';

export async function valuedStockJourney(h) {
  const item = await h.command('item.save', { sku: 'MUG-VALUED', name: 'Glazed mug', barcode: '10473', unit: 'each', packSize: '1' });
  const source = await h.command('location.save', { name: 'V1', warehouse: 'Harbor', kind: 'bin' });
  const destination = await h.command('location.save', { name: 'V2', warehouse: 'Riverside', kind: 'bin' });
  const transit = await h.command('location.save', { name: 'Valuation van', warehouse: 'Valuation transit', kind: 'transit' });
  const supplier = await h.command('party.save', { name: 'Pottery supplier', kind: 'supplier' });
  const customer = await h.command('party.save', { name: 'Cafe buyer', kind: 'customer' });
  const receive = async (location, quantity, cost, supplierReference) => {
    const po = await h.command('po.draft', { supplierId: supplier.id, destinationWarehouse: location.warehouse, promiseDate: '2026-12-07', reason: 'Stock card receipt', lines: [{ itemId: item.id, quantity, price: cost }] });
    await h.command('po.approve', { poId: po.id, version: po.version });
    await h.command('po.commit', { poId: po.id, version: po.version });
    return h.command('receipt.create', { poId: po.id, supplierReference, lines: [{ poLineId: po.lines[0].id, locationId: location.id, quantity, cost }] });
  };
  const receipt = await receive(source, '10', '4', 'Harbor delivery');
  const order = await h.command('order.create', { customerId: customer.id, warehouse: source.warehouse, lines: [{ itemId: item.id, quantity: '2', price: '7' }] });
  const shipment = await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'Harbor pickup', lines: [{ orderLineId: order.lines[0].id, quantity: '2' }] });
  const capture = await h.command('count.capture', { locationId: source.id });
  const recount = await h.command('count.recount', { countId: capture.id });
  const recorded = await h.command('count.record', { countId: recount.id, version: recount.version, lines: [{ itemId: item.id, status: 'sellable', quantity: '8' }], reason: 'Physical recount matched' });
  const count = await h.command('count.approve', { countId: recorded.id, version: recorded.version });
  // Use an unavailable loopback connection. The approved allocation is retained locally.
  await h.command('book.connect', { baseUrl: 'http://127.0.0.1:1', integrationToken: 'pantry_integration_' + crypto.randomUUID(), inventoryAccountId: 'inventory', cogsAccountId: 'cogs', revenueAccountId: 'revenue', landedCostAccountId: 'freight', taxCode: 'exempt' });
  // A $10 bill allocates $8 to remaining stock and $2 to the shipped units.
  const bill = await h.command('receipt.landed', { receiptId: receipt.id, version: receipt.version, reference: 'Harbor freight', reason: 'Approved carrier bill', landedCost: { freight: '10', allocation: 'quantity' } });
  await h.command('book.disconnect', {});
  const destinationReceipt = await receive(destination, '2', '7', 'Riverside delivery');
  return { item, source, destination, transit, receipt, shipment, count, bill, destinationReceipt };
}

export async function matchingStocktake(h, { item, source }) {
  let take = await h.command('stocktake.start', { warehouse: source.warehouse, quantityThreshold: '1', valueThreshold: '10', reason: 'Warehouse review' });
  take = await h.command('stocktake.zone', { stocktakeId: take.id, version: take.version, zone: 'Unzoned', uncounted: 'unchanged', assignedTo: take.zones[0].assignedTo });
  take = await h.command('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: source.id, binCode: source.name, lines: [{ itemCode: item.barcode, status: 'sellable', quantity: '8' }], reason: 'Measured eight units' });
  return h.command('stocktake.approve', { stocktakeId: take.id, version: take.version });
}

export async function stockJourney(h) {
  const b = await basics(h);
  const north2 = await h.command('location.save', { name: 'A2', warehouse: 'North', kind: 'bin' });
  const south2 = await h.command('location.save', { name: 'B2', warehouse: 'South', kind: 'bin' });
  await h.command('item.save', { sku: 'EMPTY', name: 'Unstocked steel washer', barcode: '10002', unit: 'each', packSize: '1' });
  const purchase = async (warehouse, quantity, received, location, item = b.item) => {
    let po = await h.command('po.draft', { supplierId: b.supplier.id, ...(warehouse ? { destinationWarehouse: warehouse } : {}), promiseDate: '2026-11-01', reason: 'Warehouse restock', lines: [{ itemId: item.id, quantity, price: '0.25' }] });
    await h.command('po.approve', { poId: po.id, version: po.version });
    po = await h.command('po.commit', { poId: po.id, version: po.version });
    if (received !== '0') await h.command('receipt.create', { poId: po.id, supplierReference: `${warehouse ?? 'Unassigned'} delivery`, lines: [{ poLineId: po.lines[0].id, locationId: location.id, quantity: received, cost: '0.25' }] });
    return po;
  };
  await purchase('North', '20', '10', b.source);
  await purchase('North', '2', '2', north2);
  await purchase('South', '12', '6', b.destination);
  await purchase('South', '3', '3', south2);
  const order = await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '4' }] });
  const shipment = await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'Workshop collection', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  await h.command('return.create', { shipmentId: shipment.id, reason: 'Inspection pending', shipmentLineId: shipment.lines[0].id, quantity: '0.5', locationId: b.source.id });
  await h.command('transfer.send', { itemId: b.item.id, fromLocationId: north2.id, toLocationId: south2.id, transitLocationId: b.transit.id, quantity: '0.5', reason: 'South overflow' });
  await purchase('South', '7', '0', b.destination);
  await h.command('channel.hold', { itemId: b.item.id, warehouse: 'North', quantity: '0.5', reason: 'Protected channel stock' });
  const heldItem = await h.command('item.save', { sku: 'synthetic-pier-8610', name: 'Protected brass pins', barcode: 'synthetic-pier-8611', unit: 'each', packSize: '1' });
  await purchase('North', '3.5', '3.5', north2, heldItem);
  const hold = await h.command('channel.hold', { itemId: heldItem.id, warehouse: 'North', quantity: '3.5', reason: 'Protect every available pin' });
  const heldOrder = await h.command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: heldItem.id, quantity: '5' }] });
  const legacyPo = await purchase(undefined, '9.25', '2', b.source);
  return { ...b, north2, heldItem, hold, heldOrder, legacyPo };
}

// Public business effects that inspecting or acknowledging stock pages cannot change.
export function stockBusiness(exported) {
  return Object.fromEntries(['items', 'locations', 'movements', 'reservations', 'channelHolds', 'orders', 'purchaseOrders', 'receipts', 'shipments', 'transfers', 'returns', 'commands'].map(key => [key, exported[key]]));
}
