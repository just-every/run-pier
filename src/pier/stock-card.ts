import { fail, format, get, movementFrontier, type Movement, type Row, type State } from './model';
import { money } from './money';
import { valuationLedger, type Position } from './valuation-ledger';

type EventTime = { frontier: number; at: string; version?: number };
type StockEvent = EventTime & (
  | { kind: 'movement'; id: string; movements: Movement[] }
  | { kind: 'count' | 'method'; id: string }
  | { kind: 'bill'; id: string; receipt: Row; bill: Row }
);
type Balance = { quantity: bigint; value: bigint | null };
type Source = { kind: 'movement' | 'count' | 'bill' | 'method'; id: string; movementId?: string; reference?: string };

function timeline(s: State, counts: Row[]) {
  const events: StockEvent[] = [];
  const movementDocuments = new Set<string>();
  let group: Extract<StockEvent, { kind: 'movement' }> | undefined;
  for (const movement of s.movements) {
    if (!group || group.movements[0].commandId !== movement.commandId || group.movements[0].documentId !== movement.documentId) {
      group = { kind: 'movement', id: movement.id, frontier: movement.sequence, at: movement.createdAt, movements: [] };
      events.push(group);
    }
    group.movements.push(movement);
    group.id = movement.id;
    group.frontier = movement.sequence;
    movementDocuments.add(movement.documentId);
  }
  // Older approvals have a timestamp but no installation-wide movement frontier.
  const legacyFrontier = (at: string) => s.movements.findLast(m => m.createdAt <= at)?.sequence ?? 0;
  for (const count of counts) {
    if (movementDocuments.has(count.id)) continue;
    const at = count.approval?.at ?? count.createdAt;
    events.push({ kind: 'count', id: count.id, at, frontier: count.approval?.ledgerFrontier ?? legacyFrontier(at), version: count.approval?.ledgerVersion });
  }
  for (const method of s.costingMethods) {
    events.push({ kind: 'method', id: method.id, at: method.createdAt, frontier: method.frontier, version: method.ledgerVersion });
  }
  for (const receipt of s.receipts) for (const bill of receipt.lateBills ?? []) {
    const at = bill.createdAt;
    events.push({ kind: 'bill', id: bill.id, at, frontier: bill.ledgerFrontier ?? legacyFrontier(at), version: bill.ledgerVersion, receipt, bill });
  }
  // A non-movement event at a frontier follows the movement that established it.
  return events.sort((a, b) => a.frontier - b.frontier
    || Number(a.kind !== 'movement') - Number(b.kind !== 'movement')
    || a.at.localeCompare(b.at) || (a.version ?? 0) - (b.version ?? 0) || a.id.localeCompare(b.id));
}

export function stockCard(s: State, itemId: string, warehouse: string | null) {
  get(s, 'items', itemId);
  if (warehouse !== null && !s.locations.some(location => location.warehouse === warehouse)) fail('WAREHOUSE', 'Choose a known warehouse.');
  const bins = new Set(s.locations.filter(location => location.kind === 'bin' && (warehouse === null || location.warehouse === warehouse)).map(location => location.id));
  const counts = s.counts.filter(count => count.status === 'posted' && bins.has(count.locationId) && count.lines.some((line: Row) => line.itemId === itemId));
  const countIds = new Set(counts.map(count => count.id));
  const events = timeline(s, counts);
  const methodById = new Map(s.costingMethods.map(method => [method.id, method]));
  const approvedBills = new Set<string>();
  const methods: Row[] = [];
  const rows: { id: string; at: string; source: Source; change: string; quantity: string; value: string | null }[] = [];
  let previous: Balance = { quantity: 0n, value: 0n };

  function balance(positions: Iterable<Position>): Balance {
    let quantity = 0n, value: bigint | null = 0n;
    for (const position of positions) {
      if (position.itemId !== itemId || !bins.has(position.locationId) || position.status === 'transit') continue;
      for (const layer of position.layers) {
        if (layer.quantity === 0n) continue;
        quantity += layer.quantity;
        value = value === null || layer.value === null ? null : value + layer.value;
      }
    }
    return { quantity, value };
  }

  function record(event: StockEvent, source: Source, after: Balance, related: boolean) {
    const change = after.quantity - previous.quantity;
    if (related || change !== 0n || after.value !== previous.value) {
      rows.push({ id: event.id, at: event.at, source, change: format(change), quantity: format(after.quantity), value: after.value === null ? null : money(after.value) });
    }
    previous = after;
  }

  function replay(frontier: number, observe?: Parameters<typeof valuationLedger>[2]) {
    return valuationLedger({
      ...s,
      movements: s.movements.filter(movement => movement.sequence <= frontier),
      costingMethods: methods,
      receipts: s.receipts.map(receipt => receipt.lateBills?.length ? {
        ...receipt, lateBills: receipt.lateBills.filter((bill: Row) => approvedBills.has(bill.id)),
      } : receipt),
    }, '9999', observe);
  }

  let pending: Exclude<StockEvent, { kind: 'bill' }>[] = [];
  function flush(frontier: number) {
    if (!pending.length) return;
    const snapshots = new Map<string, Balance>();
    const observed = new Set(pending.filter(event => event.kind !== 'count').map(event => event.id));
    if (observed.size) replay(frontier, (id, positions) => {
      if (observed.has(id)) snapshots.set(id, balance(positions));
    });
    for (const event of pending) {
      const after = snapshots.get(event.id) ?? previous;
      if (event.kind === 'movement') {
        const local = event.movements.find(m => m.itemId === itemId && bins.has(m.locationId) && m.status !== 'transit');
        const movement = local ?? event.movements[0];
        record(event, { kind: 'movement', id: movement.documentId, movementId: movement.id }, after, !!local || countIds.has(movement.documentId));
      } else {
        record(event, { kind: event.kind, id: event.id }, after, event.kind === 'count');
      }
    }
    pending = [];
  }

  for (const event of events) {
    if (event.kind === 'bill') {
      flush(event.frontier);
      approvedBills.add(event.id);
      // Revalue the receipt layers at this frontier, leaving prior card rows intact.
      const after = balance(replay(event.frontier).positions);
      const related = event.receipt.lines.some((line: Row) => line.itemId === itemId && bins.has(line.locationId)
        && event.bill.shares.some((share: Row) => share.receiptLineId === line.id && share.amount !== '0.000000000000'));
      record(event, { kind: 'bill', id: event.id, reference: event.bill.reference }, after, related);
    } else if (event.kind !== 'movement' || event.movements.some(m => m.itemId === itemId) || countIds.has(event.movements[0].documentId)) {
      if (event.kind === 'method') methods.push(methodById.get(event.id)!);
      pending.push(event);
    }
  }
  flush(movementFrontier(s));
  return { currency: 'USD' as const, method: methods.at(-1)?.method ?? 'fifo', rows };
}
