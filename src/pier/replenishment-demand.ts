import { componentQuantity } from './kits';
import { committedSalesHistory, historyLocalDate } from './import-sales-history';
import { decimal, format, SCALE, type Context } from './model';
import { ceilDivide, signedQuantity, supplyPosition } from './replenishment-position';

const DAY = 86_400_000;
export function sellThrough(c: Context, itemId: string, warehouse: string | string[], selectedWindow: number, after?: string) {
  const now = Date.parse(c.now);
  const warehouses = new Map(c.s.locations.map(l => [l.id, l.warehouse]));
  const included = new Set(typeof warehouse === 'string' ? [warehouse] : warehouse);
  // Channel quantities are dated at native capture, never at an invented provider date.
  const channelOrders = new Map(c.s.channelOrders.filter(source => source.orderId).map(source => [source.orderId, source]));
  const channelObservations = c.s.orders.filter(order => channelOrders.has(order.id) && order.fulfilment !== 'dropship')
    .flatMap(order => {
      const source = channelOrders.get(order.id)!;
      const destination = order.warehouse ?? c.s.channels.find(channel => channel.id === source.channelId)?.warehouse;
      if (!included.has(destination)) return [];
      const quantity = order.lines.reduce((total: bigint, line: any) => {
        const active = decimal(line.quantity) - decimal(line.cancelled);
        const component = line.kit?.components.find((part: any) => part.itemId === itemId);
        return total + (line.itemId === itemId ? active : component ? componentQuantity(active, component.quantity) : 0n);
      }, 0n);
      return [{ at: Date.parse(source.createdAt), quantity, channelOrderId: source.id }];
    });
  // A linked channel order contributes once, including after partial or full dispatch.
  const observations = c.s.shipments.filter(shipment => !channelOrders.has(shipment.orderId)).flatMap(shipment => shipment.lines
    .filter((line: any) => line.itemId === itemId || line.components?.some((part:any)=>part.itemId===itemId))
    .map((line: any) => ({
      at: Date.parse(shipment.createdAt),
      quantity: (line.reservations as { locationId: string; quantity: string }[])
        .filter(link => included.has(warehouses.get(link.locationId)) && (!('itemId' in link) || link.itemId === itemId))
        .reduce((n, link) => n + decimal(link.quantity), 0n),
      shipmentId: shipment.id,
    })));
  const localDays = new Map<string, { today: number; after: number }>();
  const imported = committedSalesHistory(c.s).filter(({ history }) =>
    history.itemId === itemId && included.has(warehouses.get(history.locationId)),
  ).flatMap(({ history, timezone }) => {
    let bounds = localDays.get(timezone);
    if (!bounds) {
      bounds = {
        today: Date.parse(historyLocalDate(now, timezone)),
        after: after ? Date.parse(historyLocalDate(Date.parse(after), timezone)) : -Infinity,
      };
      localDays.set(timezone, bounds);
    }
    const at = Date.parse(history.date);
    return at > bounds.after && at <= bounds.today
      ? [{ age: (bounds.today - at) / DAY, quantity: signedQuantity(history.quantity), id: history.id }]
      : [];
  });
  return [...new Set([30, 90, 365, selectedWindow])].sort((a, b) => a - b).map(days => {
    const from = Math.max(now - days * DAY, after ? Date.parse(after) : -Infinity);
    const inWindow = (o: { at: number }) => o.at > from && o.at <= now;
    const rows = observations.filter(o => inWindow(o) && o.quantity > 0n);
    const channelRows = channelObservations.filter(o => inWindow(o) && o.quantity > 0n);
    const importedRows = imported.filter(row => row.age < days);
    const nativeShipped = rows.reduce((n, o) => n + o.quantity, 0n);
    const channelOrdered = channelRows.reduce((n, o) => n + o.quantity, 0n);
    const importedNet = importedRows.reduce((n, o) => n + o.quantity, 0n);
    const net = nativeShipped + channelOrdered + importedNet;
    const sold = net > 0n ? net : 0n;
    return { days, sold: format(sold), soldPerDay: format(sold / BigInt(days)),
      nativeShippedQuantity: format(nativeShipped), channelOrderedQuantity: format(channelOrdered),
      importedNetQuantity: format(importedNet), importedHistoryIds: importedRows.map(o => o.id),
      channelOrderIds: channelRows.map(o => o.channelOrderId),
      hasHistory: sold > 0n, shipmentIds: [...new Set(rows.map(o => o.shipmentId))],
      from: new Date(now - days * DAY).toISOString(), through: c.now };
  });
}

