import { auditRows } from './audit';
import { fail, format, get, movementFrontier, type Movement, type Row, type State } from './model';
import { money } from './money';
import { valuationLedger, type Position } from './valuation-ledger';

type EventTime = { frontier: number; at: string; version?: number };
type StockEvent = EventTime & (
  | { kind: 'movement'; id: string; movements: Movement[] }
  | { kind: 'count'; id: string }
  | { kind: 'method'; id: string; method: Row }
  | { kind: 'bill'; id: string; receipt: Row; bill: Row }
);
type Balance = { quantity: bigint; value: bigint | null };
type Source = { kind: 'movement' | 'count' | 'bill' | 'method'; id: string; movementId?: string; reference?: string };

async function legacyTimes(s: State, db: D1Database, ids: Set<string>) {
  const approvals = new Map<string, number>();
  const commands = new Map<string, number>();
  if (ids.size) for (const event of await auditRows(db)) {
    if (event.outcome !== 'accepted' || !Number.isSafeInteger(event.version)) continue;
    commands.set(event.commandId, event.version);
    if (event.type === 'receipt.landed') {
      for (const id of event.documentIds) if (ids.has(id)) approvals.set(id, event.version);
    } else for (const change of event.changes ?? []) {
      const posted = change.before?.status !== 'posted' && change.after?.status === 'posted';
      const changedMethod = change.kind === 'costingMethods' && !change.before;
      if (ids.has(change.id) && (posted || changedMethod)) {
        approvals.set(change.id, event.version);
      }
    }
  }
  return (id: string, at: string): EventTime => {
    const version = approvals.get(id);
    const movement = s.movements.findLast(m => {
      const posted = commands.get(m.commandId);
      return version !== undefined && posted !== undefined ? posted <= version : m.createdAt <= at;
    });
    return { at, frontier: movement?.sequence ?? 0, version: version === undefined ? undefined : version - 1 };
  };
}

async function timeline(s: State, counts: { row: Row; at: string }[], db: D1Database) {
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
  const matchingCounts = counts.filter(({ row }) => !movementDocuments.has(row.id));
  const bills = s.receipts.flatMap(receipt => ((receipt.lateBills ?? []) as Row[]).map(bill => ({ receipt, bill })));
  const older = [...matchingCounts.map(({ row }) => row), ...bills.map(({ bill }) => bill)].filter(row => row.ledgerFrontier === undefined);
  older.push(...s.costingMethods.filter(row => row.ledgerVersion === undefined));
  const recoverTime = await legacyTimes(s, db, new Set(older.map(row => row.id)));
  const time = (row: Row, at: string): EventTime => row.ledgerFrontier === undefined
    ? recoverTime(row.id, at)
    : { at, frontier: row.ledgerFrontier, version: row.ledgerVersion };
  for (const { row, at } of matchingCounts) {
    events.push({ kind: 'count', id: row.id, ...time(row, at) });
  }
  for (const method of s.costingMethods) {
    const version = method.ledgerVersion ?? recoverTime(method.id, method.createdAt).version;
    events.push({ kind: 'method', id: method.id, at: method.createdAt, frontier: method.frontier, version, method });
  }
  for (const { receipt, bill } of bills) {
    events.push({ kind: 'bill', id: bill.id, ...time(bill, bill.createdAt), receipt, bill });
  }
  // A non-movement event at a frontier follows the movement that established it.
  return events.sort((a, b) => a.frontier - b.frontier
    || Number(a.kind !== 'movement') - Number(b.kind !== 'movement')
    || a.at.localeCompare(b.at) || (a.version ?? 0) - (b.version ?? 0) || a.id.localeCompare(b.id));
}

export async function stockCard(s: State, itemId: string, warehouse: string | null, db: D1Database) {
  get(s, 'items', itemId);
  if (warehouse !== null && !s.locations.some(location => location.warehouse === warehouse)) fail('WAREHOUSE', 'Choose a known warehouse.');
  const bins = new Set(s.locations.filter(location => location.kind === 'bin' && (warehouse === null || location.warehouse === warehouse)).map(location => location.id));
  const counts = s.counts.filter(count => count.status === 'posted' && bins.has(count.locationId) && count.lines.some((line: Row) => line.itemId === itemId))
    .map(row => ({ row, at: row.approval?.at ?? row.createdAt }));
  for (const row of s.stocktakes) {
    if (row.status === 'posted' && row.result?.some((line: Row) => line.itemId === itemId && bins.has(line.locationId) && (line.counted || line.delta !== '0'))) {
      counts.push({ row, at: row.closedAt });
    }
  }
  const countIds = new Set(counts.map(({ row }) => row.id));
  const events = await timeline(s, counts, db);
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
        const movement = local ?? event.movements.find(m => m.itemId === itemId) ?? event.movements[0];
        const isCount = countIds.has(movement.documentId);
        record(event, { kind: isCount ? 'count' : 'movement', id: movement.documentId, movementId: movement.id }, after, !!local || isCount);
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
      if (event.kind === 'method') methods.push({ ...event.method, ledgerVersion: event.version });
      pending.push(event);
    }
  }
  flush(movementFrontier(s));
  return { currency: 'USD' as const, method: methods.at(-1)?.method ?? 'fifo', rows };
}
