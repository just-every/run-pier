import { effectivePolicy } from './replenishment-scope';
import { prioritizedOrders } from './backorder-release';
import { physicalKitAvailable, reservedKits } from './kits';
import { available, decimal, format, get, min, SCALE, type Context, type Row } from './model';
import { shipmentRoutes } from './routing';
import { eligible as traceEligible, policyFor } from './trace-core';

export const afterDays = (now: string, days: number) => new Date(Date.parse(now) + days * 86400000).toISOString().slice(0, 10);
const latest = (a: string | null, b: string | null) => a && b ? (a > b ? a : b) : a || b;
const stockKey = (itemId: string, warehouse: string | null) => JSON.stringify([itemId, warehouse]);
const remaining = (line: Row) => decimal(line.quantity) - decimal(line.dispatched) - decimal(line.cancelled);
const positive = (quantity: bigint) => quantity > 0n ? quantity : 0n;

type Inbound = {
  poId: string | null;
  transferId: string | null;
  itemId: string;
  warehouse: string | null;
  remaining: bigint;
  date: string;
  confirmed: boolean;
  basis: string;
};
type DatedQuantity = {
  poId: string | null;
  transferId?: string | null;
  quantity: string;
  date: string | null;
  confirmed: boolean;
  basis: string;
};
type ShipmentLine = {
  orderLineId: string;
  itemId: string;
  quantity: string;
  now: { warehouse: string; quantity: string; reserved: string }[];
  later: (DatedQuantity & { warehouse: string })[];
};
type FreightQuote = {
  jobId: string;
  warehouse: string;
  carton: number;
  mode: string;
  contents: { itemId: string; quantity: string }[];
  rates: { id: string; carrier: string; service: string; amount: string; currency: string }[];
};

function useInbound(inbound: Inbound, need: bigint, today: string): DatedQuantity {
  const used = min(need, inbound.remaining);
  inbound.remaining -= used;
  return {
    poId: inbound.poId, transferId: inbound.transferId, quantity: format(used),
    date: inbound.date < today ? today : inbound.date, confirmed: inbound.confirmed,
    basis: inbound.basis,
  };
}

function estimate(c: Context, itemId: string, warehouse: string | null, need: bigint): DatedQuantity {
  const policy = c.s.replenishmentPolicies.find(p => p.itemId === itemId && p.warehouse === warehouse);
  const terms = c.s.supplierItems.find(t => t.itemId === itemId && (!policy || t.supplierId === policy.supplierId));
  const date = terms ? afterDays(c.now, policy?.leadDays ?? terms.leadDays) : null;
  return { poId: null, quantity: format(need), date, confirmed: false,
    basis: date ? 'not on a purchase order yet; supplier lead time' : 'not on a purchase order and no supplier lead time' };
}

function warehouseStock(c: Context) {
  const bins = new Map<string, Row[]>();
  for (const location of c.s.locations.filter(location => location.kind === 'bin')) {
    if (!bins.has(location.warehouse)) bins.set(location.warehouse, []);
    bins.get(location.warehouse)!.push(location);
  }
  const freeByStock = new Map<string, bigint>(), safetyByStock = new Map<string, bigint>();
  return {
    bins,
    free(itemId: string, warehouse: string) {
      const key = stockKey(itemId, warehouse);
      if (!freeByStock.has(key)) {
        freeByStock.set(key, (bins.get(warehouse) ?? []).reduce((total, bin) => total + available(c.s, itemId, bin.id), 0n));
      }
      return freeByStock.get(key)!;
    },
    safety(itemId: string, warehouse: string | null) {
      if (!warehouse) return 0n;
      const key = stockKey(itemId, warehouse);
      if (!safetyByStock.has(key)) safetyByStock.set(key, decimal(effectivePolicy(c, itemId, warehouse).policy?.safetyStock ?? '0'));
      return safetyByStock.get(key)!;
    },
  };
}

