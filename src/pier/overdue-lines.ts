import { orderWarehouse } from './floor/dispatch-board';
import { localDate } from './floor/summary';
import { decimal, format, type Row, type State } from './model';

type DateBasis = 'Customer promise' | 'Customer request' | 'Supplier confirmation' | 'Expected delivery';
export type OverdueLine = {
  kind: 'Sales' | 'Purchase';
  documentId: string;
  reference: string;
  sourceUrl: string;
  lineId: string;
  itemId: string;
  sku: string;
  unit: string;
  warehouse: string | null;
  timeZone: string;
  cutoffDate: string;
  dueDate: string;
  dateBasis: DateBasis;
  outstandingQuantity: string;
  customerId?: string;
  channel?: string;
};

function recordedDay(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value ? value : null;
}

export function overdueLines(s: State, asOf: string | null, now: string) {
  const zones = new Map<string, string>();
  for (const pickup of s.carriers) {
    if (!zones.has(pickup.warehouse)) zones.set(pickup.warehouse, pickup.timeZone);
  }
  const items = new Map(s.items.map(item => [item.id, item]));
  const dropships = new Map(s.dropships.map(drop => [drop.orderId, drop]));
  const rows: OverdueLine[] = [];
  const reversals = new Map(asOf ? s.movements.filter(move => move.reversalId).map(move => [move.reversalId, move.createdAt]) : []);
  const localDays = new Map<string, Map<string, string>>();
  const dayIn = (at: string, timeZone: string) => {
    const days = localDays.get(timeZone) ?? new Map<string, string>();
    localDays.set(timeZone, days);
    if (!days.has(at)) days.set(at, localDate(at, timeZone));
    return days.get(at)!;
  };

  const cutoff = (warehouse: string | null) => {
    const timeZone = zones.get(warehouse ?? '') ?? 'UTC';
    const today = dayIn(now, timeZone);
    const cutoffDate = asOf && asOf < today ? asOf : today;
    const live = cutoffDate === today;
    return { warehouse, timeZone, cutoffDate, live, includes: (at: string) => at <= now && (live || dayIn(at, timeZone) <= cutoffDate) };
  };
  const add = (kind: OverdueLine['kind'], doc: Row, line: Row, scope: ReturnType<typeof cutoff>, dueDate: string, dateBasis: DateBasis, outstanding: bigint) => {
    if (outstanding <= 0n) return;
    const item = items.get(line.itemId);
    rows.push({ kind, documentId: doc.id, reference: doc.reference,
      sourceUrl: `/app#${kind === 'Sales' ? 'sales' : 'purchasing'}/${doc.id}`,
      lineId: line.id, itemId: line.itemId, sku: item?.sku ?? line.itemId, unit: item?.unit ?? '',
      warehouse: scope.warehouse, timeZone: scope.timeZone, cutoffDate: scope.cutoffDate,
      dueDate, dateBasis, outstandingQuantity: format(outstanding),
      ...(kind === 'Sales' ? { customerId: doc.customerId, channel: doc.channel ?? 'manual' } : {}),
    });
  };

  for (const order of s.orders) {
    const promise = recordedDay(order.promiseDate), dueDate = promise ?? recordedDay(order.requestedDate);
    if (!dueDate) continue;
    const scope = cutoff(order.warehouse ?? orderWarehouse(s, order));
    if (dueDate >= scope.cutoffDate || !scope.includes(order.createdAt)) continue;
    if (order.documentType === 'quote' && (!order.acceptedAt || !scope.includes(order.acceptedAt))) continue;
    const drop = dropships.get(order.id), cancelledAt = order.cancelledAt ?? drop?.cancellation?.at;
    const cancelled = !cancelledAt || scope.includes(cancelledAt);
    const shipped = scope.live ? [] : [
      ...s.shipments.filter(shipment => shipment.orderId === order.id && scope.includes(shipment.createdAt)),
      ...(drop?.shipments ?? []).filter((shipment: Row) => scope.includes(shipment.at)),
    ].flatMap(shipment => shipment.lines);
    for (const line of order.lines) {
      const fulfilled = scope.live ? decimal(line.dispatched) : shipped.filter(shipment => shipment.orderLineId === line.id)
        .reduce((total, shipment) => total + decimal(shipment.quantity), 0n);
      add('Sales', order, line, scope, dueDate, promise ? 'Customer promise' : 'Customer request',
        decimal(line.quantity) - fulfilled - (cancelled ? decimal(line.cancelled) : 0n));
    }
  }

  for (const po of s.purchaseOrders) {
    if (po.status !== 'committed' || po.dropshipId) continue;
    // The PO holds an expected delivery date in promiseDate until the supplier confirms it.
    const confirmed = recordedDay(po.confirmation?.promiseDate), dueDate = confirmed ?? recordedDay(po.promiseDate);
    if (!dueDate) continue;
    const scope = cutoff(po.destinationWarehouse ?? null);
    if (dueDate >= scope.cutoffDate || !scope.includes(po.committedAt ?? po.createdAt)) continue;
    const received = scope.live ? [] : s.receipts.filter(receipt => receipt.poId === po.id && !receipt.replacementFor && scope.includes(receipt.createdAt))
      .flatMap(receipt => receipt.lines).filter(line => {
        const reversedAt = reversals.get(line.movementId);
        return !reversedAt || !scope.includes(reversedAt);
      });
    for (const line of po.lines) {
      const fulfilled = scope.live ? decimal(line.received) : received.filter(receipt => receipt.poLineId === line.id)
        .reduce((total, receipt) => total + decimal(receipt.quantity), 0n);
      add('Purchase', po, line, scope, dueDate, confirmed ? 'Supplier confirmation' : 'Expected delivery', decimal(line.quantity) - fulfilled);
    }
  }

  return {
    basis: 'Open sales lines use the customer promise date, or the requested date. Committed purchase lines use the supplier-confirmed date, or the expected delivery date. A line is overdue after its due day ends in the warehouse time zone. With no selected date, the report uses the current warehouse day. Earlier warehouse dates use end-of-day shipment and receipt history with current document terms. The first configured pickup supplies the warehouse time zone, with UTC as the default.',
    rows: rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.reference.localeCompare(b.reference) || a.lineId.localeCompare(b.lineId)),
  };
}
