import { currencyCode } from './import-currency';
import type { SourceBundle } from './import-kit';
import { salesHistoryKind } from './import-layouts';
import { sourcePromiseDate } from './import-normalize';
import { decimal, fail, format, id, text, type Row, type State } from './model';

export function historyLocalDate(at: number | Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function historyPeriod(exportedAt: string, timezone: string, cutoffDate: unknown) {
  const exported = new Date(exportedAt);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(exportedAt) || !Number.isFinite(exported.getTime()))
    fail('HISTORY_CUTOFF', 'Enter an ISO export timestamp with a timezone for the history cutover.');
  sourcePromiseDate(exportedAt.slice(0, 10), undefined, 'export date');
  const exportedDate = historyLocalDate(exported, timezone);
  const through = cutoffDate ? sourcePromiseDate(text(cutoffDate, 'History cutoff date'), undefined, 'history cutoff date') : exportedDate;
  if (through > exportedDate) fail('HISTORY_CUTOFF', 'The history cutoff date cannot be after the source export date.');
  const from = new Date(through);
  const month = from.getUTCMonth();
  from.setUTCFullYear(from.getUTCFullYear() - 2);
  if (from.getUTCMonth() !== month) from.setUTCDate(0);
  return { from: from.toISOString().slice(0, 10), through };
}

export function normalizeHistory(kind: string, payload: Record<string, string>, dateFormat: string | undefined, period: ReturnType<typeof historyPeriod>) {
  const sale = kind === 'shippedSales';
  for (const field of sale ? ['key', 'orderKey', 'itemKey', 'locationKey', 'customerKey', 'unit'] : ['key', 'saleKey'])
    payload[field] = text(payload[field], field === 'saleKey' ? 'Linked shipped line ID' : field);
  payload.date = sourcePromiseDate(payload.date ?? '', dateFormat, sale ? 'ship date' : 'credit date');
  if (payload.date < period.from || payload.date > period.through)
    fail('HISTORY_PERIOD', `Date is outside the reviewed history period (${period.from} through ${period.through}).`);
  const rawQuantity = payload.quantity?.trim();
  const quantity = decimal(sale ? rawQuantity : rawQuantity?.replace(/^-/, ''), true);
  payload.quantity = format(sale ? quantity : -quantity);
  for (const field of ['price', 'cost']) {
    if (payload[field]?.trim()) payload[field] = format(decimal(payload[field].trim()));
    else delete payload[field];
  }
  if (payload.currency?.trim()) payload.currency = currencyCode(payload.currency, 'The source row');
  else if (payload.price || payload.cost) fail('CURRENCY', 'Map the source currency when retaining a price or unit cost.');
  for (const field of Object.keys(payload))
    if (!payload[field]?.trim()) delete payload[field];
    else payload[field] = text(payload[field], field);
}

type ImportedHistory = {
  id: string; date: string; itemId: string; locationId: string; customerId: string; quantity: string; saleId?: string;
};
type PostedHistory = { kind: string; key: string; hash: string; id: string; history: ImportedHistory };
export type HistoryPreviewRow = {
  kind: string; sourceId?: string; location: { artifact: string; row: number }; date?: string; quantity?: string;
  unit?: string; sku?: string; warehouse?: string; saleKey?: string; status: 'retained' | 'unchanged' | 'ready'; reason?: string;
};

export function postedSalesHistory(batch: Row): PostedHistory[] {
  return (batch.postedRows ?? []).filter((row: PostedHistory) => row.history && salesHistoryKind(row.kind));
}

export function committedSalesHistory(state: State) {
  return state.imports.filter(batch => batch.status === 'committed').flatMap(batch =>
    postedSalesHistory(batch).map(row => ({ ...row, timezone: batch.cutoffTimezone as string })),
  );
}

