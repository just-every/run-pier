import { repDefaults } from './customers';
import { creditHold, isCreditHeld } from './customers/credit';
import { canReviewReroute, customerAllowsSplit, route, sourceKey, routingFrontier, warehouses } from './routing';
import { confirmKept, convertHold, keepHeldWarehouses } from './checkout-hold-records';
import { quoteLines, quoteTerms, currentQuote, isoDay } from './sales-quotes';
import { requireQuoteApproval } from './quote-approval';
import { reserveTracked } from './trace';
import { policyFor, sortTraceReservations } from './trace-core';
import { kitDefinition, reserveKit, reservedKits, dispatchKit } from './kits';
import {
  decimal,
  format,
  get,
  id,
  item,
  fresh,
  nextReference,
  row,
  text,
  fail,
  requireRole,
  min,
  available,
  move,
  Problem,
  type Context,
  type Row,
} from "./model";
import { orderPrice, priceUnpricedLines, retainUsdTotal, salesCurrency, UNPRICED } from "./pricing";
import { isExchangeCommand, outsideSale, outsideSaleCommands, recordOutsideSale, shopOf } from "./outside-sales";
import { codeOwners } from "./catalogue-fields";
import { amount, money, toCents } from "./money";
import { recordChannelPayment } from "./channel-payment";
import { estimateTax, salesCharges } from "./tax-rules";
import { pricesVisible } from "./role-visibility";

function retainOrderTax(c: Context, order: Row) {
  const lines = order.lines.map((line: Row) => ({
    ...line,
    amount: line.lineTotal == null ? null : money(toCents(amount(line.lineTotal))),
  }));
  const charges = order.charges ?? [];
  const warehouse = order.routing.reserveWarehouses.length > 1 ? null : order.warehouse;
  const tax = estimateTax(c, order.customerId, order.shipTo, warehouse, lines, charges);
  const subtotal = lines.some((line: Row) => line.amount === null) ? null
    : [...lines, ...charges].reduce((sum: bigint, line: Row) => sum + amount(line.amount), 0n);
  order.tax = {
    ...tax,
    subtotal: subtotal === null ? null : money(subtotal),
    estimatedTotal: subtotal === null || tax.amount === null ? null : money(subtotal + amount(tax.amount)),
  };
}

function orderTaxView(tax: any, includeLines: boolean) {
  if (!tax) return undefined;
  const { status, source, amount, rate, providerCommit } = tax;
  if (!includeLines || tax.estimatedTotal === undefined) return { status, source, amount, rate, providerCommit };
  return {
    status, source, amount, rate, providerCommit,
    destination: tax.destination, basis: tax.basis, originState: tax.originState,
    originWarehouse: tax.originWarehouse,
    table: tax.table && { state: tax.table.state, version: tax.table.version },
    rateTable: tax.rateTable && { version: tax.rateTable.version },
    lines: tax.lines.map(({ product, ...line }: any) => line),
    subtotal: tax.subtotal, estimatedTotal: tax.estimatedTotal,
  };
}

