import { effectivePolicy } from './replenishment-scope';
import { prioritizedOrders } from './backorder-release';
import { reservedKits } from './kits';
import { available, decimal, format, get, min, type Context, type Row } from './model';

export const afterDays = (now: string, days: number) => new Date(Date.parse(now) + days * 86400000).toISOString().slice(0, 10);
const latest = (a: string | null, b: string | null) => a && b ? (a > b ? a : b) : a || b;

type PurchaseSupplyReview = { poId: string; date: string; remaining: Map<string, bigint> };

/** Dated supply is consumed once in customer-promise/order-date priority order.
 * A forecast is never an on-hand reservation or a supplier confirmation. */
export function backorderDates(c: Context, review?: PurchaseSupplyReview) {
  const today = c.now.slice(0, 10);
  const supply = c.s.purchaseOrders.filter(po => po.status === 'committed' && !po.dropshipId).flatMap(po => po.lines.map((line: any) => {
    const reviewed = review?.poId === po.id && review.remaining.has(line.id) ? review : undefined;
    const split = po.shortShipSource || po.shortShipReview?.approval && po.shortShipReview.lines.some((entry: any) => entry.poLineId === line.id);
    return {
      poId: po.id, transferId: null as string | null, itemId: line.itemId, warehouse: line.destinationWarehouse ?? po.destinationWarehouse ?? null,
      remaining: reviewed?.remaining.get(line.id) ?? decimal(line.quantity) - decimal(line.received),
      date: reviewed?.date ?? (po.confirmation?.promiseDate || (split ? po.promiseDate : afterDays(c.now, line.terms?.leadDays ?? 0))),
      confirmed: !!po.confirmation,
      basis: po.confirmation ? 'supplier confirmed' : po.shortShipSource ? 'follow-on PO delivery date' : reviewed || split ? 'reviewed PO delivery date' : 'PO date from supplier lead time',
    };
  })).concat(c.s.transfers.filter(t => t.status === 'transit' && t.expectedDate).map(t => ({ poId: null as any, transferId: t.id, itemId: t.itemId, warehouse: c.s.locations.find(l => l.id === t.toLocationId)?.warehouse || null, remaining: decimal(t.quantity) - decimal(t.received ?? '0'), date: t.expectedDate, confirmed: true, basis: 'reviewed transfer arrival' }))).filter(l => l.remaining > 0n).sort((a, b) => a.date.localeCompare(b.date) || String(a.poId ?? a.transferId).localeCompare(String(b.poId ?? b.transferId)));
  const safetyDeficits = new Map<string, bigint>(), safetyWithheld = new Map<string, bigint>();
  const safety = (itemId: string, warehouse: string | null) => warehouse ? decimal(effectivePolicy(c, itemId, warehouse).policy?.safetyStock ?? '0') : 0n;
  for (const inbound of supply) {
    if (!inbound.warehouse) continue;
    const key = JSON.stringify([inbound.itemId, inbound.warehouse]);
    if (!safetyDeficits.has(key)) {
      const free = c.s.locations.filter(location => location.kind === 'bin' && location.warehouse === inbound.warehouse).reduce((total, location) => total + available(c.s, inbound.itemId, location.id), 0n);
      const deficit = safety(inbound.itemId, inbound.warehouse) - free;
      safetyDeficits.set(key, deficit > 0n ? deficit : 0n);
    }
    const held = min(inbound.remaining, safetyDeficits.get(key)!);
    inbound.remaining -= held; safetyDeficits.set(key, safetyDeficits.get(key)! - held);
    safetyWithheld.set(key, (safetyWithheld.get(key) ?? 0n) + held);
  }
  const orders = prioritizedOrders(c).filter(order => order.documentType !== 'quote' || order.acceptedAt || !review);
  return orders.map(order => {
    const warehouse = order.warehouse || null;
    const lines = (order.lines as Row[]).map(line => {
      const reserved = line.kit ? reservedKits(c.s, line) : c.s.reservations.filter(r => r.orderLineId === line.id).reduce((n, r) => n + BigInt(r.quantity), 0n);
      let need = decimal(line.quantity) - decimal(line.dispatched) - decimal(line.cancelled) - reserved;
      const backorder = need;
      let expectedDate: string | null = null, estimated = false;
      const sources: { poId: string | null; transferId?: string | null; quantity: string; date: string | null; confirmed: boolean; basis: string }[] = [];
      for (const inbound of supply) {
        if (need <= 0n) break;
        if (inbound.itemId !== line.itemId || (warehouse && (review || inbound.warehouse) && inbound.warehouse !== warehouse)) continue;
        const used = min(need, inbound.remaining);
        if (used <= 0n) continue;
        inbound.remaining -= used; need -= used;
        const date = inbound.date < today ? today : inbound.date;
        expectedDate = latest(expectedDate, date); estimated ||= !inbound.confirmed;
        sources.push({ poId: inbound.poId, transferId: inbound.transferId, quantity: format(used), date, confirmed: inbound.confirmed, basis: inbound.basis });
      }
      if (need > 0n) {
        const policy = c.s.replenishmentPolicies.find(p => p.itemId === line.itemId && p.warehouse === warehouse);
        const terms = c.s.supplierItems.find(t => t.itemId === line.itemId && (!policy || t.supplierId === policy.supplierId));
        const date = terms ? afterDays(c.now, policy?.leadDays ?? terms.leadDays) : null;
        expectedDate = date ? latest(expectedDate, date) : null;
        estimated = true;
        // The part no purchase order covers is shown with its own quantity and basis.
        sources.push({ poId: null, quantity: format(need), date, confirmed: false, basis: date ? 'not on a purchase order yet; supplier lead time' : 'not on a purchase order and no supplier lead time' });
      }
      return { orderLineId: line.id, itemId: line.itemId, promiseDate: line.backorderPromiseDate ?? order.promiseDate ?? null, backorder: format(backorder), expectedDate,
        estimated, uncovered: format(need), sources, safetyStock: format(safety(line.itemId, warehouse)), safetyStockWithheld: format(safetyWithheld.get(JSON.stringify([line.itemId, warehouse])) ?? 0n),
        explanation: backorder <= 0n ? 'Reserved stock covers this line.' : estimated ? 'Estimate: unconfirmed supply or supplier lead time; receipt is still required.' : 'Confirmed inbound purchase supply; receipt is still required.' };
    });
    const waiting = lines.filter((l: any) => decimal(l.backorder) > 0n);
    const expectedDate = waiting.some((l: any) => !l.expectedDate) ? null : waiting.reduce((d: string | null, l: any) => latest(d, l.expectedDate), null);
    const fingerprint = JSON.stringify(waiting.map((l: any) => ({ line: l.orderLineId, date: l.expectedDate, sources: l.sources, uncovered: l.uncovered, estimated: l.estimated })));
    // `needsRepromise` is any move from the promise (earlier supply may re-promise
    // earlier); `late` is the exception: waiting lines that will not fill by the promise.
    const late = waiting.some((line: any) => !!line.promiseDate && (!line.expectedDate || line.expectedDate > line.promiseDate));
    return { orderId: order.id, expectedDate, estimated: waiting.some((l: any) => l.estimated), lines, fingerprint,
      needsRepromise: waiting.some((line: any) => !!line.expectedDate && line.expectedDate !== line.promiseDate), late };
  });
}

