import { basics, buy, receive } from './harness.mjs';
export const destination = { name: 'North Cafe', street1: '417 Montgomery Street', city: 'San Francisco', state: 'CA', zip: '94104', country: 'US' };
export async function packedOrder(h, cartonCount = 1, stock, orderQuantity = String(cartonCount), shipTo) {
  const b = stock?.b ?? await basics(h);
  if (!stock) await receive(h, b, await buy(h, b, '4'), '4');
  const order = await h.command('order.create', { customerId: b.customer.id, shipTo, lines: [{ itemId: b.item.id, quantity: orderQuantity, price: '2' }] });
  const picked = order.lines[0].reserved;
  const carrier = stock?.carrier ?? await h.command('carrier.save', { name: 'Parcel pickup', warehouse: 'North', dock: 'Dock A', cutoff: '16:00', timeZone: 'America/Chicago' });
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [order.id] });
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: 'A1', itemCode: '10001', quantity: picked });
  const payload = { waveId: wave.id, orderId: order.id };
  for (let carton = 1; carton <= cartonCount; carton++) {
    if (carton > 1) await h.command('pack.carton', payload);
    const count = carton === cartonCount ? Number(picked) - carton + 1 : 1;
    for (let index = 0; index < count; index++) await h.command('pack.scan', { ...payload, code: '10001' });
    await h.command('pack.measure', { ...payload, carton, weight: '2.5', length: '12', width: '8', height: '4' });
  }
  const pack = await h.command('pack.close', payload);
  return { b, carrier, order, pack, payload };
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