export function learnedParameters(sold: string, windowDays: number, leadDays: number, reviewDays: number, safetyStock: string, unit?: string) {
  const q = signedQuantity(sold), divisor = BigInt(windowDays);
  const whole = (quantity: bigint) => ['each', 'ea', 'ea.'].includes(unit?.trim().toLowerCase() ?? '') ? ceilDivide(quantity, SCALE) * SCALE : quantity;
  const leadDemand = whole(ceilDivide(q * BigInt(leadDays), divisor));
  const reviewDemand = whole(ceilDivide(q * BigInt(reviewDays), divisor));
  const point = whole(leadDemand + decimal(safetyStock));
  return { leadDemand: format(leadDemand), reviewDemand: format(reviewDemand),
    reorderPoint: format(point), reorderQuantity: format(reviewDemand), maximum: format(point + reviewDemand) };
}

function firstShortage(cursor: number, balance: bigint, observed: bigint, arrivals: { at: number; quantity: bigint }[]) {
  if (balance < 0n) return cursor;
  if (observed === 0n) return null;
  // Balance and arrivals are scaled by the window length in milliseconds to retain exact demand between dates.
  for (const arrival of arrivals) {
    const demand = observed * BigInt(arrival.at - cursor);
    if (balance < demand) return cursor + Number(balance / observed);
    balance += arrival.quantity - demand;
    cursor = arrival.at;
  }
  return cursor + Number(balance / observed);
}

const projectionDate = (at: number | null) =>
  at !== null && Math.abs(at) <= 8_640_000_000_000_000 ? new Date(at).toISOString().split('T')[0] : null;

export function stockProjection(c: Context, position: ReturnType<typeof supplyPosition>, sold: string, windowDays: number, safetyStock: string, leadDays: number | null) {
  const observed = signedQuantity(sold);
  const availableNow = signedQuantity(position.onHand) - signedQuantity(position.openDemand) - signedQuantity(position.outboundTransfers);
  const cover = observed === 0n ? null : format(availableNow > 0n ? availableNow * BigInt(windowDays) * SCALE / observed : 0n);
  const now = Date.parse(c.now), today = c.now.slice(0, 10);
  const windowMs = BigInt(windowDays) * BigInt(DAY);
  const supply = [
    ...position.receipts.map(receipt => ({ expectedDate: receipt.promiseDate, quantity: receipt.quantity })),
    ...position.transferArrivals,
  ];
  const arrivals = supply.flatMap(({ expectedDate, quantity }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDate) || expectedDate < today) return [];
    const at = Date.parse(expectedDate);
    if (projectionDate(at) !== expectedDate) return [];
    return [{ at: Math.max(now, at), quantity: decimal(quantity) * windowMs }];
  }).sort((a, b) => a.at - b.at);
  const stockout = firstShortage(now, availableNow * windowMs, observed, arrivals);
  const safetyBreach = firstShortage(now, (availableNow - decimal(safetyStock)) * windowMs, observed, arrivals);
  return { daysOfCover: cover, projectedStockoutDate: projectionDate(stockout),
    reorderDeadline: safetyBreach === null || leadDays === null ? null : projectionDate(safetyBreach - leadDays * DAY),
    projectionEstimated: position.receipts.some(receipt => !receipt.confirmed),
    projectionBasis: observed === 0n ? 'Without observed demand, the deadline can only reflect a current safety-stock shortfall.'
      : 'The projection uses the selected-window demand rate and deducts open demand now. It counts dated purchase receipts and inbound transfers due today or later as expected supply.' };
}
