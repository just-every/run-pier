import { fail, fresh, get, item, requireRole, text, type Context, type Row } from './model';
import { barcodesOf, same } from './floor/codes';

export async function restorePurchaseDraft(db: D1Database, c: Context, payload: {
  poId: unknown;
  deletedVersion: unknown;
  deleteCommandId: unknown;
  reason: unknown;
}): Promise<Row> {
  requireRole(c, []);
  const poId = text(payload.poId, 'Purchase order');
  const deleteCommandId = text(payload.deleteCommandId, 'Deletion command');
  text(payload.reason, 'Recovery reason');

  // The accepted audit entry distinguishes a deletion from other commands
  // that return a draft. The command receipt carries the full deleted row.
  const receipt = await db.prepare(`
    SELECT receipt.result, json_extract(deletion.data, '$.version') AS stateVersion
    FROM pier_commands receipt
    JOIN pier_audit deletion
      ON deletion.id = receipt.id || ':accepted' AND deletion.actor_id = receipt.actor_id
    WHERE receipt.id = ? AND deletion.event_type = 'po.delete' AND deletion.outcome = 'accepted'
      AND NOT EXISTS (
        SELECT 1 FROM pier_audit
        WHERE event_type = 'po.restoreDraft' AND outcome = 'accepted'
          AND json_extract(data, '$.recovery.deleteCommandId') = receipt.id
      )
  `).bind(deleteCommandId).first<{ result: string; stateVersion: number }>();
  const draft: Row | undefined = receipt ? JSON.parse(receipt.result).result : undefined;
  if (!receipt || !draft || draft.id !== poId || draft.status !== 'draft')
    return fail('PO_RECOVERY_SOURCE', 'Choose an unused deletion receipt for this purchase draft.');
  fresh(draft, payload.deletedVersion);
  if (draft.dropshipId)
    fail('PO_RECOVERY_LINK', 'Review the linked dropship before rebuilding this purchase draft.');
  if (c.s.purchaseOrders.some(po => po.id === poId || po.reference === draft.reference))
    fail('PO_RECOVERY_CONFLICT', 'The purchase order identity or reference is already in use.');
  if (get(c.s, 'parties', draft.supplierId).kind !== 'supplier')
    fail('SUPPLIER', 'The original supplier is required to restore this draft.');
  const items = new Map<string, Row>();
  for (const line of draft.lines) items.set(line.itemId, item(c.s, line.itemId));
  // A draft stops locking its item's units while it is absent. The first
  // later edit's before image gives the units that its retained lines used.
  const edits = await db.prepare(`
    SELECT json_extract(change.value, '$.before') AS previous
    FROM pier_audit event, json_each(event.data, '$.changes') change
    WHERE event.outcome = 'accepted'
      AND json_extract(event.data, '$.version') > ?
      AND json_extract(event.data, '$.version') <= ?
      AND json_extract(change.value, '$.kind') = 'items'
      AND json_extract(change.value, '$.id') IN (SELECT value FROM json_each(?))
      AND json_extract(change.value, '$.before') IS NOT NULL
    ORDER BY json_extract(event.data, '$.version')
  `).bind(receipt.stateVersion, c.s.version, JSON.stringify([...items.keys()])).all<{ previous: string }>();
  for (const { previous } of edits.results) {
    const original: Row = JSON.parse(previous);
    const current = items.get(original.id);
    if (!current) continue;
    const currentCodes = barcodesOf(current);
    if (original.unit !== current.unit || original.packSize !== current.packSize ||
        barcodesOf(original).some(old => currentCodes.some(code => same(old.code, code.code) && old.quantity !== code.quantity)))
      fail('PO_RECOVERY_ITEM', 'An item uses a different base unit or pack conversion. Reconcile the original purchase quantities and prices.');
    items.delete(original.id);
  }
  if (draft.destinationWarehouse && !c.s.locations.some(location => location.kind === 'bin' && location.warehouse === draft.destinationWarehouse))
    fail('WAREHOUSE', 'The original receiving warehouse is required to restore this draft.');

  const restored: Row = { ...draft, version: draft.version + 1, approval: null, approvalEscalation: null };
  delete restored.approvalRoute;
  c.s.purchaseOrders.push(restored);
  return restored;
}
