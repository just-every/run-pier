import { effectivePolicy } from './replenishment-scope';
import { prioritizedOrders } from './backorder-release';
import { physicalKitAvailable, reservedKits } from './kits';
import { available, decimal, format, min, SCALE, type Context, type Row, type State } from './model';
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
  date: string | null;
  confirmed: boolean;
};
type DatedQuantity = {
  poId: string | null;
  transferId?: string | null;
  quantity: string;
  date: string | null;
  confirmed: boolean;
  basis: string;
  overdueDate?: string;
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
  const overdueDate = inbound.date && inbound.date < today ? inbound.date : null;
  const basis = inbound.transferId ? 'reviewed transfer arrival' : inbound.confirmed ? 'supplier confirmed' :
    inbound.date ? 'PO date from supplier lead time' : 'unconfirmed PO with no supplier lead time';
  return {
    poId: inbound.poId, transferId: inbound.transferId, quantity: format(used),
    date: overdueDate ? null : inbound.date, confirmed: inbound.confirmed && !overdueDate,
    basis: overdueDate ? `${basis}; awaiting a revised date` : basis,
    ...(overdueDate ? { overdueDate } : {}),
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

function recordedQuotes(c: Context, order: Row, ownedByWarehouse: Map<string, State['reservations']>): FreightQuote[] {
  const stock = new Map<string, bigint>();
  const key = (warehouse: string, orderLineId: string, itemId: string) => JSON.stringify([warehouse, orderLineId, itemId]);
  for (const [warehouse, reservations] of ownedByWarehouse) {
    for (const reservation of reservations) {
      const id = key(warehouse, reservation.orderLineId, reservation.itemId);
      stock.set(id, (stock.get(id) ?? 0n) + BigInt(reservation.quantity));
    }
  }
  return c.s.shippingJobs.filter(job => job.orderId === order.id && job.rates?.length).flatMap(job => {
    const pack = c.s.packs.find(pack => pack.id === job.packId && pack.orderId === order.id && pack.status === 'packed');
    const warehouse = c.s.waves.find(wave => wave.id === pack?.waveId)?.warehouse;
    const carton = pack?.cartons.find((carton: Row) => carton.number === job.carton);
    if (!carton || !ownedByWarehouse.has(warehouse)) return [];
    // A direct dispatch can consume reservations while the pack still reads as packed.
    const contents: Row[] = carton.lines;
    if (contents.some(line => (stock.get(key(warehouse, line.orderLineId, line.itemId)) ?? 0n) < decimal(line.quantity))) return [];
    for (const line of contents) {
      const id = key(warehouse, line.orderLineId, line.itemId);
      stock.set(id, stock.get(id)! - decimal(line.quantity));
    }
    return [{
      jobId: job.id, warehouse, carton: job.carton, mode: job.mode,
      contents: contents.map(line => ({ itemId: line.itemId, quantity: line.quantity })),
      rates: job.rates.map((rate: Row) => ({ id: rate.id, carrier: rate.carrier, service: rate.service, amount: rate.rate, currency: rate.currency })),
    }];
  });
}

function shipmentComparison(c: Context, order: Row, supply: Inbound[], stock: ReturnType<typeof warehouseStock>) {
  const { eligible, authorized, splitAllowed, splitWarehouses, canReroute } = shipmentRoutes(c.s, order);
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
  const splitRoutingReview = !!split?.some(line => line.now.some(row => row.quantity !== '0' && !authorized.includes(row.warehouse)) ||
    line.later.some(row => !authorized.includes(row.warehouse)));
  return { asOf: today, routedWarehouse: order.warehouse ?? null, splitAllowed, split, splitRoutingReview, wait, quotes: recordedQuotes(c, order, ownedByWarehouse) };
}

export type ShipmentComparison = NonNullable<ReturnType<typeof shipmentComparison>>;

/** Dated supply is consumed once in customer-promise/order-date priority order.
 * A forecast is never an on-hand reservation or a supplier confirmation. */
export function backorderDates(c: Context, compareShipments = false) {
  const today = c.now.slice(0, 10);
  const stock = warehouseStock(c);
  const sortDate = (source: Inbound) => source.date && source.date >= today ? source.date : '9999-12-31';
  const supply: Inbound[] = c.s.purchaseOrders.filter(po => po.status === 'committed'&&!po.dropshipId).flatMap(po => po.lines.map((line: any) => ({
    poId: po.id, transferId: null as string | null, itemId: line.itemId, warehouse: line.destinationWarehouse ?? po.destinationWarehouse ?? null,
    remaining: decimal(line.quantity) - decimal(line.received),
    date: po.confirmation?.promiseDate ?? (typeof line.terms?.leadDays === 'number' ? afterDays(c.now, line.terms.leadDays) : null),
    confirmed: !!po.confirmation,
  }))).concat(c.s.transfers.filter(t => t.status === 'transit' && t.expectedDate).map(t => ({ poId: null, transferId: t.id, itemId: t.itemId, warehouse: c.s.locations.find(l => l.id === t.toLocationId)?.warehouse || null, remaining: decimal(t.quantity) - decimal(t.received ?? '0'), date: t.expectedDate, confirmed: true }))).filter(l => l.remaining > 0n).sort((a, b) => sortDate(a).localeCompare(sortDate(b)) || String(a.poId ?? a.transferId).localeCompare(String(b.poId ?? b.transferId)));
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
  const orders = prioritizedOrders(c);
  return orders.map(order => {
    const warehouse = order.warehouse || null;
    const demand = order.lines.map((line: Row) => {
      const reserved = line.kit ? reservedKits(c.s, line) : c.s.reservations.filter(r => r.orderLineId === line.id).reduce((n, r) => n + BigInt(r.quantity), 0n);
      return { line, short: remaining(line) - reserved };
    });
    // Each scenario uses a copy of the supply still available at this order's priority.
    const comparison = compareShipments && demand.some(({ short }: { short: bigint }) => short > 0n)
      ? shipmentComparison(c, order, supply, stock) : undefined;
    const lines = demand.map(({ line, short }: { line: Row; short: bigint }) => {
      let need = short;
      const backorder = need;
      const sources: DatedQuantity[] = [];
      for (const inbound of supply) {
        if (need <= 0n) break;
        if (inbound.itemId !== line.itemId || (warehouse && inbound.warehouse && inbound.warehouse !== warehouse)) continue;
        if (inbound.remaining <= 0n) continue;
        const source = useInbound(inbound, need, today);
        need -= decimal(source.quantity);
        sources.push(source);
      }
      if (need > 0n) {
        // The part no purchase order covers is shown with its own quantity and basis.
        sources.push(estimate(c, line.itemId, warehouse, need));
      }
      const expectedDate = sources.some(source => !source.date) ? null : sources.reduce<string | null>((date, source) => latest(date, source.date), null);
      const estimated = sources.some(source => !source.confirmed);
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
