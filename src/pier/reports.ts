import { returnCost } from './returns-cost';
import { reservedKits } from './kits';
import { forecast } from './replenishment';
import { overdueDispatch } from "./floor/dispatch-board";
import { decimal, fail, format, SCALE, type State } from './model';
import { stockInactivity } from './stock-inactivity';
import { amount, extended, money, MONEY_SCALE } from './money';
import { takeLayers, valuationLedger, type Layer, type Position } from './valuation-ledger';

function date(value: string, name: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) fail('REPORT_DATE', `Choose a valid ${name} date.`);
  return value;
}
const valueOf = (layers: Layer[]) => layers.some(l => l.value === null) ? null : layers.reduce((n, l) => n + l.value!, 0n);
const display = (n: bigint | null) => n === null ? null : money(n);
const endOfDay = (day: string) => day + 'T23:59:59.999Z';
const dayMs = 86_400_000;

export function inventoryTurnover(s: State, from: string, to: string, inScope: (position: Pick<Position, 'itemId' | 'locationId'>) => boolean) {
  const closingValue = (positions: Position[]) => valueOf(positions.filter(inScope).flatMap(p => p.layers.filter(l => l.quantity > 0n)));
  let cost = 0n, costKnown = true;
  const ending = valuationLedger(s, endOfDay(to), (movement, layers, sign) => {
    if (movement.createdAt.slice(0, 10) < from || !inScope(movement)) return;
    const value = valueOf(layers);
    if (value === null) costKnown = false;
    else cost += value * sign;
  });

  // Closing values stay constant between stock movements, cost method
  // decisions and late landed-cost bills. Weight each close by that span.
  const changeDays = new Set([from]);
  const addDay = (createdAt: string) => {
    const day = createdAt.slice(0, 10);
    if (day > from && day <= to) changeDays.add(day);
  };
  for (const movement of s.movements) addDay(movement.createdAt);
  for (const method of s.costingMethods) addDay(method.createdAt);
  for (const receipt of s.receipts) for (const bill of receipt.lateBills ?? []) addDay(bill.createdAt);
  const closes = [...changeDays].sort();
  const afterPeriod = Date.parse(to) + dayMs;
  const periodDays = (afterPeriod - Date.parse(from)) / dayMs;
  let closingSum = 0n, closingKnown = true;
  for (const [index, day] of closes.entries()) {
    const next = index + 1 < closes.length ? Date.parse(closes[index + 1]) : afterPeriod;
    const span = BigInt((next - Date.parse(day)) / dayMs);
    const value = closingValue(day === to ? ending.positions : valuationLedger(s, endOfDay(day)).positions);
    if (value === null) {
      closingKnown = false;
      break;
    }
    closingSum += span * value;
  }

  const ratioKnown = costKnown && closingKnown && closingSum !== 0n;
  return {
    periodDays,
    cogs: costKnown ? money(cost) : null,
    averageDailyClosingInventoryValue: closingKnown ? money(closingSum / BigInt(periodDays)) : null,
    turnover: ratioKnown ? money(cost * BigInt(periodDays) * MONEY_SCALE / closingSum) : null,
    daysOfInventory: ratioKnown && cost !== 0n ? money(closingSum * MONEY_SCALE / cost) : null,
    definition: 'Native USD stock costs through the period end. COGS is shipment cost less physical return cost, scoped by movement bin and stock item. Average inventory uses every UTC daily close in the inclusive period, including days without movements. Turnover divides COGS by average inventory. Days of inventory divides period days by turnover.',
  };
}

type Margin = { key?: string; quantity: string; revenue: string | null; cost: string | null; margin: string | null; [key: string]: any };
function group(rows: Margin[], field: string) {
  const groups = new Map<string, Margin[]>();
  for (const row of rows) groups.set(row[field], [...(groups.get(row[field]) ?? []), row]);
  return [...groups].map(([key, lines]) => ({ key, ...marginTotal(lines) }));
}
function marginTotal(rows: Margin[]) {
  const total = (field: string) => rows.some(row => row[field] === null) ? null : rows.reduce((n, row) => n + amount(row[field]), 0n);
  const revenue = total('revenue'), cost = total('cost');
  return { quantity: format(rows.reduce((n, row) => n + decimal(row.quantity), 0n)), revenue: display(revenue), cost: display(cost), margin: display(revenue === null || cost === null ? null : revenue - cost) };
}

