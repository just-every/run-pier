import { available, decimal, format, get, fresh, id, min, row, text, fail, requireRole, type Context, type Row, type State } from './model';
import { canonicalJson, sha256 } from './import-kit';
import { reserve } from './orders';
import { frozenBins } from './stocktakes';
import { policyFor } from './trace-core';

const defaultPriority = ['promiseDate', 'customerPriority', 'orderDate'];
export function priorityFields(c: Context): string[] { return c.s.backorderPolicies[0]?.priority ?? defaultPriority; }
export function prioritizedOrders(c: Context) {
  const value = (o: Row, field: string): string | number => field === 'promiseDate' ? o.promiseDate || '9999-12-31' : field === 'customerPriority' ? -(c.s.parties.find(p => p.id === o.customerId)?.backorderPriority ?? 0) : o.createdAt;
  return c.s.orders.filter(o => o.fulfilment !== 'dropship').sort((a, b) => {
    for (const field of priorityFields(c)) { const x = value(a, field), y = value(b, field); const difference = typeof x === 'number' ? x - Number(y) : x.localeCompare(String(y)); if (difference) return difference; }
    return a.id.localeCompare(b.id);
  });
}
const evidence = (c: Context) => sha256(canonicalJson({ movements: c.s.movements, reservations: c.s.reservations, orders: c.s.orders, purchases: c.s.purchaseOrders, transfers: c.s.transfers, policies: c.s.backorderPolicies, parties: c.s.parties, locations: c.s.locations, traces: c.s.traceIdentities, traceReservations: c.s.traceReservations, traceEvents: c.s.traceEvents, holds: c.s.channelHolds, replenishmentPolicies: c.s.replenishmentPolicies, kitDefinitions: c.s.kitDefinitions }));

export function receiptWarehouses(s: State, receipt: Row) {
  const locations = new Set(receipt.lines.map((line: any) => line.locationId));
  return [...new Set(s.locations.filter(bin => bin.kind === 'bin' && locations.has(bin.id)).map(bin => bin.warehouse))];
}

export function receiptAllocationPreview(c: Context, receipt: Row, warehouse: string) {
  const bins = new Set(c.s.locations.filter(bin => bin.kind === 'bin' && bin.warehouse === warehouse).map(bin => bin.id));
  const positions = new Map<string, { itemId: string; locationId: string; received: bigint; free: bigint }>();
  const positionKey = (itemId: string, locationId: string) => `${itemId}:${locationId}`;
  const items = new Set<string>();
  for (const line of receipt.lines) {
    if (!bins.has(line.locationId) || policyFor(c.s, line.itemId) || c.s.items.find(item => item.id === line.itemId)?.archived) continue;
    const key = positionKey(line.itemId, line.locationId);
    const position = positions.get(key) ?? { itemId: line.itemId, locationId: line.locationId, received: 0n, free: available(c.s, line.itemId, line.locationId) };
    position.received += decimal(line.quantity);
    positions.set(key, position);
    items.add(line.itemId);
  }
  for (const release of c.s.backorderReleases.filter(r => r.receiptId === receipt.id && r.warehouse === warehouse && r.status === 'released')) {
    for (const order of release.orders) for (const allocation of order.allocations) {
      const position = positions.get(positionKey(allocation.itemId, allocation.locationId));
      if (position) position.received -= BigInt(allocation.quantity);
    }
  }
  const priority = priorityFields(c);
  const candidates = prioritizedOrders(c).filter(order =>
    !(order.documentType === 'quote' && !order.acceptedAt) &&
    (order.routing?.reserveWarehouses ?? [order.warehouse]).includes(warehouse) &&
    order.lines.some((line: any) => !line.kit && items.has(line.itemId)));
  const orders = [];
  for (const order of candidates) {
    const allocations = [];
    for (const line of order.lines) {
      if (line.kit || !items.has(line.itemId)) continue;
      const reserved = c.s.reservations.filter(r => r.orderLineId === line.id).reduce((sum, r) => sum + BigInt(r.quantity), 0n);
      let need = decimal(line.quantity) - decimal(line.dispatched) - decimal(line.cancelled) - reserved;
      for (const position of positions.values()) {
        if (position.itemId !== line.itemId || need <= 0n) continue;
        const quantity = min(need, min(position.received, position.free));
        if (quantity <= 0n) continue;
        allocations.push({ orderId: order.id, orderLineId: line.id, itemId: line.itemId, locationId: position.locationId, quantity: quantity.toString() });
        position.received -= quantity;
        position.free -= quantity;
        need -= quantity;
      }
    }
    if (allocations.length) orders.push({ orderId: order.id, reference: order.reference, version: order.version, allocations });
  }
  const frozen = new Set(c.s.stocktakes.filter(take => take.frozen && take.status === 'open').flatMap(take => [...frozenBins(take, c.s)]));
  const problem = receipt.status !== 'posted' ? 'The receipt changed. Review the received stock.' :
    orders.some(order => order.allocations.some(allocation => frozen.has(allocation.locationId))) ? 'A stocktake freezes the planned bins. Review after the count.' : null;
  const fingerprint = sha256(canonicalJson({ receipt, priority, warehouse, orders, problem,
    movements: c.s.movements.filter(m => positions.has(positionKey(m.itemId, m.locationId))),
    reservations: c.s.reservations.filter(r => positions.has(positionKey(r.itemId, r.locationId))),
  }));
  return { priority, orders, fingerprint, problem };
}