function recordedQuotes(c: Context, order: Row, eligible: string[]): FreightQuote[] {
  return c.s.shippingJobs.filter(job => job.orderId === order.id && job.rates?.length).flatMap(job => {
    const pack = c.s.packs.find(pack => pack.id === job.packId && pack.status === 'packed');
    const warehouse = c.s.waves.find(wave => wave.id === pack?.waveId)?.warehouse;
    const carton = pack?.cartons.find((carton: Row) => carton.number === job.carton);
    if (!carton || !eligible.includes(warehouse)) return [];
    return [{
      jobId: job.id, warehouse, carton: job.carton, mode: job.mode,
      contents: carton.lines.map((line: Row) => ({ itemId: line.itemId, quantity: line.quantity })),
      rates: job.rates.map((rate: Row) => ({ id: rate.id, carrier: rate.carrier, service: rate.service, amount: rate.rate, currency: rate.currency })),
    }];
  });
}

function shipmentComparison(c: Context, order: Row, supply: Inbound[], stock: ReturnType<typeof warehouseStock>) {
  const { eligible, splitAllowed, splitWarehouses, canReroute } = shipmentRoutes(c.s, order);
  if (!eligible.length) return;
  const today = c.now.slice(0, 10);
  const own = c.s.reservations.filter(reservation => reservation.orderId === order.id);
  const locationWarehouses = new Map(c.s.locations.map(location => [location.id, location.warehouse]));
  const ownedByWarehouse = new Map(eligible.map(warehouse => [warehouse, own.filter(reservation => locationWarehouses.get(reservation.locationId) === warehouse).map(reservation => {
    if (!policyFor(c.s, reservation.itemId)) return reservation;
    const parts = c.s.traceReservations.find(trace => trace.reservationId === reservation.id)?.parts ?? [];
    const usable = parts.reduce((total: bigint, part: Row) => {
      const identity = c.s.traceIdentities.find(identity => identity.id === part.identityId);
      return total + (identity && traceEligible(identity, today) ? BigInt(part.quantity) : 0n);
    }, 0n);
    return { ...reservation, quantity: usable.toString() };
  })]));

  function option(warehouses: string[], estimateWarehouse: string): ShipmentLine[] {
    const inbound = supply.filter(source => source.warehouse && warehouses.includes(source.warehouse) && source.remaining > 0n)
      .map(source => ({ ...source }));
    const freeUsed = new Map<string, bigint>();
    return order.lines.filter((line: Row) => remaining(line) > 0n).map((line: Row): ShipmentLine => {
      const quantity = remaining(line);
      const now = warehouses.map(warehouse => {
        const reservations = ownedByWarehouse.get(warehouse)!;
        const reserved = line.kit ? reservedKits({ ...c.s, reservations }, line) :
          reservations.filter(reservation => reservation.orderLineId === line.id).reduce((total, reservation) => total + BigInt(reservation.quantity), 0n);
        return { warehouse, reserved, free: 0n };
      });
      let need = positive(quantity - now.reduce((total, row) => total + row.reserved, 0n));
      for (const row of now) {
        if (!need) break;
        const key = stockKey(line.itemId, row.warehouse), used = freeUsed.get(key) ?? 0n;
        const safety = stock.safety(line.itemId, row.warehouse);
        let free = positive(stock.free(line.itemId, row.warehouse) - safety - used);
        if (line.kit) {
          const assembled = stock.bins.get(row.warehouse)!.reduce((total, bin) => total + physicalKitAvailable(c.s, line.kit, bin.id), 0n);
          free = min(free, positive(assembled - used)) / SCALE * SCALE;
        }
        row.free = min(need, free);
        need -= row.free;
        freeUsed.set(key, used + row.free);
      }
      const later: ShipmentLine['later'] = [];
      for (const source of inbound) {
        if (!need) break;
        if (source.itemId !== line.itemId || !source.remaining) continue;
        const used = useInbound(source, need, today);
        later.push({ ...used, warehouse: source.warehouse! });
        need -= decimal(used.quantity);
      }
      if (need) later.push({ ...estimate(c, line.itemId, estimateWarehouse, need), warehouse: estimateWarehouse });
      return { orderLineId: line.id, itemId: line.itemId, quantity: format(quantity),
        now: now.map(row => ({ warehouse: row.warehouse, quantity: format(row.reserved + row.free), reserved: format(row.reserved) })), later,
      };
    });
  }

  const wait = eligible.flatMap(warehouse => {
    const routingReview = warehouse !== order.warehouse || own.some(reservation => locationWarehouses.get(reservation.locationId) !== warehouse);
    if (routingReview && !canReroute) return [];
    const lines = option([warehouse], warehouse);
    const later = lines.flatMap(line => line.later);
    const date = later.some(source => !source.date) ? null : later.reduce((date, source) => latest(date, source.date)!, today);
    return [{ warehouse, routingReview, date, estimated: later.some(source => !source.confirmed), lines }];
  });
  const splitLines = splitAllowed && splitWarehouses.length ? option(splitWarehouses, order.warehouse ?? splitWarehouses[0]) : null;
  const readyWarehouses = new Set(splitLines?.flatMap(line => line.now.filter(row => row.quantity !== '0').map(row => row.warehouse)));
  const split = readyWarehouses.size > 0 && (readyWarehouses.size > 1 || splitLines?.some(line => line.later.length)) ? splitLines : null;
  return { asOf: today, routedWarehouse: order.warehouse ?? null, splitAllowed, split, wait, quotes: recordedQuotes(c, order, eligible) };
}

