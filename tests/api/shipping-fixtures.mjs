import { basics, buy, receive } from './harness.mjs';
export const destination = { name: 'North Cafe', street1: '417 Montgomery Street', city: 'San Francisco', state: 'CA', zip: '94104', country: 'US' };
export async function packedOrder(h, { demand = '1', stock = '4', promiseDate } = {}) {
  const b = await basics(h), po = await buy(h, b, stock); await receive(h, b, po, stock);
  const order = await h.command('order.create', { customerId: b.customer.id, promiseDate, lines: [{ itemId: b.item.id, quantity: demand, price: '2' }] });
  const carrier = await h.command('carrier.save', { name: 'Parcel pickup', warehouse: 'North', dock: 'Dock A', cutoff: '16:00', timeZone: 'America/Chicago' });
  return { b, order, carrier, ...await packUnit(h, b, order, carrier) };
}

export async function packUnit(h, b, order, carrier) {
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [order.id] });
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: b.source.name, itemCode: b.item.barcode, quantity: '1' });
  const payload = { waveId: wave.id, orderId: order.id };
  await h.command('pack.scan', { ...payload, code: b.item.barcode });
  await h.command('pack.measure', { ...payload, carton: 1, weight: '2.5', length: '12', width: '8', height: '4' });
  const pack = await h.command('pack.close', payload);
  return { pack, payload };
}
