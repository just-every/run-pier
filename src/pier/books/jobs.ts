import type { Context, Row } from '../model';
import type { BookDocument } from './adapters/types';

/** Why a document cannot be sent, and what the owner can do about it. */
export class Held extends Error { constructor(reason: string, readonly fix: string) { super(reason); } }

export type AddJob = (key: string, kind: string, source: Row, sourceKind: string, reference: string, build: () => BookDocument) => void;
export type LeaveJob = (key: string, kind: string, source: Row, sourceKind: string, reference: string, resolution: string, enteredBy: string) => void;
export const bookReference = (prefix: string, id: string) => `PIER-${prefix}-${id.replaceAll('-', '').slice(0, 24)}`;

const LANDED_FIX = 'Open Books settings, choose Reconnect Pantry, pick the Freight and duty account and save. Pier posts the journal on the next sync.';
const SOURCE_FIX = 'Open the source, correct its missing price or USD cost, then retry. Fractions of a cent need accountant review.';

/** Plans one job for each source document. A job that may have been sent, or that someone decided about, is never planned again. */
export function jobPlanner(c: Context, connection: Row): { add: AddJob; leave: LeaveJob } {
  const save = (key: string, fields: Record<string, unknown>) => {
    const old = c.s.bookJobs.find(j => j.key === key);
    if (!old) c.s.bookJobs.push({ id: crypto.randomUUID(), version: 1, key, connectionId: connection.id, ...fields, createdAt: c.now, attempted: false });
    else if (fields.status === 'skipped' || JSON.stringify(old.document) !== JSON.stringify(fields.document) || old.reason !== fields.reason) Object.assign(old, fields, { version: old.version + 1 });
  };
  const settled = (key: string) => { const old = c.s.bookJobs.find(j => j.key === key); return old?.attempted || old?.costBasisPinned || old?.status === 'skipped'; };
  const base = (kind: string, source: Row, sourceKind: string, reference: string) => ({ kind, sourceId: sourceKind === 'order' ? source.orderId : source.id, sourceKind, reference, currency: 'USD' });
  return {
    add(key, kind, source, sourceKind, reference, build) {
      if (settled(key)) return;
      let document: BookDocument | null = null, reason = '', fix = SOURCE_FIX;
      try { document = build(); } catch (error) {
        reason = error instanceof Error ? error.message : 'Review the source document.';
        if (error instanceof Held) fix = error.fix; else if (reason.includes('Books settings')) fix = LANDED_FIX;
      }
      save(key, { ...base(kind, source, sourceKind, reference), document, total: document?.total ?? null, status: reason ? 'review' : 'pending', reason, fix });
    },
    /** A document somebody else enters: kept in the list with its reason, never sent. */
    leave(key, kind, source, sourceKind, reference, resolution, enteredBy) {
      if (!settled(key)) save(key, { ...base(kind, source, sourceKind, reference), document: null, total: null, status: 'skipped', reason: '', fix: '', resolution, enteredBy });
    },
  };
}