export function routeOrder(c:Context,o:Row,p:any,override?:Row) {
  const decision:any=route(c.s,sourceKey(p),p.shipTo,p.channelLocation,p.warehouse,override);
  o.shipTo=p.shipTo??null;o.channelLocation=p.channelLocation??null;o.routing=decision;
  o.warehouse=decision.eligible[0]??null;
  const split=decision.shortage==='split'&&customerAllowsSplit(c.s,o);
  if(decision.shortage==='next'||decision.shortage==='split'&&!split){
    const full=decision.eligible.find((w:string)=>{
      const trial:Context={...c,s:structuredClone(c.s)};
      trial.s.reservations=trial.s.reservations.filter(r=>r.orderId!==o.id);
      trial.s.traceReservations=trial.s.traceReservations.filter(t=>trial.s.reservations.some(r=>r.id===t.reservationId));
      const copy:Row={...structuredClone(o),warehouse:w,routing:undefined,creditHold:undefined};
      try{reserve(trial,copy);}catch(error){if((error as any).code==='KIT_SHORTAGE')return false;throw error;}
      return copy.lines.every((l:any)=>(l.kit?reservedKits(trial.s,l):trial.s.reservations.filter(r=>r.orderLineId===l.id).reduce((n,r)=>n+BigInt(r.quantity),0n))>=decimal(l.quantity)-decimal(l.dispatched)-decimal(l.cancelled));
    });
    o.warehouse=full??o.warehouse;
  }
  decision.reserveWarehouses=split?decision.eligible:o.warehouse?[o.warehouse]:[];
  decision.selectedWarehouse=o.warehouse;decision.split=split;
}
/** An order still waiting for a warehouse takes the only one there is, or the one named now. A routing rule keeps the choice. */
function chooseWarehouse(c: Context, o: Row, named: unknown) {
  if (named !== undefined && !warehouses(c.s).has(String(named))) fail('WAREHOUSE', 'Choose an existing warehouse.');
  if (o.routing?.status === 'waiting') {
    routeOrder(c, o, { routingSource: o.routing.source, shipTo: o.shipTo, channelLocation: o.channelLocation, warehouse: named });
    if (o.warehouse && o.tax?.estimatedTotal !== undefined) retainOrderTax(c, o);
    for (const incoming of c.s.channelOrders.filter(row => row.orderId === o.id)) incoming.problem = o.routing.status === 'waiting' ? o.routing.reason : null;
  }
  if (named !== undefined && o.warehouse !== named) fail('ORDER_WAREHOUSE', o.warehouse
    ? `${o.reference} ships from ${o.warehouse}. Nothing was changed. The owner reroutes it in Sales orders.`
    : !o.routing ? `${o.reference} was moved in without a warehouse and takes its goods from wherever they stand. Nothing was changed. Reserve it without naming a warehouse.`
    : `The owner's routing rule chooses the warehouse for ${o.reference}, and it has none for this order. Nothing was changed. The owner corrects the rule or the address in Sales orders.`);
}
/** What is still to be picked for this order leaves the pick lists, so the rest of its wave goes on. The closed tasks stay as history and take no scan. */
function closePicks(c: Context, o: Row, status: 'rerouted' | 'revised' | 'cancelled') {
  for (const wave of c.s.waves.filter(w => w.lines.some((l: any) => l.orderId === o.id && (status !== 'cancelled' || l.status === 'open')))) {
    for (const line of wave.lines.filter((l: any) => l.orderId === o.id && l.status === 'open')) { line.status = status; line[`${status}At`] = c.now; }
    if (wave.lines.every((l: any) => l.status !== 'open')) wave.status = wave.lines.some((l: any) => l.status === 'picked') ? 'picked' : 'cancelled';
    wave.version++;
  }
}
/** A connected shop releases only an order it entered itself, and only while nothing on it has left. */
function shopMayCancel(c: Context, o: Row) {
  if (o.routing?.source !== `channel:${c.backgroundPolicy!.id}`) throw new Problem('STALL_KEY', 'This order was not entered by this shop. Cancel it in Pier.', null, 403);
  if (o.lines.some((l: any) => decimal(l.dispatched) > 0n)) fail('ALREADY_SENT', `Goods on ${o.reference} have already left. Nothing was cancelled. A person in Pier cancels what is still waiting and records what comes back.`);
  if (o.cancelReason) fail('NOTHING_TO_CANCEL', `${o.reference} is already cancelled and holds no stock. Nothing was changed.`);
}
export function reserve(c: Context, o: Row) {
  if (isCreditHeld(o)) { o.version++; return o; }
  if(o.fulfilment==='dropship'){o.version++;return o;}
  if(o.routing){
    if(o.routing.status==='waiting'){o.version++;return o;}
    for(const warehouse of o.routing.reserveWarehouses){reserve(c,{...o,warehouse,routing:undefined});}
    o.version++;return o;
  }
  for (const l of o.lines) {
    if (l.kit) { reserveKit(c, o, l); continue; }
    let need =
      decimal(l.quantity) -
      decimal(l.dispatched) -
      decimal(l.cancelled) -
      c.s.reservations
        .filter((r) => r.orderLineId === l.id)
        .reduce((n, r) => n + BigInt(r.quantity), 0n);
    if(policyFor(c.s,l.itemId)){reserveTracked(c,o.id,l.id,l.itemId,o.warehouse,need);continue;}
    for (const loc of c.s.locations.filter((l) => l.kind === "bin" && (!o.warehouse || l.warehouse === o.warehouse))) {
      const q = min(need, available(c.s, l.itemId, loc.id));
      if (q > 0n) {
        c.s.reservations.push({
          id: id(),
          orderId: o.id,
          orderLineId: l.id,
          itemId: l.itemId,
          locationId: loc.id,
          quantity: q.toString(),
        });
        need -= q;
      }
    }
  }
  o.version++;
  return o;
}
export function orderView(c: Context, o: Row, privateCommercial=c.actor.role==='owner') {
  return {
    ...o,
    creditHeld: isCreditHeld(o),
    ...(privateCommercial?{}:{salesRepId:undefined,salesRep:undefined,repHistory:undefined,creditClearance:undefined,creditHold:undefined,creditOverride:undefined,rateReview:undefined,quoteApproval:undefined,quoteHistory:undefined,tax:orderTaxView(o.tax, pricesVisible(c.actor))}),
    lines: o.lines.map((l: any) => {
      const q = l.kit ? reservedKits(c.s, l) : c.s.reservations
        .filter((r) => r.orderLineId === l.id)
        .reduce((n, r) => n + BigInt(r.quantity), 0n);
      return {
        ...l,
        reserved: format(q),
        backorder: format(
          decimal(l.quantity) -
            decimal(l.dispatched) -
            decimal(l.cancelled) -
            q,
        ),
      };
    }),
  };
}
export function orders(c: Context, type: string, p: any, source?: 'pack' | 'customer-file'): Row | undefined {
  if (
    ![
      "routing.preview",
      "order.reroute",
      "order.route",
      "order.shipTo",
      "order.create",
      "quote.create",
      "quote.accept",
      "quote.revise",
      "order.channelPayment",
      "order.outsideAmounts",
      "order.outsideRefund",
      "order.reserve",
      "order.overrideCreditHold",
      "order.price",
      "order.refreshTax",
      "order.cancel",
      "dispatch.create",
      "return.create",
      "return.approve",
      "return.restock",
    ].includes(type)
  )
    return;
  requireRole(c, (type.startsWith("order.") || type.startsWith("quote.") || type.startsWith("routing.")) ? ["operator"] : ["warehouse"]);
  if(type==='routing.preview'){
    requireRole(c,[]);const rule=get(c.s,'routingRules',p.ruleId);fresh(rule,p.version);
    if(rule.activeAt)fail('ROUTING_STATE','Prepare a new rule revision to dry-run.');
    const cutoff=new Date(Date.parse(c.now)-30*86400000).toISOString();
    const orders=c.s.orders.filter(o=>o.createdAt>=cutoff&&o.createdAt<=c.now&&(o.routing?.source??(o.channelId?`channel:${o.channelId}`:o.ediPartnerId?`edi:${o.ediPartnerId}`:'manual'))===rule.source).map(o=>{
      const trial:Context={...c,s:structuredClone(c.s)};trial.s.reservations=trial.s.reservations.filter(r=>r.orderId!==o.id);
      const copy=structuredClone(o);routeOrder(trial,copy,{routingSource:rule.source,shipTo:o.shipTo,channelLocation:o.channelLocation},rule);
      return {orderId:o.id,reference:o.reference,before:o.warehouse,after:copy.warehouse,eligible:copy.routing.eligible,changed:o.warehouse!==copy.warehouse};
    });
    rule.dryRun={from:cutoff,to:c.now,orders,frontier:routingFrontier(c.s),actorId:c.actor.id};rule.version++;return rule;
  }
  if(type==='order.reroute'||type==='order.shipTo'||type==='order.route'){
    requireRole(c,[]);
    const o=get(c.s,'orders',p.orderId);fresh(o,p.version);
    if(!canReviewReroute(c.s,o))fail('ORDER_PICKED','Only an unpicked, unshipped order can be rerouted.');
    const before={warehouse:o.warehouse,routing:structuredClone(o.routing??null),shipTo:o.shipTo??null};
    if(type==='order.shipTo'&&o.documentType==='quote'){
      const revised=orders(c,'quote.revise',{orderId:o.id,version:o.version,reason:text(p.reason),shipTo:p.shipTo,validUntil:o.validUntil,discountPercent:o.discountPercent,lines:o.lines.map((l:any)=>({itemId:l.itemId,quantity:l.quantity,...(l.priceSnapshot?.source==='priceList'?{}:{price:l.listPrice??l.price})}))})!;
      o.routingHistory=[...(o.routingHistory??[]),{before,after:{warehouse:o.warehouse,shipTo:o.shipTo,routing:structuredClone(o.routing)},reason:text(p.reason),actorId:c.actor.id,at:c.now}];return revised;
    }

    c.s.reservations=c.s.reservations.filter(r=>r.orderId!==o.id);c.s.traceReservations=c.s.traceReservations.filter(t=>c.s.reservations.some(r=>r.id===t.reservationId));
    closePicks(c,o,'rerouted');
    if(type==='order.shipTo'||type==='order.route')routeOrder(c,o,{routingSource:o.routing?.source??'manual',shipTo:type==='order.shipTo'?p.shipTo:o.shipTo,channelLocation:o.channelLocation,warehouse:o.routing?.ruleId?undefined:o.warehouse});
    else{
      const eligible=o.routing?.eligible??[o.warehouse];if(!eligible.includes(p.warehouse))fail('ROUTING_INELIGIBLE','Choose a warehouse on this order’s retained eligibility list.');
      o.warehouse=p.warehouse;o.routing={...o.routing,eligible,status:'routed',selectedWarehouse:p.warehouse,reserveWarehouses:[p.warehouse],manualOverride:true};
    }
    o.routingHistory=[...(o.routingHistory??[]),{before,after:{warehouse:o.warehouse,shipTo:o.shipTo,routing:structuredClone(o.routing)},reason:text(p.reason),actorId:c.actor.id,at:c.now}];
    if (o.tax?.estimatedTotal !== undefined &&
        (type === 'order.shipTo' || before.warehouse !== o.warehouse ||
          before.routing?.reserveWarehouses?.length !== o.routing.reserveWarehouses.length)) {
      retainOrderTax(c, o);
    }
    reserve(c,o);for(const incoming of c.s.channelOrders.filter(row=>row.orderId===o.id))incoming.problem=o.routing.status==='waiting'?o.routing.reason:null;return orderView(c,o);
  }
  if (type === 'quote.revise') {
    const q=get(c.s,'orders',p.orderId);fresh(q,p.version);
    if(q.currency==='CAD')requireRole(c,[]);
    if(q.documentType!=='quote'||q.lines.some((l:any)=>decimal(l.dispatched)>0n)||c.s.waves.some(w=>w.lines.some((l:any)=>l.orderId===q.id&&decimal(l.picked)>0n)))fail('QUOTE_STATE','Only unpicked, unshipped quote-derived demand can be revised.');
    const reason=text(p.reason,'Quote revision reason');
    const {quoteHistory:priorHistory,...priorVersion}=structuredClone(q);
    q.quoteHistory=[...(priorHistory??[]),{...priorVersion,approval:priorVersion.quoteApproval,reason,at:c.now}];
    const currency = p.currency ?? q.currency ?? 'USD';
    const terms = { currency, usdRate: currency === (q.currency ?? 'USD') ? q.usdRate ?? '1' : undefined, freight: q.charges?.find((r:any)=>r.kind==='freight')?.amount, handling: q.charges?.find((r:any)=>r.kind==='handling')?.amount, ...p, customerId:q.customerId };
    q.lines=quoteLines(c,terms);
    q.shipTo=p.shipTo??null;
    c.s.reservations=c.s.reservations.filter(r=>r.orderId!==q.id);c.s.traceReservations=c.s.traceReservations.filter(t=>c.s.reservations.some(r=>r.id===t.reservationId));
    closePicks(c,q,'revised');
    routeOrder(c,q,{routingSource:q.routing?.source??'manual',shipTo:q.shipTo,channelLocation:q.channelLocation,warehouse:q.routing?.ruleId?undefined:q.warehouse});
    Object.assign(q,quoteTerms(c,{...terms,warehouse:q.routing?.reserveWarehouses?.length>1?null:q.warehouse},q.lines));
    if (priorVersion.acceptedAt || priorVersion.creditHold) {
      delete q.creditOverride;
      q.creditHold = creditHold(c, get(c.s, 'parties', q.customerId), q);
    }
    reserve(c,q);return orderView(c,q);
  }
  if (type === 'quote.create') {
    if(p.currency !== undefined && !['USD','CAD'].includes(p.currency)) fail('CURRENCY','Quotes support USD and owner-reviewed CAD.');
    if(p.warehouse && !c.s.locations.some(l=>l.kind==='bin'&&l.warehouse===p.warehouse)) fail('WAREHOUSE','Choose an existing warehouse.');
    const lines=quoteLines(c,p);
    const quote=row(c,'orders',{reference:nextReference(c.s.orders,'SO'),customerId:p.customerId,...repDefaults(c.s,p.customerId),warehouse:p.warehouse||null,promiseDate:p.promiseDate||null,...(p.customerPO?{customerPO:text(p.customerPO,'Customer PO')}:{}),channel:'manual',currency:p.currency??'USD',documentType:'quote',lines});
    routeOrder(c,quote,{...p,routingSource:p.routingSource??'manual'});Object.assign(quote,quoteTerms(c,{...p,warehouse:quote.routing?.reserveWarehouses?.length>1?null:quote.warehouse},lines));reserve(c,quote);
    return orderView(c,quote);
  }
  if (type === 'quote.accept') {
    const quote = get(c.s, 'orders', p.orderId);
    if(quote.currency==='CAD')requireRole(c,[]);
    if(quote.acceptedAt) return orderView(c,quote);
    fresh(quote, p.version);currentQuote(c,quote);
    // Acceptance binds the exact human-reviewed commercial version.
    requireQuoteApproval(c, quote);
    if (quote.documentType !== 'quote' || quote.acceptedAt) fail('QUOTE_STATE', 'Choose an open quote.');
    const hold = quote.creditOverride ? null : creditHold(c, get(c.s, 'parties', quote.customerId), quote);
    if (hold) {
      quote.creditHold = hold;
      c.s.reservations = c.s.reservations.filter(r => r.orderId !== quote.id);
      c.s.traceReservations = c.s.traceReservations.filter(t => c.s.reservations.some(r => r.id === t.reservationId));
    }
    quote.acceptedAt = c.now; quote.acceptedBy = c.actor.id;quote.acceptanceHistory=[...(quote.acceptanceHistory??[]),{actorId:c.actor.id,at:c.now,version:quote.version,total:quote.total,currency:quote.currency,usdRate:quote.usdRate??'1',usdTotal:quote.usdTotal??quote.total}]; quote.version++;
    return orderView(c, quote);
  }
  if (type === "order.channelPayment") {
    const order = get(c.s, 'orders', p.orderId);
    recordChannelPayment(c, order, p.payment);
    return orderView(c, order);
  }
  const told = outsideSaleCommands(c, type, p);
  if (told) return orderView(c, told);
  if (type === "order.create") {
    const customer = get(c.s, "parties", p.customerId);
    if (customer.kind !== "customer")
      fail("CUSTOMER", "Choose a customer.");
    if (!Array.isArray(p.lines) || !p.lines.length)
      fail("LINES", "Add at least one order line.");
    const outside = outsideSale(c, p);
    if (outside?.entered) return orderView(c, outside.entered);
    const byShop = Boolean(shopOf(c));
    const { currency, usdRate } = salesCurrency(c, p.currency, "Sales orders");
    const lines = p.lines.map((l: any) => {
      const i = item(c.s, l.itemId),
        quantity = decimal(l.quantity, true);
      return {
        id: id(),
        itemId: i.id,
        ...(l.commercialQuantity ? {commercialQuantity:l.commercialQuantity,commercialUnit:l.commercialUnit,packSize:l.packSize,unit:l.unit} : {}),
        quantity: format(quantity),
        dispatched: "0",
        cancelled: "0",
        // A shop names each US dollar price itself. It leaves one out when nobody told it the amount, or when
        // the buyer paid in another currency. The list price would be wrong in both cases.
        ...(byShop && (l.price ?? null) === null ? UNPRICED : orderPrice(c, p.customerId, i.id, quantity, l.price, currency, !p.nativeCutover)),
        ...(kitDefinition(c.s, i.id) ? { kit: structuredClone(kitDefinition(c.s, i.id)) } : {}),
      };
    });
    if (p.warehouse && !c.s.locations.some(l => l.kind === "bin" && l.warehouse === p.warehouse)) fail("WAREHOUSE", "Choose an existing warehouse.");
    const priced = lines.every((l: any) => l.price !== null);
    const o = row(c, "orders", {
      reference: nextReference(c.s.orders, "SO"),
      customerId: p.customerId,
      ...repDefaults(c.s, p.customerId),
      warehouse: p.warehouse ? text(p.warehouse, "Warehouse") : null,
      promiseDate: p.promiseDate ?? null,
      ...(p.requestedDate ? { requestedDate: isoDay(p.requestedDate, 'Requested date') } : {}),
      ...(p.customerPO ? { customerPO: text(p.customerPO, 'Customer PO') } : {}),
      channel: text(p.channel ?? "manual", "Order channel"),
      currency,
      ...(currency === "USD" ? {} : { usdRate }),
      pricingStatus: priced ? "priced" : "unpriced",
      total: priced
        ? money(
            lines.reduce(
              (sum: bigint, l: any) =>
                sum + decimal(l.quantity) * decimal(l.price),
              0n,
            ),
          )
        : null,
      lines,
    });
    retainUsdTotal(o);
    if (outside) recordOutsideSale(c, o, outside, p.currency !== undefined);
    recordChannelPayment(c, o, p.channelPayment);
    if (isExchangeCommand(c.commandId) && shopOf(c)) o.exchange = true;
    let checkout: Row | undefined;
    if(p.fulfilment==='dropship'){o.fulfilment='dropship';o.routing={source:'dropship',mode:'supplier-direct',status:'direct',eligible:[],reserveWarehouses:[]};}
    else if(p.nativeCutover===true)o.allocationOrigin='reviewed-native-cutover';
    else {
      if (p.holdId !== undefined) checkout = convertHold(c, o, p.holdId);
      routeOrder(c,o,p);
      if (checkout) keepHeldWarehouses(o, checkout);
    }
    if (o.routing?.source === 'manual' && source !== 'customer-file') {
      o.charges = salesCharges(p, 'ORDER_CHARGES');
      retainOrderTax(c, o);
    }
    if (!p.channelId && !p.ediPartnerId && !p.nativeCutover && !o.fulfilment) {
      const hold = creditHold(c, customer, o);
      if (hold) o.creditHold = hold;
    }
    reserve(c, o);
    if (checkout) confirmKept(o, checkout, orderView(c, o).lines);
    return orderView(c, o);
  }
  if (type === "order.overrideCreditHold") {
    requireRole(c, []);
    const o = get(c.s, "orders", p.orderId);
    fresh(o, p.version);
    if (!isCreditHeld(o)) fail("CREDIT_HOLD_STATE", "Choose an order with an active credit hold.");
    o.creditOverride = { reason: text(p.reason, "Credit override reason"), actorId: c.actor.id, at: c.now, version: o.version };
    reserve(c, o);
    return orderView(c, o);
  }
  if (type === "order.price") {
    const o = get(c.s, "orders", p.orderId);
    fresh(o, p.version);
    if (!Array.isArray(p.lines) || !p.lines.length)
      fail("LINES", "Enter a unit price for each unpriced line.");
    if (!p.lines.some((x: any) => o.lines.some((l: any) => l.id === x.orderLineId && l.price === null)))
      fail("PRICED", "Every line of this order already has a price. Saved prices do not change.");
    if (o.outsideSale?.amounts) fail("SALE_AMOUNT_TOLD", `The shop has said what was paid for ${o.reference}, in ${o.outsideSale.amounts.currency}. Pier keeps that amount and does not convert it.`);
    if (o.outsideSale) o.currency ??= "USD";
    priceUnpricedLines(c, o, p.lines, "reviewed");
    if (o.tax?.estimatedTotal !== undefined) retainOrderTax(c, o);
    return orderView(c, o);
  }
  if (type === "order.refreshTax") {
    const order = get(c.s, "orders", p.orderId);
    fresh(order, p.version);
    if (order.tax?.estimatedTotal !== null || order.cancelReason || order.privacyErasedAt)
      fail("ORDER_TAX", "Choose a current manual order with tax pending.");
    retainOrderTax(c, order);
    order.version++;
    return orderView(c, order);
  }
  if (type === "order.reserve") {
    const o = get(c.s, "orders", p.orderId);
    if (isCreditHeld(o)) fail("CREDIT_HOLD", "An owner must review this order’s credit hold before stock can be reserved.");
    chooseWarehouse(c, o, p.warehouse);
    reserve(c, o);
    return orderView(c, o);
  }
  if (type === "order.cancel") {
    const o = get(c.s, "orders", p.orderId);
    if(o.fulfilment==='dropship')fail('DROPSHIP','Cancel through the linked dropship with supplier confirmation.');
    if (c.backgroundPolicy?.collection === 'channels') shopMayCancel(c, o);
    o.cancelReason = text(p.reason);
    o.cancelledAt ??= c.now;
    for (const l of o.lines)
      l.cancelled = format(decimal(l.quantity) - decimal(l.dispatched));
    c.s.reservations = c.s.reservations.filter((r) => r.orderId !== o.id);
    closePicks(c, o, 'cancelled');
    o.version++;
    return orderView(c, o);
  }
  if (type === "dispatch.create") {
    const o = get(c.s, "orders", p.orderId);
    if (source !== 'pack' && c.s.packs.some(pack => pack.orderId === o.id && pack.status === 'packed' && (pack.palletManifest || pack.palletFreight) &&
      (!p.warehouse || get(c.s, 'waves', pack.waveId).warehouse === p.warehouse)))
      fail('FREIGHT_PICKUP', 'Confirm pallet pickup in Shipping to dispatch this order from the freight warehouse.');
    if (isCreditHeld(o)) fail("CREDIT_HOLD", "An owner must review this order’s credit hold before it can be dispatched.");
    if(o.fulfilment==='dropship')fail('DROPSHIP','Record a direct supplier shipment on the linked dropship.');
    if (o.documentType === 'quote' && !o.acceptedAt) fail('QUOTE_STATE', 'Accept this quote before dispatching it.');
    const reservationWarehouses=[...new Set(c.s.reservations.filter(r=>r.orderId===o.id).map(r=>get(c.s,'locations',r.locationId).warehouse))];
    if(o.routing && reservationWarehouses.length>1 && !p.warehouse) fail('SHIPMENT_WAREHOUSE','Choose one reserved warehouse per shipment.');
    const shipmentWarehouse=p.warehouse??(reservationWarehouses.length===1?reservationWarehouses[0]:null);
    if(p.warehouse && !reservationWarehouses.includes(p.warehouse))fail('SHIPMENT_WAREHOUSE','This warehouse has no reservation for the order.');
    const shipmentCode = text(p.shipmentReference);
    const owners = codeOwners(c.s, shipmentCode);
    const shipment = row(c, "shipments", {
      orderId: o.id,
      barcode: `PIER-SHIP-${id()}`,
      warehouse:shipmentWarehouse,
      reference: text(p.shipmentReference),
      ...(p.trackingNumber === undefined ? {} : { tracking: [{ trackingCode: text(p.trackingNumber, "Tracking number") }] }),
      // A connected shop lets its owner decide whether buyers hear about parcels an agent recorded.
      ...(c.actor.agent ? { recordedBy: "agent" } : {}),
      lines: [],
    });
    if (codeOwners(c.s, shipment.barcode).some(owner => owner.id !== shipment.id)) fail('DUPLICATE', 'The allocated shipment barcode conflicts with an existing stock code. Retry this dispatch.');
    if (!Array.isArray(p.lines) || !p.lines.length)
      fail("LINES", "Add dispatch lines.");
    for (const x of p.lines) {
      const l = o.lines.find((l: any) => l.id === x.orderLineId);
      if (!l) fail("LINE", "Dispatch line must belong to this order.");
      let q = decimal(x.quantity, true);
      if (l.kit) {
        shipment.lines.push(dispatchKit(c, o, l, shipment, q,shipmentWarehouse??undefined));
        l.dispatched = format(decimal(l.dispatched) + q);
        continue;
      }
      const own = sortTraceReservations(c.s,c.s.reservations.filter((r) => r.orderLineId === l.id && (!shipmentWarehouse || get(c.s,'locations',r.locationId).warehouse===shipmentWarehouse)));
      if (own.reduce((n, r) => n + BigInt(r.quantity), 0n) < q)
        fail(
          "RESERVATION",
          "Dispatch requires this order’s active reservation.",
        );
      const links = [];
      for (const r of own) {
        const take = min(q, BigInt(r.quantity));
        if (take === 0n) continue;
        r.quantity = (BigInt(r.quantity) - take).toString();
        const movement=move(c, {
          itemId: l.itemId,
          locationId: r.locationId,
          status: "sellable",
          quantity: (-take).toString(),
          reason: "Dispatch " + shipment.reference,
          documentId: shipment.id,
        });
        links.push({
          movementId: movement.id,
          reservationId: r.id,
          locationId: r.locationId,
          quantity: format(take),
        });
        q -= take;
      }
      shipment.lines.push({
        id: id(),
        orderLineId: l.id,
        itemId: l.itemId,
        quantity: format(decimal(x.quantity)),
        reservations: links,
      });
      l.dispatched = format(decimal(l.dispatched) + decimal(x.quantity));
    }
    if (owners.some(owner => owner.kind !== 'shipment')) fail('DUPLICATE', `Shipment code ${shipmentCode} already belongs to ${owners.map(o => `${o.kind} ${o.name}`).join(', ')}.`, { owners });
    c.s.reservations = c.s.reservations.filter((r) => BigInt(r.quantity) > 0n);
    o.version++;
    return shipment;
  }
  if (type === "return.create") {
    return createReturn(c, p);
  }

  const r = get(c.s, "returns", p.returnId);
  if (r.version !== p.version) fail("STALE", "Return version changed.");
  if (r.status !== "quarantine")
    fail("RETURN_STATE", "Only quarantined returns may be reviewed.");
  if (type === "return.approve") {
    const remaining = decimal(r.quantity) - decimal(r.restocked ?? "0");
    const quantity = p.quantity === undefined ? remaining : decimal(p.quantity, true);
    if (quantity > remaining) fail("RETURN_QUANTITY", "Restock quantity exceeds the units still in quarantine.");
    r.approval = { actorId: c.actor.id, version: r.version, at: c.now, quantity: format(quantity) };
    return r;
  }
  if (!r.approval || r.approval.version !== r.version)
    fail("APPROVAL", "Review this exact return before restocking.");
  if (r.kit && r.inspection.some((part: any) => part.condition !== 'sellable')) fail('KIT_INSPECTION', 'A kit with a damaged component must stay quarantined. Inspect its components before restocking.');
  const remaining = decimal(r.quantity) - decimal(r.restocked ?? "0");
  const quantity = decimal(r.approval.quantity ?? format(remaining), true);
  if (quantity > remaining || (p.quantity === undefined ? remaining : decimal(p.quantity, true)) !== quantity)
    fail("RETURN_QUANTITY", "Restock only the exact quantity the inspector approved.");
  move(c, {
    itemId: r.itemId,
    locationId: r.locationId,
    status: "quarantine",
    quantity: (-quantity).toString(),
    reason: "Reviewed restock",
    documentId: r.id,
  });
  move(c, {
    itemId: r.itemId,
    locationId: r.locationId,
    status: "sellable",
    quantity: quantity.toString(),
    reason: "Reviewed restock",
    documentId: r.id,
  });
  r.restocked = format(decimal(r.restocked ?? "0") + quantity);
  r.restockReviews = [...(r.restockReviews ?? []), { ...r.approval, postedBy: c.actor.id, postedAt: c.now, quantity: format(quantity) }];
  r.approval = null;
  r.status = quantity === remaining ? "restocked" : "quarantine";
  r.version++;
  return r;
}