export function orderBackorder(c: Context, order: Row) {
  return backorderDates(c).find(r => r.orderId === order.id)!;
}

/** Compare the same dated PO before and after the mapped notice, without
 * allocating reservations or counting unsupported supplier lead time as supply. */
export function noticePromiseImpact(c: Context, po: Row, date: string, lines: { poLineId: string; itemId: string; expected: string; shipping: string }[]) {
  const remaining = (field: 'expected' | 'shipping') => new Map(lines.map(line => [line.poLineId, decimal(line[field])]));
  const before = new Map(backorderDates(c, { poId: po.id, date, remaining: remaining('expected') }).map(plan => [plan.orderId, plan]));
  const after = backorderDates(c, { poId: po.id, date, remaining: remaining('shipping') });
  const affected = new Set(lines.map(line => line.itemId));
  return after.flatMap(plan => {
    const order = get(c.s, 'orders', plan.orderId);
    if (po.destinationWarehouse && order.warehouse && po.destinationWarehouse !== order.warehouse) return [];
    return plan.lines.flatMap(line => {
      if (!affected.has(line.itemId)) return [];
      const demand = order.lines.find((entry: Row) => entry.id === line.orderLineId);
      const outstanding = decimal(demand.quantity) - decimal(demand.dispatched) - decimal(demand.cancelled);
      if (outstanding <= 0n) return [];
      const reserved = outstanding - decimal(line.backorder);
      const risk = (forecast: typeof line) => {
        const onTime = forecast.sources.filter(source => (source.poId || source.transferId) && source.date && (!forecast.promiseDate || source.date <= forecast.promiseDate));
        return decimal(forecast.backorder) - onTime.reduce((total, source) => total + decimal(source.quantity), 0n);
      };
      const atRisk = risk(line);
      return [{
        orderId: order.id, reference: order.reference as string, orderLineId: line.orderLineId as string, itemId: line.itemId as string,
        promiseDate: line.promiseDate as string | null, outstanding: format(outstanding), reserved: format(reserved),
        previouslyAtRisk: format(risk(before.get(order.id)!.lines.find(entry => entry.orderLineId === line.orderLineId)!)), atRisk: format(atRisk),
        status: reserved === outstanding ? 'stock' as const : atRisk > 0n ? 'risk' as const : 'inbound' as const,
      }];
    });
  });
}
