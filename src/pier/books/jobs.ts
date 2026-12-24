import type { Context, Row } from '../model';
import type { BookDocument } from './adapters/types';
import { currencyHold, isSale } from './book-currency';

/** `owner`: a record from before Pier sent these, entered only on the owner's word. `older`: one of those that Pier cannot enter.
 * `notice`: a new one that Pier cannot enter; it only says so. */
export type Wait = 'owner' | 'older' | 'notice';
/** Why a document is not sent, and what the owner can do about it. */
export class Held extends Error { constructor(reason: string, readonly fix: string, readonly wait?: Wait) { super(reason); } }

export type AddJob = (key: string, kind: string, source: Row, sourceKind: string, reference: string, build: () => BookDocument) => void;
export type LeaveJob = (key: string, kind: string, source: Row, sourceKind: string, reference: string, resolution: string, enteredBy?: string) => void;
export type JobPlanner = { add: AddJob; leave: LeaveJob; sweep: (prefixes: string[]) => void };
export const bookReference = (prefix: string, id: string) => `PIER-${prefix}-${id.replaceAll('-', '').slice(0, 24)}`;

const LANDED_FIX = 'Open Books settings, choose Reconnect Pantry, pick the Freight and duty account and save. Pier posts the journal on the next sync.';
const SOURCE_FIX = 'Open the source, correct its missing price or USD cost, then retry. Fractions of a cent need accountant review.';

/** What a job sends. A payment is money already received; it is kept apart, so an earlier Pier never sends it as a sales document. */
export const bookDocument = (job: Row): BookDocument | null => job.document ?? job.settlement ?? null;

/** Never planned again: it may have been sent, or someone decided about it. */
const settled = (job?: Row) => Boolean(job?.attempted || job?.costBasisPinned || job?.status === 'skipped');

/** Plans one job for each source document. */
export function jobPlanner(c: Context, connection: Row): JobPlanner {
  const planned = new Set<string>();
  const find = (key: string) => { planned.add(key); return c.s.bookJobs.find(j => j.key === key); };
  const save = (key: string, old: Row | undefined, fields: Record<string, unknown>) => {
    if (!old) c.s.bookJobs.push({ id: crypto.randomUUID(), version: 1, key, connectionId: connection.id, ...fields, createdAt: c.now, attempted: false });
    else if (fields.status === 'skipped' || old.reason !== fields.reason || old.fix !== fields.fix || old.wait !== fields.wait || ['document', 'settlement'].some(name => JSON.stringify(old[name]) !== JSON.stringify(fields[name]))) Object.assign(old, fields, { version: old.version + 1 });
  };
  const base = (kind: string, source: Row, sourceKind: string, reference: string) => ({ kind, sourceId: sourceKind === 'order' ? source.orderId : source.id, sourceKind, reference, currency: 'USD' });
  return {
    add(key, kind, source, sourceKind, reference, build) {
      const old = find(key);
      if (settled(old)) return;
      let document: BookDocument | null = null, reason = '', fix = SOURCE_FIX, wait: Wait | undefined;
      try {
        const built = build();
        // Known since the last sync. Whether or not it is known, Pantry is asked again before the sale is sent.
        const hold = isSale(built) && connection.bookCurrency !== undefined ? currencyHold(connection.bookCurrency, built) : null;
        if (hold) throw new Held(hold.reason, hold.fix);
        document = built;
      } catch (error) {
        reason = error instanceof Error ? error.message : 'Review the source document.';
        if (error instanceof Held) { fix = error.fix; wait = error.wait; }
        else if (reason.includes('Books settings')) fix = LANDED_FIX;
      }
      const body = kind === 'payment' ? { document: null, settlement: document } : { document };
      save(key, old, { ...base(kind, source, sourceKind, reference), ...body, total: document?.total ?? null, status: reason ? 'review' : 'pending', reason, fix, wait });
    },
    /** A document somebody else enters, or that needs no entry: kept in the list with its reason, never sent. */
    leave(key, kind, source, sourceKind, reference, resolution, enteredBy) {
      const old = find(key);
      if (!settled(old)) save(key, old, { ...base(kind, source, sourceKind, reference), document: null, total: null, status: 'skipped', reason: '', fix: '', resolution, enteredBy });
    },
    /** Drops the waiting jobs of these kinds that no longer have a reason to exist. */
    sweep(prefixes) {
      c.s.bookJobs = c.s.bookJobs.filter(j => planned.has(j.key) || settled(j) || j.remoteId || !prefixes.some(prefix => String(j.key).startsWith(prefix)));
    },
  };
}
