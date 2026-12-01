import { returnCost } from './returns-cost';
import { reservedKits } from './kits';
import { forecast } from './replenishment';
import { overdueDispatch } from "./floor/dispatch-board";
import { records as invoiceRecords } from './invoices/state';
import { decimal, fail, format, SCALE, type Row, type State } from './model';
import { stockInactivity } from './stock-inactivity';
import { amount, extended, money } from './money';
import { takeLayers, valuationLedger, type Layer } from './valuation-ledger';

function date(value: string, name: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) fail('REPORT_DATE', `Choose a valid ${name} date.`);
  return value;
}
const valueOf = (layers: Layer[]) => layers.some(l => l.value === null) ? null : layers.reduce((n, l) => n + l.value!, 0n);
const display = (n: bigint | null) => n === null ? null : money(n);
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

function netInvoicedSalesByRep(s: State, params: URLSearchParams, from: string, to: string, asOf: string) {
  // Whole-document subtotals include charges that cannot be assigned to a variant.
  if (params.get('variantFamily')) return null;
  const basis = 'Invoice subtotals less credit subtotals, before tax, in each document’s currency. The period uses invoice and credit dates. Documents must be authorized and invoices unvoided at the UTC cutoff. Credits follow the rep retained on the original invoice.';
  const warehouse = params.get('warehouse'), customerId = params.get('customerId'), channel = params.get('channel');
  const groups = new Map<string, { salesRepId: string | null; salesRepName: string; currency: string; invoiceSubtotal: bigint; creditSubtotal: bigint }>();
  const invoices = new Map<string, Row>();
  const inPeriod = (day: string) => day >= from && day <= to;
  const authorizedByCutoff = (at?: string) => Boolean(at && at.slice(0, 10) <= asOf);
  const orders = channel ? new Map(s.orders.map(order => [order.id, order])) : undefined;
  const groupFor = (invoice: Row) => {
    const salesRepId = invoice.salesRepId ?? null, currency = invoice.currency;
    const key = JSON.stringify([salesRepId, currency]);
    const group = groups.get(key) ?? { salesRepId, salesRepName: invoice.salesRep?.name ?? salesRepId ?? 'Unassigned', currency, invoiceSubtotal: 0n, creditSubtotal: 0n };
    groups.set(key, group);
    return group;
  };

  for (const invoice of invoiceRecords(s, 'invoices')) {
    const active = invoice.status === 'authorized' ||
      (invoice.status === 'voided' && invoice.voidedAt?.slice(0, 10) > asOf);
    if (!active || !authorizedByCutoff(invoice.authorizedAt)) continue;
    if (customerId && invoice.customerId !== customerId) continue;
    if (warehouse && (invoice.sourceSnapshot?.warehouse !== warehouse || invoice.sourceSnapshot?.routing?.reserveWarehouses?.length > 1)) continue;
    if (channel && (invoice.sourceSnapshot?.channel ?? orders?.get(invoice.orderId)?.channel ?? 'manual') !== channel) continue;
    // Keep eligible invoices outside the period so later credits can still be attributed.
    invoices.set(invoice.id, invoice);
    if (inPeriod(invoice.invoiceDate ?? invoice.date)) groupFor(invoice).invoiceSubtotal += amount(invoice.subtotal);
  }
  for (const credit of invoiceRecords(s, 'invoiceCredits')) {
    const invoice = invoices.get(credit.invoiceId);
    if (invoice && credit.status === 'authorized' && authorizedByCutoff(credit.authorizedAt) && inPeriod(credit.date)) {
      groupFor(invoice).creditSubtotal += amount(credit.subtotal);
    }
  }
  const rows = [...groups.values()]
    .sort((a, b) => a.salesRepName.localeCompare(b.salesRepName) || a.currency.localeCompare(b.currency) || (a.salesRepId ?? '').localeCompare(b.salesRepId ?? ''))
    .map(({ invoiceSubtotal, creditSubtotal, ...group }) => ({
      ...group, invoiceSubtotal: money(invoiceSubtotal), creditSubtotal: money(creditSubtotal), netSales: money(invoiceSubtotal - creditSubtotal),
    }));
  return { basis, rows };
}

export function reports(s: State, params: URLSearchParams, now = new Date().toISOString()) {
  const today = now.slice(0, 10), asOf = date(params.get('asOf') || today, 'as-of');
  const from = date(params.get('from') || asOf.slice(0, 7) + '-01', 'start');
  const to = date(params.get('to') || asOf, 'end');
  if (from > to || to > asOf || asOf > today) fail('REPORT_DATE', 'Use a start date before the end date, and an end date on or before the as-of date.');
  const rawDays = params.get('days') || String(s.slowStockPolicies[0]?.deadDays ?? 180);
  if (!/^\d{1,5}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > 36500) fail('REPORT_DAYS', 'Use a whole number of days between 1 and 36500.');
  const days = Number(rawDays), end = asOf + 'T23:59:59.999Z';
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
    netInvoicedSalesByRep: netInvoicedSalesByRep(s, params, from, to, asOf),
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