export function reports(s: State, params: URLSearchParams, now = new Date().toISOString()) {
  const today = now.slice(0, 10), asOf = date(params.get('asOf') || today, 'as-of');
  const from = date(params.get('from') || asOf.slice(0, 7) + '-01', 'start');
  const to = date(params.get('to') || asOf, 'end');
  if (from > to || to > asOf || asOf > today) fail('REPORT_DATE', 'Use a start date before the end date, and an end date on or before the as-of date.');
  const rawDays = params.get('days') || String(s.slowStockPolicies[0]?.deadDays ?? 180);
  if (!/^\d{1,5}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > 36500) fail('REPORT_DAYS', 'Use a whole number of days between 1 and 36500.');
  const days = Number(rawDays), end = endOfDay(asOf);
  const ledger = valuationLedger(s, end);
  const valuationRows = ledger.positions.filter(p => p.layers.some(l => l.quantity > 0n)).map(p => {
    const layers = p.layers.filter(l => l.quantity > 0n);
    return { itemId: p.itemId, locationId: p.locationId, status: p.status,
      quantity: format(layers.reduce((n, l) => n + l.quantity, 0n)), value: display(valueOf(layers)),
      unvaluedQuantity: format(layers.filter(l => l.value === null).reduce((n, l) => n + l.quantity, 0n)),
      layers: layers.map(function displayLayer(l): any { return { ...l, quantity: format(l.quantity), value: display(l.value), ...(l.parts ? { parts: l.parts.map(displayLayer) } : {}) }; }),
    };
  });
  const allLayers = ledger.positions.flatMap(p => p.layers).filter(l => l.quantity > 0n);
  const closing = valueOf(allLayers);
  const consumed = new Map([...ledger.consumed].map(([key, layers]) => [key, structuredClone(layers)]));
  const rows: Margin[] = [];
  const lineCosts = new Map<string, Layer[]>();
  const costed = (orderLineId: string, layers: Layer[]) => lineCosts.set(orderLineId, [...(lineCosts.get(orderLineId) ?? []), ...layers]);
  for (const shipment of s.shipments.filter(sh => sh.createdAt <= end)) {
    const order = s.orders.find(o => o.id === shipment.orderId)!;
    for (const line of shipment.lines) {
      const layers = (line.components ?? [{ itemId: line.itemId, quantity: line.quantity }]).flatMap((part: any) => takeLayers(consumed.get(`${shipment.id}:${part.itemId}`) ?? [], decimal(part.quantity)));
      costed(line.orderLineId, layers);
      if (shipment.createdAt.slice(0, 10) < from || shipment.createdAt.slice(0, 10) > to) continue;
      const orderLine = order.lines.find((l: any) => l.id === line.orderLineId);
      const revenue = typeof orderLine?.price === 'string' ? extended(line.quantity, orderLine.price) * decimal(order.usdRate ?? '1', true) / SCALE : null;
      const cost = valueOf(layers);
      rows.push({ shipmentId: shipment.id, orderId: order.id, itemId: line.itemId, customerId: order.customerId,
        channel: order.channel ?? 'manual', date: shipment.createdAt, quantity: line.quantity,
        revenue: display(revenue), cost: display(cost), margin: display(revenue === null || cost === null ? null : revenue - cost) });
    }
  }
  // Reserved quantities take their bin's sellable layers in reservation order,
  // the order dispatch will consume them in; a shortfall leaves the line unvalued.
  const reservedLayers = new Map(ledger.positions.filter(p => p.status === 'sellable').map(p => [`${p.itemId}:${p.locationId}`, structuredClone(p.layers.filter(l => l.quantity > 0n))]));
  for (const reservation of s.reservations) {
    const layers = reservedLayers.get(`${reservation.itemId}:${reservation.locationId}`) ?? [];
    const quantity = BigInt(reservation.quantity), held = layers.reduce((n, l) => n + l.quantity, 0n);
    costed(reservation.orderLineId, quantity > held ? [...takeLayers(layers, held), { quantity: quantity - held, value: null, sourceId: '', receivedAt: '' }] : takeLayers(layers, quantity));
  }
  const orderCosts = Object.fromEntries([...lineCosts].map(([orderLineId, layers]) => { const line = s.orders.flatMap(o=>o.lines).find(l=>l.id===orderLineId); return [orderLineId, { quantity: format(line?.kit ? decimal(line.dispatched) + reservedKits(s,line) : layers.reduce((n,l)=>n+l.quantity,0n)), cost: display(valueOf(layers)) }]; }));
  const kitMargins = [...new Set(s.kitDefinitions.map(k=>k.itemId))].map(itemId => {
    const shipped = rows.filter(row=>row.itemId===itemId), gross = marginTotal(shipped);
    const returned = s.returns.filter(r=>r.itemId===itemId && r.kit && r.createdAt.slice(0,10)>=from && r.createdAt.slice(0,10)<=to);
    const credits = returned.map(r=>{ const sh=s.shipments.find(sh=>sh.id===r.shipmentId)!; const line=sh.lines.find((l:any)=>l.id===r.shipmentLineId); const order=s.orders.find(o=>o.id===sh.orderId)!;const price=order.lines.find((l:any)=>l.id===line.orderLineId)?.price;return {revenue:typeof price==='string'?extended(r.quantity,price)*decimal(order.usdRate??'1',true)/SCALE:null,cost:returnCost(s,r,end)};});
    const revenue=gross.revenue===null||credits.some(r=>r.revenue===null)?null:amount(gross.revenue)-credits.reduce((n,r)=>n+r.revenue!,0n);
    const cost=gross.cost===null||credits.some(r=>r.cost===null)?null:amount(gross.cost)-credits.reduce((n,r)=>n+amount(r.cost!),0n);
    return {key:itemId,quantity:format(decimal(gross.quantity)-returned.reduce((n,r)=>n+decimal(r.quantity),0n)),returned:format(returned.reduce((n,r)=>n+decimal(r.quantity),0n)),revenue:display(revenue),cost:display(cost),margin:display(revenue===null||cost===null?null:revenue-cost)};
  });
  const inactivity = stockInactivity(s, valuationRows, end);
  const deadRows = inactivity.filter(row => row.inactiveDays >= days);
  const t = ledger.totals, expected = t.receipts + t.openings + t.returns + t.adjustments - t.cogs;
  const lowStock = forecast({ s, now, commandId: '', actor: { id: '', name: '', role: 'viewer', sessionId: '', operatorVersion: 0 } }).filter(f => f.configured && f.low);
  return { lowStock, overdueOrders: overdueDispatch(s, asOf), currency: 'USD', asOf, from, to, timezone: 'UTC', method: ledger.method, methodHistory: ledger.history,
    valuation: { rows: valuationRows, total: display(closing), unvaluedQuantity: format(allLayers.filter(l => l.value === null).reduce((n, l) => n + l.quantity, 0n)),
      reconciliation: { ...Object.fromEntries(Object.entries(t).map(([key, n]) => [key, ledger.incomplete.has(key as keyof typeof t) ? null : money(n)])), closing: display(closing), difference: closing === null || ledger.incomplete.size ? null : money(closing - expected) } },
    margin: { rows, bySku: group(rows, 'itemId'), byChannel: group(rows, 'channel'), byCustomer: group(rows, 'customerId'), ...marginTotal(rows),
      unpricedLines: rows.filter(r => r.revenue === null).length, unvaluedLines: rows.filter(r => r.cost === null).length },
    // Each order line's own cost: the layers its dispatches consumed and its reservations hold.
    orderCosts,
    kitMargins,
    inactivity,
    deadStock: { days, rows: deadRows, total: deadRows.some(r => r.value === null) ? null : money(deadRows.reduce((n, r) => n + amount(r.value!), 0n)) },
  };
}
