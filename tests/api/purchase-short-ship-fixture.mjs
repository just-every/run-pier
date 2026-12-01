import { inboundNotice } from './inbound-asn-fixture.mjs';

export async function shortShipScenario({ command }, today = new Date().toISOString().slice(0, 10), sku = 'BM-12') {
  const day = offset => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
  const item = await command('item.save', { sku, name: 'Blue Mug 12oz', unit: 'each', packSize: '1' });
  const bin = await command('location.save', { name: `A-14-${sku}`, warehouse: 'Columbus', kind: 'bin' });
  const supplier = await command('party.save', { name: 'Hillside Ceramics', kind: 'supplier' });
  const customer = await command('party.save', { name: 'Fernwood Market', kind: 'customer' });
  async function buy(quantity) {
    const draft = await command('po.draft', { supplierId: supplier.id, promiseDate: day(5), destinationWarehouse: bin.warehouse,
      reason: 'Stock for Columbus', lines: [{ itemId: item.id, quantity, price: '4.20' }] });
    await command('po.approve', { poId: draft.id, version: draft.version });
    return command('po.commit', { poId: draft.id, version: draft.version });
  }
  const opening = await buy('40');
  await command('receipt.create', { poId: opening.id, supplierReference: 'Earlier delivery',
    lines: [{ poLineId: opening.lines[0].id, locationId: bin.id, quantity: '40', cost: '4.20' }] });
  const covered = await command('order.create', { customerId: customer.id, promiseDate: day(5), warehouse: bin.warehouse,
    lines: [{ itemId: item.id, quantity: '40' }] });
  const risk = await command('order.create', { customerId: customer.id, promiseDate: day(6), warehouse: bin.warehouse,
    lines: [{ itemId: item.id, quantity: '500' }] });
  const po = await buy('500');
  const upload = { poId: po.id, version: po.version, x12: inboundNotice(po.reference, [{ ...item, quantity: '480' }]),
    senderId: 'SUPPLIER', receiverId: 'PIER', promiseDate: day(12) };
  return { po, upload, item, bin, supplier, customer, covered, risk };
}