/** Physical intake shared by legacy returns and the scan bench; callers enforce authority. */
export function createReturn(c: Context, p: any): Row {
    const sh = get(c.s, "shipments", p.shipmentId),
      line = sh.lines.find((l: any) => l.id === p.shipmentLineId);
    if (!line) fail("LINE", "Return must reference an actual dispatch line.");
    const q = decimal(p.quantity, true),
      returned = c.s.returns
        .filter((r) => r.shipmentLineId === line.id)
        .reduce((n, r) => n + decimal(r.quantity), 0n);
    if (returned + q > decimal(line.quantity))
      fail("RETURN_LIMIT", "Cumulative return exceeds dispatched quantity.");
    if (get(c.s, "locations", p.locationId).kind !== "bin")
      fail("BIN", "Returns require a warehouse bin.");
    if (line.kit) {
      if (!Array.isArray(p.inspection) || p.inspection.length !== line.kit.components.length || line.kit.components.some((part: any) => !p.inspection.some((x: any) => x.itemId === part.itemId && ['sellable','damaged'].includes(x.condition) && typeof x.reason === 'string' && x.reason.trim()))) fail('KIT_INSPECTION', 'Inspect every component of the returned kit and record its condition and reason.');
    }
    const r = row(c, "returns", {
      shipmentId: sh.id,
      ...(p.trace ? { trace: structuredClone(p.trace) } : {}),
      ...(line.kit ? { kit: structuredClone(line.kit), inspection: structuredClone(p.inspection) } : {}),
      shipmentLineId: line.id,
      itemId: line.itemId,
      locationId: p.locationId,
      quantity: format(q),
      reason: text(p.reason),
      status: "quarantine",
    });
    move(c, {
      itemId: r.itemId,
      locationId: r.locationId,
      status: "quarantine",
      quantity: q.toString(),
      reason: r.reason,
      documentId: r.id,
    });
    return r;
}
