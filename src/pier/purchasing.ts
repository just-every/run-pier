import { assertPurchaseApproval } from './purchase-approval';
import { receiptConfirmation } from './supplier-performance';
import {
  decimal,
  format,
  get,
  id,
  item,
  nextReference,
  row,
  text,
  fresh,
  fail,
  requireRole,
  move,
  type Context,
  type Row,
} from "./model";
import { warehouse } from "./warehouse";
import { currencyCode, inUsd } from './import-currency';
import { money, extended } from './money';
import { landReceipt } from "./landed-cost";
function lines(c: Context, p: any) {
  if (!Array.isArray(p.lines) || !p.lines.length)
    fail("LINES", "Add purchase lines.");
  return p.lines.map((l: any) => {
    const i = item(c.s, l.itemId),
      terms = c.s.supplierItems.find(
        (t) => t.itemId === i.id && t.supplierId === p.supplierId,
      );
    const q = decimal(l.quantity, true);
    if (terms && q < decimal(terms.minimum))
      fail("MINIMUM", "Quantity is below supplier minimum.");
    return {
      id: id(),
      itemId: i.id,
      quantity: format(q),
      price: format(decimal(l.price)),
      received: "0",
      terms: terms ? structuredClone(terms) : null,
    };
  });
}
function approveTerms(c: Context, po: Row) {
  if (
    get(c.s, "parties", po.supplierId).version !== po.supplierSnapshot.version
  )
    fail("SUPPLIER_CHANGED", "Supplier changed. Revise and approve again.");
  for (const l of po.lines)
    if (
      l.terms &&
      get(c.s, "supplierItems", l.terms.id).version !== l.terms.version
    )
      fail(
        "TERMS_CHANGED",
        "Supplier terms changed. Revise the draft and review it again.",
      );
}
export function purchasing(c: Context, type: string, p: any): Row | undefined {
  if (
    ![
      "po.draft",
      "po.revise",
      "po.approve",
      "po.commit",
      "receipt.create",
      "receipt.reverse",
      "receipt.correct",
    ].includes(type)
  )
    return;
  requireRole(
    c,
    type === "po.draft" || type === "po.revise"
      ? ["buyer", "agent"]
      : type.startsWith("receipt.")
        ? ["warehouse"]
        : ["buyer"],
  );
  if (type === "po.draft" || type === "po.revise") {
    if (get(c.s, "parties", p.supplierId).kind !== "supplier")
      fail("SUPPLIER", "Choose a supplier.");
    for (const named of [p.currency, ...(Array.isArray(p.lines) ? p.lines.map((line: any) => line?.currency) : [])])
      if (named !== undefined && named !== "USD")
        fail("CURRENCY", "New purchase orders are priced in USD. Enter each unit price in USD at the rate you agreed, and leave the currency out; the receipt takes the supplier's own currency and the rate.");
    const d = {
      supplierId: p.supplierId,
      supplierSnapshot: structuredClone(get(c.s, "parties", p.supplierId)),
      promiseDate: text(p.promiseDate, "Promise date"),
      destinationWarehouse: p.destinationWarehouse ? text(p.destinationWarehouse) : null,
      freight: format(decimal(p.freight ?? "0")),
      duty: format(decimal(p.duty ?? "0")),
      tax: format(decimal(p.tax ?? "0")),
      reason: text(p.reason),
      lines: lines(c, p),
      status: "draft",
      approval: null,
      approvalEscalation: null,
    };
    const minimumValue = d.lines.reduce((highest: bigint, line: any) => { const value = decimal(line.terms?.minimumValue ?? '0'); return value > highest ? value : highest; }, 0n);
    const goodsValue = d.lines.reduce((sum: bigint, line: any) => sum + decimal(line.quantity) * decimal(line.price), 0n);
    Object.assign(d, { minimumOrderValue: format(minimumValue), minimumOrderValueUnmet: goodsValue < minimumValue * 1000000n });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.promiseDate) || Number.isNaN(Date.parse(d.promiseDate))) fail("DATE", "Use a valid promise date.");
    if (d.destinationWarehouse && !c.s.locations.some(l => l.kind === "bin" && l.warehouse === d.destinationWarehouse)) fail("WAREHOUSE", "Choose a receiving warehouse.");
    if (type === "po.draft")
      return row(c, "purchaseOrders", {
        reference: nextReference(c.s.purchaseOrders, "PO"),
        ...d,
      });
    const po = get(c.s, "purchaseOrders", p.poId);
    fresh(po, p.version);
    if(po.dropshipId)fail('DROPSHIP','Cancel and recreate the linked dropship to revise its exact demand and cost.');
    if (po.status === "committed")
      fail(
        "COMMITTED",
        "Committed purchase orders cannot be silently amended. Reverse unreceived commitment in a new reviewed document.",
      );
    Object.assign(po, d, { version: po.version + 1 });
    return po;
  }
  if (type === "po.approve" || type === "po.commit") {
    const po = get(c.s, "purchaseOrders", p.poId);
    fresh(po, p.version);
    if (po.status !== "draft")
      fail("PO_STATE", "Only a draft can be committed.");
    approveTerms(c, po);
    assertPurchaseApproval(c, po, type === "po.commit" ? po.approval?.actorId : c.actor.id);
    if (type === "po.approve") {
      po.approval = { actorId: c.actor.id, version: po.version, at: c.now };
      return po;
    }
    if (po.approval?.version !== po.version)
      fail(
        "APPROVAL",
        "Approve the exact supplier, quantity, price and promise date first.",
      );
    po.status = "committed";
    po.committedAt = c.now;
    po.version++;
    return po;
  }
  if (type === "receipt.create") {
    const sourceCurrency = currencyCode(p.currency ?? 'USD', 'Receipt');
    if (sourceCurrency !== 'USD' && !p.usdRate) fail('CURRENCY', 'Review and enter the receipt USD conversion rate before receiving foreign-currency goods.');
    const rate = sourceCurrency === 'USD' ? 1000000n : decimal(p.usdRate, true);
    if (!rate) fail('CONVERSION_RATE', 'The receipt USD conversion rate must be positive.');
    const po = get(c.s, "purchaseOrders", p.poId);
    if(po.dropshipId)fail('DROPSHIP','Direct-to-customer goods are confirmed on the dropship and cannot be received into Pier.');
    if (po.status !== "committed")
      fail("PO_STATE", "Receipts require a committed purchase order.");
    if (!Array.isArray(p.lines) || !p.lines.length)
      fail("LINES", "Add receipt lines.");
    const receipt = row(c, "receipts", {
      poId: po.id,
      supplierReference: text(p.supplierReference),
      supplierConfirmation: receiptConfirmation(po),
      sourceCurrency, usdRate: format(rate), rateRecordedBy: c.actor.id, rateRecordedAt: c.now,
      lines: [],
      status: "posted",
    });
    for (const x of p.lines) {
      const l = po.lines.find((l: any) => l.id === x.poLineId);
      if (!l) fail("LINE", "Receipt line must belong to this PO.");
      const q = decimal(x.quantity, true),
        sourceCost = format(decimal(x.cost)),
        cost = decimal(inUsd(sourceCost, rate));
      if (q + decimal(l.received) > decimal(l.quantity))
        fail("RECEIPT_LIMIT", "Receipt exceeds expected quantity.");
      if (get(c.s, "locations", x.locationId).kind !== "bin")
        fail("BIN", "Receive to a bin.");
      const m = move(c, {
        itemId: l.itemId,
        locationId: x.locationId,
        status: "sellable",
        quantity: q.toString(),
        reason: "PO receipt " + receipt.supplierReference,
        documentId: receipt.id,
      });
      receipt.lines.push({
        id: id(),
        poLineId: l.id,
        itemId: l.itemId,
        locationId: x.locationId,
        quantity: format(q),
        cost: format(cost),
        source: { cost: sourceCost, currency: sourceCurrency, usdRate: format(rate), total: money(extended(format(q), sourceCost)) },
        weight: item(c.s, l.itemId).weight ?? null,
        costTotal:
          ((q * cost) / 1000000000000n).toString() +
          "." +
          ((q * cost) % 1000000000000n).toString().padStart(12, "0"),
        costTotalScale: 12,
        movementId: m.id,
        ...(x.trace ? { trace: structuredClone(x.trace) } : {}),
      });
      l.received = format(decimal(l.received) + q);
    }
    po.version++;
    return landReceipt(receipt, p.landedCost);
  }
  const receipt = get(c.s, "receipts", p.receiptId);
  if (type === "receipt.correct") {
    const count = get(c.s, "counts", p.countId);
    fresh(count, p.version);
    if (!receipt.lines.some((l: any) => l.locationId === count.locationId))
      fail(
        "CORRECTION_BIN",
        "Choose a physical count of a bin on this receipt.",
      );
    count.sourceReceiptId = receipt.id;
    count.reason =
      text(p.reason) + "; physical-count correction of receipt " + receipt.id;
    const corrected = warehouse(c, "count.approve", {
      countId: count.id,
      version: count.version,
    })!;
    receipt.corrections ??= [];
    receipt.corrections.push({
      countId: count.id,
      actorId: c.actor.id,
      reason: p.reason,
      at: c.now,
    });
    receipt.version++;
    return corrected;
  }
  if (receipt.status !== "posted")
    fail("REVERSED", "Receipt is already reversed.");
  if (receipt.lateBills?.length) fail('DEPENDENCY', 'This receipt has approved late bills. Review their accounting and use a physical-count correction instead of reversing its history.');
  if (receipt.replacementFor || c.s.supplierReturns.some(r => r.receiptId === receipt.id))
    fail("DEPENDENCY", "Receipt has supplier-return history. Use a physical-count correction; do not reverse return or replacement history.");
  const activeReservations = new Set(c.s.reservations.map(reservation => reservation.id));
  if (c.s.backorderReleases.some(release => release.receiptBound && release.receiptId === receipt.id && release.status === 'released' &&
    release.orders.some((order: Row) => order.allocations.some((allocation: Row) => activeReservations.has(allocation.id)))))
    fail('DEPENDENCY', 'Receipt stock is reserved for backorders. Release the dependent reservations or use a physical-count correction.');
  const dependencies = c.s.movements.filter(
    (m) =>
      receipt.lines.some(
        (l: any) => l.itemId === m.itemId && l.locationId === m.locationId,
      ) &&
      m.documentId !== receipt.id &&
      m.sequence >
        Math.min(
          ...receipt.lines.map(
            (l: any) =>
              c.s.movements.find((m) => m.id === l.movementId)!.sequence,
          ),
        ) &&
      BigInt(m.quantity) < 0n,
  );
  if (dependencies.length)
    fail(
      "DEPENDENCY",
      "Receipt has downstream movements. Use a captured physical count and receipt.correct for an evidence-linked compensating adjustment. History cannot be erased.",
      dependencies,
    );
  for (const l of receipt.lines) {
    move(c, {
      itemId: l.itemId,
      locationId: l.locationId,
      status: "sellable",
      quantity: (-decimal(l.quantity)).toString(),
      reason: text(p.reason),
      documentId: receipt.id,
      reversalId: l.movementId,
    });
    const poLine = get(c.s, "purchaseOrders", receipt.poId).lines.find(
      (x: any) => x.id === l.poLineId,
    );
    poLine.received = format(decimal(poLine.received) - decimal(l.quantity));
  }
  receipt.status = "reversed";
  receipt.version++;
  get(c.s, "purchaseOrders", receipt.poId).version++;
  return receipt;
}
