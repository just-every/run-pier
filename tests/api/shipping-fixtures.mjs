import { basics, buy, receive } from './harness.mjs';
export const destination = { name: 'North Cafe', street1: '417 Montgomery Street', city: 'San Francisco', state: 'CA', zip: '94104', country: 'US' };
export async function packedOrder(h, cartonCount = 1, stock) {
  const b = stock?.b ?? await basics(h);
  if (!stock) await receive(h, b, await buy(h, b, '4'), '4');
  const order = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: String(cartonCount), price: '2' }] });
  const carrier = stock?.carrier ?? await h.command('carrier.save', { name: 'Parcel pickup', warehouse: 'North', dock: 'Dock A', cutoff: '16:00', timeZone: 'America/Chicago' });
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [order.id] });
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: 'A1', itemCode: '10001', quantity: String(cartonCount) });
  const payload = { waveId: wave.id, orderId: order.id };
  for (let carton = 1; carton <= cartonCount; carton++) {
    if (carton > 1) await h.command('pack.carton', payload);
    await h.command('pack.scan', { ...payload, code: '10001' });
    await h.command('pack.measure', { ...payload, carton, weight: '2.5', length: '12', width: '8', height: '4' });
  }
  const pack = await h.command('pack.close', payload);
  return { b, carrier, order, pack, payload };
}
