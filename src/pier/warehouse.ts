import { transferSurplus } from './replenishment-transfers';
import { countRecountProblem, requiresCountCaseApproval } from './operational-exceptions';
import {
  decimal,
  format,
  get,
  row,
  text,
  fresh,
  fail,
  requireRole,
  move,
  balance,
  available,
  movementFrontier,
  positions,
  type Context,
  type Row,
  type State,
} from "./model";
import {
  sha256,
  canonicalJson,
} from "../modules/import-kit/src/provenance/identity";
const binMovements = (s: State, locationId: string) =>
  s.movements.filter((movement) => movement.locationId === locationId);
const binFrontier = (s: State, locationId: string) =>
  sha256(canonicalJson(binMovements(s, locationId)));
export const recountHold = (s: State, locationId: string) =>
  s.counts.find((count) => count.locationId === locationId && count.awaitingRecount);
const hasRecount = (s: State, count: Row) =>
  s.counts.some((newer) => newer.supersedes === count.id);
const countLineKey = (line: { itemId: string; status: string }) =>
  line.itemId + ":" + line.status;

export function requireOpenRecountBin(s: State, locationId: string) {
  const hold = recountHold(s, locationId);
  if (!hold) return;
  const bin = get(s, "locations", locationId);
  fail("BIN_AWAITING_RECOUNT", `Bin ${bin.name} is awaiting recount. Complete the recount in Counts before picking or moving stock here.`, { locationId, countId: hold.id });
}

export function enforceRecountHolds(c: Context, before: State, type: string, payload: any) {
  if (type === "transfer.send") requireOpenRecountBin(before, payload.toLocationId);
  for (const hold of before.counts.filter((count) => count.awaitingRecount)) {
    const { locationId } = hold;
    // Only the count that resolves this hold may post its reviewed adjustment.
    const resolvedBy = c.s.counts.find((count) => count.id === hold.id)?.resolvedByCountId;
    const movements = binMovements(c.s, locationId).filter((movement) =>
      movement.documentId !== resolvedBy || movement.commandId !== c.commandId);
    const previous = binMovements(before, locationId);
    if (canonicalJson(previous) !== canonicalJson(movements))
      requireOpenRecountBin(before, locationId);
  }
}

function resolveRecount(hold: Row, count: Row) {
  hold.awaitingRecount = false;
  hold.resolvedByCountId = count.id;
  hold.status = "recounted";
  hold.version++;
}

export function countReviewState(s: State, count: Row) {
  const stale = binFrontier(s, count.locationId) !== count.frontier;
  const hold = recountHold(s, count.locationId);
  return {
    stale,
    canApprove: count.status === "review" && !stale && !hasRecount(s, count) &&
      (!hold || count.recountOf === hold.id),
  };
}