export type ShipmentComparison = NonNullable<ReturnType<typeof shipmentComparison>>;

type PurchaseSupplyReview = { poId: string; date: string; remaining: Map<string, bigint> };

/** Dated supply is consumed once in customer-promise/order-date priority order.
 * A forecast is never an on-hand reservation or a supplier confirmation. */
export function backorderDates(c: Context, { review, compareShipments = false }: { review?: PurchaseSupplyReview; compareShipments?: boolean } = {}) {
  const today = c.now.slice(0, 10);
  const stock = warehouseStock(c);
  const supply: Inbound[] = c.s.purchaseOrders.filter(po => po.status === 'committed' && !po.dropshipId).flatMap(po => po.lines.map((line: any) => {
    const reviewed = review?.poId === po.id && review.remaining.has(line.id) ? review : undefined;
    const split = po.shortShipSource || po.shortShipReview?.approval && po.shortShipReview.lines.some((entry: any) => entry.poLineId === line.id);
    return {
      poId: po.id, transferId: null as string | null, itemId: line.itemId, warehouse: line.destinationWarehouse ?? po.destinationWarehouse ?? null,
      remaining: reviewed?.remaining.get(line.id) ?? decimal(line.quantity) - decimal(line.received),
      date: reviewed?.date ?? (po.confirmation?.promiseDate || (split ? po.promiseDate : afterDays(c.now, line.terms?.leadDays ?? 0))),
      confirmed: !!po.confirmation,
      basis: po.confirmation ? 'supplier confirmed' : po.shortShipSource ? 'follow-on PO delivery date' : reviewed || split ? 'reviewed PO delivery date' : 'PO date from supplier lead time',
    };
  })).concat(c.s.transfers.filter(t => t.status === 'transit' && t.expectedDate).map(t => ({ poId: null, transferId: t.id, itemId: t.itemId, warehouse: c.s.locations.find(l => l.id === t.toLocationId)?.warehouse || null, remaining: decimal(t.quantity) - decimal(t.received ?? '0'), date: t.expectedDate, confirmed: true, basis: 'reviewed transfer arrival' }))).filter(l => l.remaining > 0n).sort((a, b) => a.date.localeCompare(b.date) || String(a.poId ?? a.transferId).localeCompare(String(b.poId ?? b.transferId)));
  const safetyDeficits = new Map<string, bigint>(), safetyWithheld = new Map<string, bigint>();
  for (const inbound of supply) {
    if (!inbound.warehouse) continue;
    const key = stockKey(inbound.itemId, inbound.warehouse);
    if (!safetyDeficits.has(key)) {
      safetyDeficits.set(key, positive(stock.safety(inbound.itemId, inbound.warehouse) - stock.free(inbound.itemId, inbound.warehouse)));
    }
    const held = min(inbound.remaining, safetyDeficits.get(key)!);
    inbound.remaining -= held; safetyDeficits.set(key, safetyDeficits.get(key)! - held);
    safetyWithheld.set(key, (safetyWithheld.get(key) ?? 0n) + held);
  }
  const orders = prioritizedOrders(c).filter(order => order.documentType !== 'quote' || order.acceptedAt || !review);
  return orders.map(order => {
    const warehouse = order.warehouse || null;
    const demand = (order.lines as Row[]).map(line => {
      const reserved = line.kit ? reservedKits(c.s, line) : c.s.reservations.filter(r => r.orderLineId === line.id).reduce((n, r) => n + BigInt(r.quantity), 0n);
      return { line, short: remaining(line) - reserved };
    });
    // Each scenario uses a copy of the supply still available at this order's priority.
    const comparison = compareShipments && demand.some(({ short }: { short: bigint }) => short > 0n)
      ? shipmentComparison(c, order, supply, stock) : undefined;
    const lines = demand.map(({ line, short }: { line: Row; short: bigint }) => {
      let need = short;
      const backorder = need;
      let expectedDate: string | null = null, estimated = false;
      const sources: DatedQuantity[] = [];
      for (const inbound of supply) {
        if (need <= 0n) break;
        if (inbound.itemId !== line.itemId || (warehouse && (review || inbound.warehouse) && inbound.warehouse !== warehouse)) continue;
        if (inbound.remaining <= 0n) continue;
        const source = useInbound(inbound, need, today);
        need -= decimal(source.quantity);
        expectedDate = latest(expectedDate, source.date); estimated ||= !source.confirmed;
        sources.push(source);
      }
      if (need > 0n) {
        const source = estimate(c, line.itemId, warehouse, need), date = source.date;
        expectedDate = date ? latest(expectedDate, date) : null;
        estimated = true;
        // The part no purchase order covers is shown with its own quantity and basis.
        sources.push(source);
      }
      return { orderLineId: line.id, itemId: line.itemId, promiseDate: line.backorderPromiseDate ?? order.promiseDate ?? null, backorder: format(backorder), expectedDate,
        estimated, uncovered: format(need), sources, safetyStock: format(stock.safety(line.itemId, warehouse)), safetyStockWithheld: format(safetyWithheld.get(stockKey(line.itemId, warehouse)) ?? 0n),
        explanation: backorder <= 0n ? 'Reserved stock covers this line.' : estimated ? 'Estimate: unconfirmed supply or supplier lead time; receipt is still required.' : 'Confirmed inbound purchase supply; receipt is still required.' };
    });
    const waiting = lines.filter((l: any) => decimal(l.backorder) > 0n);
    const expectedDate = waiting.some((l: any) => !l.expectedDate) ? null : waiting.reduce((d: string | null, l: any) => latest(d, l.expectedDate), null);
    const fingerprint = JSON.stringify(waiting.map((l: any) => ({ line: l.orderLineId, date: l.expectedDate, sources: l.sources, uncovered: l.uncovered, estimated: l.estimated })));
    // `needsRepromise` is any move from the promise (earlier supply may re-promise
    // earlier); `late` is the exception: waiting lines that will not fill by the promise.
    const late = waiting.some((line: any) => !!line.promiseDate && (!line.expectedDate || line.expectedDate > line.promiseDate));
    return { orderId: order.id, expectedDate, estimated: waiting.some((l: any) => l.estimated), lines, fingerprint, comparison,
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
  const before = new Map(backorderDates(c, { review: { poId: po.id, date, remaining: remaining('expected') } }).map(plan => [plan.orderId, plan]));
  const after = backorderDates(c, { review: { poId: po.id, date, remaining: remaining('shipping') } });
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