export function applyBackorderRelease(c: Context, release: Row) {
  for (const planned of release.orders) {
    const order = get(c.s, 'orders', planned.orderId); fresh(order, planned.version);
    for (const allocation of planned.allocations) {
      allocation.id ??= id();
      c.s.reservations.push({ ...allocation });
    }
    order.version++;
  }
  return Object.assign(release, { status: 'released', releasedBy: c.actor.id, releasedAt: c.now, version: release.version + 1 });
}

export function releaseBackorders(c: Context, type: string, p: any): Row | undefined {
  if (!type.startsWith('backorder.')) return;
  requireRole(c, ['operator']);
  if (type === 'backorder.priority') {
    requireRole(c, ['owner']);
    if (!Array.isArray(p.priority) || p.priority.length !== 3 || new Set(p.priority).size !== 3 || p.priority.some((f: string) => !defaultPriority.includes(f))) fail('PRIORITY', 'Order promise date, customer priority and order date exactly once.');
    const old = c.s.backorderPolicies[0]; if (old) fresh(old, p.version); else if (p.version !== 0) fail('STALE', 'Reload the current priority rule.');
    const data = { priority: p.priority, reason: text(p.reason), approvedBy: c.actor.id };
    return old ? Object.assign(old, data, { version: old.version + 1 }) : row(c, 'backorderPolicies', data);
  }
  if (type === 'backorder.customerPriority') {
    requireRole(c, ['owner']); const customer = get(c.s, 'parties', p.customerId); fresh(customer, p.version);
    if (customer.kind !== 'customer' || !Number.isSafeInteger(p.priority) || p.priority < 0 || p.priority > 100) fail('PRIORITY', 'Customer priority must be a whole number from zero to 100.');
    customer.backorderPriority = p.priority; customer.priorityReason = text(p.reason); customer.version++; return customer;
  }
  if (type === 'backorder.prepare') {
    const receipt = get(c.s, 'receipts', p.receiptId);
    if (receipt.status === 'reversed') fail('RECEIPT', 'Use an active receipt.');
    const warehouse = text(p.warehouse, 'Warehouse');
    const binIds = new Set(receipt.lines.map((l: any) => l.locationId).filter((id: string) => c.s.locations.some(l => l.id === id && l.warehouse === warehouse)));
    if (!binIds.size) fail('WAREHOUSE', 'This receipt has no bins in the selected warehouse.');
    if (c.s.backorderReleases.some(r => r.receiptBound && r.receiptId === receipt.id && r.warehouse === warehouse)) {
      const { priority, orders, fingerprint, problem } = receiptAllocationPreview(c, receipt, warehouse);
      return row(c, 'backorderReleases', { receiptId: receipt.id, warehouse, priority, orders, fingerprint, receiptBound: true,
        reviewProblem: problem, status: 'prepared', reason: text(p.reason), preparedBy: c.actor.id });
    }
    const trial: Context = { ...c, s: structuredClone(c.s) }, originalIds = new Set(c.s.reservations.map(r => r.id));
    trial.s.locations = trial.s.locations.filter(l => binIds.has(l.id));
    const waiting = [];
    for (const order of prioritizedOrders(c)) {
      if (order.documentType === 'quote' && !order.acceptedAt) continue;
      const eligible = order.routing?.reserveWarehouses ?? (order.warehouse ? [order.warehouse] : []);
      if (!eligible.includes(warehouse)) continue;
      const copy = structuredClone(order);
      copy.routing = undefined; copy.warehouse = warehouse;
      const before = trial.s.reservations.filter(r => r.orderId === order.id).reduce((n, r) => n + BigInt(r.quantity), 0n);
      reserve(trial, copy);
      const allocations = trial.s.reservations.filter(r => r.orderId === order.id && !originalIds.has(r.id));
      if (allocations.length) waiting.push({ orderId: order.id, reference: order.reference, version: order.version, allocations, added: format(allocations.reduce((n, r) => n + BigInt(r.quantity), 0n)), previouslyReserved: format(before) });
    }
    return row(c, 'backorderReleases', { receiptId: receipt.id, warehouse, priority: priorityFields(c), fingerprint: evidence(c), orders: waiting, status: 'prepared', reason: text(p.reason), preparedBy: c.actor.id });
  }
  if (type === 'backorder.release') {
    const release = get(c.s, 'backorderReleases', p.releaseId); fresh(release, p.version);
    if (release.status !== 'prepared') fail('RELEASE_STATE', 'This release already completed.');
    const preview = release.receiptBound && receiptAllocationPreview(c, get(c.s, 'receipts', release.receiptId), release.warehouse);
    if (release.fingerprint !== (preview ? preview.fingerprint : evidence(c)) || preview?.problem) fail('STALE', 'Demand, supply or priority changed. Prepare the fill list again.');
    if (!release.orders.length) fail('BACKORDER_EMPTY', 'No backorders can be filled from these bins.');
    return applyBackorderRelease(c, release);
  }
  fail('COMMAND', 'Unknown backorder command.');
}