export function countView(c: Context, count: Row) {
  const current = binMovements(c.s, count.locationId);
  return {
    ...count,
    ...countReviewState(c.s, count),
    recountProblem: countRecountProblem(c, count),
    interveningMovements: current.filter(
      (movement) => !count.movementIds.includes(movement.id),
    ),
    removedMovementIds: count.movementIds.filter(
      (id: string) => !current.some((movement) => movement.id === id),
    ),
  };
}
export function warehouse(c: Context, type: string, p: any): Row | undefined {
  if (
    ![
      "transfer.send",
      "transfer.receive",
      "transfer.promise",
      "count.capture",
      "count.record",
      "count.approve",
      "count.recount",
    ].includes(type)
  )
    return;
  requireRole(c, ["warehouse"]);
  if (type === 'transfer.promise') {
    const transfer = get(c.s, 'transfers', p.transferId); fresh(transfer, p.version);
    if (transfer.status !== 'transit') fail('TRANSFER_STATE', 'Only a transfer in transit can have an arrival promise.');
    const date = text(p.expectedDate, 'Arrival date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) fail('DATE', 'Use a valid UTC calendar arrival date.');
    transfer.expectedDate = date; transfer.promiseReason = text(p.reason); transfer.confirmedBy = c.actor.id; transfer.version++; return transfer;
  }
  if (type === "transfer.send") {
    const q = decimal(p.quantity, true);
    const from = get(c.s, "locations", p.fromLocationId),
      to = get(c.s, "locations", p.toLocationId),
      transit = get(c.s, "locations", p.transitLocationId);
    if (
      from.kind !== "bin" ||
      to.kind !== "bin" ||
      from.id === to.id ||
      transit.kind !== "transit"
    )
      fail(
        "TRANSFER",
        "Use different source/destination bins and a real transit location.",
      );
    if (p.replenishment === true) {
      if (p.stateVersion !== c.s.version) fail('STALE', 'Demand, stock or planning inputs changed. Compare transfers again.');
      if (q > transferSurplus(c, p.itemId, from.warehouse).quantity) fail('TRANSFER_REVIEW', 'The transfer would consume protected source demand or safety stock.');
      const date = text(p.expectedDate, 'Arrival date');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < c.now.slice(0, 10)) fail('DATE', 'Review a valid transfer arrival today or later.');
      decimal(p.transportCost);
    }
    if (available(c.s, p.itemId, from.id) < q)
      fail("AVAILABLE", "Transfer exceeds unreserved sellable stock.");
    const t = row(c, "transfers", {
      itemId: p.itemId,
      fromLocationId: from.id,
      toLocationId: to.id,
      transitLocationId: transit.id,
      quantity: format(q),
      received: "0",
      reason: text(p.reason),
      status: "transit",
      ...(p.replenishment === true ? { expectedDate: p.expectedDate, transportCost: format(decimal(p.transportCost)),
        planningVersion: p.stateVersion, reviewedBy: c.actor.id, reviewedAt: c.now } : {}),
    });
    move(c, {
      itemId: t.itemId,
      locationId: from.id,
      status: "sellable",
      quantity: (-q).toString(),
      reason: t.reason,
      documentId: t.id,
    });
    move(c, {
      itemId: t.itemId,
      locationId: transit.id,
      status: "transit",
      quantity: q.toString(),
      reason: t.reason,
      documentId: t.id,
    });
    return t;
  }
  if (type === "transfer.receive") {
    const t = get(c.s, "transfers", p.transferId);
    if (t.status !== "transit")
      fail("TRANSFER_STATE", "Transfer already received.");
    const remaining = decimal(t.quantity) - decimal(t.received ?? "0");
    if (p.version !== undefined || p.quantity !== undefined) fresh(t, p.version);
    const quantity = p.quantity === undefined ? remaining : decimal(p.quantity, true);
    if (quantity > remaining)
      fail("TRANSFER_QUANTITY", "Received quantity exceeds the stock still in transit.");
    move(c, {
      itemId: t.itemId,
      locationId: t.transitLocationId,
      status: "transit",
      quantity: (-quantity).toString(),
      reason: "Destination receipt",
      documentId: t.id,
    });
    move(c, {
      itemId: t.itemId,
      locationId: t.toLocationId,
      status: "sellable",
      quantity: quantity.toString(),
      reason: "Destination receipt",
      documentId: t.id,
    });
    t.received = format(decimal(t.received ?? "0") + quantity);
    t.receipts = [...(t.receipts ?? []), { quantity: format(quantity), actorId: c.actor.id, at: c.now, commandId: c.commandId }];
    t.status = quantity === remaining ? "received" : "transit";
    t.version++;
    return t;
  }
  if (type === "count.capture" || type === "count.recount") {
    const prior = type === "count.recount" ? get(c.s, "counts", p.countId) : undefined;
    if (prior) requireCurrentCount(c, prior);
    const locationId = prior ? prior.locationId : p.locationId;
    get(c.s, "locations", locationId);
    const hold = recountHold(c.s, locationId);
    if (hold && (!prior || (prior.id !== hold.id && prior.recountOf !== hold.id)))
      fail("COUNT_RECOUNT", "Use the latest count for this bin to capture a recount.", { countId: hold?.id });
    const lines = positions(c.s)
      .filter((x) => x.locationId === locationId)
      .map((x) => ({
        itemId: x.itemId,
        status: x.status,
        expected: x.quantity,
        quantity: x.quantity,
      }));
    // An unexpected position must be physically checked again, even when it
    // has no movement history from which to appear in the new snapshot.
    if (hold && prior) {
      for (const line of [...hold.lines, ...prior.lines]) {
        if (!lines.some((current) => countLineKey(current) === countLineKey(line)))
          lines.push({ itemId: line.itemId, status: line.status, expected: "0", quantity: "0" });
      }
    }
    return row(c, "counts", {
      locationId,
      frontier: binFrontier(c.s, locationId),
      frontierCount: binMovements(c.s, locationId).length,
      movementIds: binMovements(c.s, locationId).map((movement) => movement.id),
      lines,
      status: "captured",
      reason: "",
      supersedes: prior?.id ?? null,
      ...(hold ? { recountOf: hold.id } : {}),
    });
  }
  const count = get(c.s, "counts", p.countId);
  fresh(count, p.version);
  if (["posted", "matched", "recounted"].includes(count.status))
    fail("COUNT_STATE", "This count is already closed.");
  requireCurrentCount(c, count);
  const hold = recountHold(c.s, count.locationId);
  if (hold && count.recountOf !== hold.id)
    fail("COUNT_RECOUNT", "Use the bin’s active recount to record or approve quantities.", { countId: hold?.id });
  if (type === "count.record") {
    if (!Array.isArray(p.lines))
      fail("LINES", "Physical count lines are required.");
    const seen = new Set();
    const currentFrontier = binFrontier(c.s, count.locationId) === count.frontier;
    const bin = get(c.s, "locations", count.locationId);
    const capturedIds = new Set(count.movementIds);
    const captured = { ...c.s, movements: binMovements(c.s, bin.id).filter(movement => capturedIds.has(movement.id)) };
    const lines = p.lines.map((l: any) => {
      get(c.s, "items", l.itemId);
      const key = countLineKey(l);
      if (
        !["sellable", "quarantine", "transit"].includes(l.status) ||
        seen.has(key)
      )
        fail("COUNT_LINE", "Count positions must be unique with valid status.");
      seen.add(key);
      if ((bin.kind === "transit") !== (l.status === "transit"))
        fail("COUNT_LINE", "Position status must match location kind.");
      return {
        itemId: l.itemId,
        status: l.status,
        expected: count.lines.find((old: any) => countLineKey(old) === key)?.expected ??
          format(balance(captured, l.itemId, bin.id, l.status)),
        quantity: format(decimal(l.quantity)),
      };
    });
    if (hold && count.lines.some((line: any) => !seen.has(countLineKey(line))))
      fail("COUNT_LINES", "Record every position on the recount, including zero quantities.");
    if (hold && !currentFrontier)
      fail("COUNT_FRONTIER", "Movements changed this bin. Capture a fresh recount.");
    count.lines = lines;
    count.reason = text(p.reason);
    count.recordedAt = c.now;
    count.status = "review";
    count.version++;
    const variance = lines.some((line: any) => decimal(line.quantity) !== decimal(line.expected));
    if (hold && !variance && !requiresCountCaseApproval(c, hold.id)) {
      count.status = "matched";
      resolveRecount(hold, count);
    } else if (!hold && variance && bin.kind === "bin") {
      count.awaitingRecount = true;
    }
    return count;
  }
  if (count.status !== "review")
    fail("COUNT_STATE", "Record physical quantities and reason first.");
  const currentCount = countView(c, count);
  if (currentCount.stale)
    fail(
      "COUNT_FRONTIER",
      "Movements changed this bin. Recount before approving.",
      {
        movements: currentCount.interveningMovements,
        removedMovementIds: currentCount.removedMovementIds,
      },
    );
  if (currentCount.recountProblem) fail('COUNT_RECOUNT', currentCount.recountProblem);
  for (const l of count.lines) {
    const delta =
      decimal(l.quantity) - balance(c.s, l.itemId, count.locationId, l.status);
    if (delta)
      move(c, {
        itemId: l.itemId,
        locationId: count.locationId,
        status: l.status,
        quantity: delta.toString(),
        reason: count.reason,
        documentId: count.id,
        reversalId: count.sourceReceiptId
          ? (c.s.receipts
              .find((r) => r.id === count.sourceReceiptId)
              ?.lines.find(
                (r: any) =>
                  r.itemId === l.itemId && r.locationId === count.locationId,
              )?.movementId ?? null)
          : null,
      });
  }
  count.approval = { actorId: c.actor.id, version: count.version, at: c.now };
  count.ledgerFrontier = movementFrontier(c.s);
  count.ledgerVersion = c.s.version;
  count.status = "posted";
  count.version++;
  if (hold) resolveRecount(hold, count);
  return count;
}

function requireCurrentCount(c: Context, count: Row) {
  if (hasRecount(c.s, count))
    fail("COUNT_STATE", "This count was replaced. Open its linked recount.");
}