/** History uses the import journal and exact source mappings, with no operational records. */
export function applySalesHistory(state: State, batch: Row, lookup: (kind: string, key: string) => string | undefined) {
  const prior = state.imports.filter(b => b.status === 'committed' && b.provider === batch.provider && b.namespace === batch.namespace).flatMap(postedSalesHistory);
  const identity = (kind: string, key: string) => `${kind}:${key}`;
  const bySource = new Map(prior.map(row => [identity(row.kind, row.key), row]));
  const credited = new Map<string, bigint>();
  for (const { history } of prior) if (history.saleId)
    credited.set(history.saleId, (credited.get(history.saleId) ?? 0n) + decimal(history.quantity.slice(1)));

  const records = (batch.source as SourceBundle).records.filter(r => salesHistoryKind(r.kind))
    .map(r => ({ ...r, payload: r.payload as Record<string, string>, location: { artifact: r.location.artifact, row: r.location.row! } }));
  const posted: PostedHistory[] = [];
  const review: HistoryPreviewRow[] = [];
  const links: Record<string, string> = {};
  // Resolve shipments before credits regardless of the files' upload order.
  const ordered = [...records.filter(r => r.kind === 'shippedSales'), ...records.filter(r => r.kind === 'salesCredits')
    .sort((a, b) => a.payload.date.localeCompare(b.payload.date) || a.sourceId.localeCompare(b.sourceId))];
  for (const r of ordered) {
    const p = r.payload, key = identity(r.kind, r.sourceId), previous = bySource.get(key);
    const entry = { kind: r.kind, sourceId: r.sourceId, location: r.location, date: p.date, quantity: p.quantity, saleKey: p.saleKey };
    if (previous && previous.hash !== r.payloadHash)
      fail('HISTORY_CONFLICT', 'This source history ID already has different approved content. Check the original or undo its batch before replacing it.', { ...r.location, key: r.sourceId });
    const sale = p.saleKey ? bySource.get(identity('shippedSales', p.saleKey))?.history : undefined;
    const mappedHistory = previous?.history ?? sale;
    const itemId = mappedHistory?.itemId ?? (p.itemKey ? lookup('items', p.itemKey) : undefined);
    const locationId = mappedHistory?.locationId ?? (p.locationKey ? lookup('locations', p.locationKey) : undefined);
    const customerId = mappedHistory?.customerId ?? (p.customerKey ? lookup('parties', `customers:${p.customerKey}`) : undefined);
    const item = state.items.find(row => row.id === itemId);
    const location = state.locations.find(row => row.id === locationId && row.kind === 'bin');
    const customer = state.parties.find(row => row.id === customerId && row.kind === 'customer');
    const credit = p.saleKey ? decimal(p.quantity.slice(1)) : 0n;
    const priorCredits = sale ? credited.get(sale.id) ?? 0n : 0n;
    const reason = p.saleKey && !sale ? 'The linked shipped line is absent from this source company’s approved or staged history.'
      : !item || !location || !customer ? 'The item, ship-from bin or customer has no matching move-in mapping.'
      : p.unit && item.unit !== p.unit ? `The source unit does not match the item’s base unit (${item.unit}).`
      : sale && p.date < sale.date ? 'The credit date precedes its shipment.'
      : sale && !previous && credit + priorCredits > decimal(sale.quantity) ? 'Linked credits would exceed the shipped quantity.'
      : undefined;
    if (reason || !item || !location || !customer) {
      review.push({ ...entry, status: 'retained', reason });
      continue;
    }
    review.push({ ...entry, unit: item.unit, sku: item.sku, warehouse: location.warehouse, status: previous ? 'unchanged' : 'ready' });
    const history = previous?.history ?? {
      id: id(), date: p.date, itemId: item.id, locationId: location.id, customerId: customer.id, quantity: p.quantity,
      ...(sale ? { saleId: sale.id } : {}),
    };
    links[key] = history.id;
    if (!previous) {
      const row = { kind: r.kind, key: r.sourceId, hash: r.payloadHash, id: history.id, history };
      posted.push(row);
      bySource.set(key, row);
      if (sale) credited.set(sale.id, priorCredits + credit);
    }
  }
  return { posted, review, links };
}
