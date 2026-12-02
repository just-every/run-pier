import { fail, fresh, get, item, requireRole, text, type Context, type Row } from './model';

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
    SELECT receipt.result
    FROM pier_commands receipt
    JOIN pier_audit deletion
      ON deletion.id = receipt.id || ':accepted' AND deletion.actor_id = receipt.actor_id
    WHERE receipt.id = ? AND deletion.event_type = 'po.delete'
      AND NOT EXISTS (
        SELECT 1 FROM pier_audit
        WHERE event_type = 'po.restoreDraft'
          AND json_extract(data, '$.recovery.deleteCommandId') = receipt.id
      )
  `).bind(deleteCommandId).first<{ result: string }>();
  const draft: Row | undefined = receipt ? JSON.parse(receipt.result).result : undefined;
  if (!draft || draft.id !== poId || draft.status !== 'draft')
    return fail('PO_RECOVERY_SOURCE', 'Choose an unused deletion receipt for this purchase draft.');
  fresh(draft, payload.deletedVersion);
  if (draft.dropshipId)
    fail('PO_RECOVERY_LINK', 'Review the linked dropship before rebuilding this purchase draft.');
  if (c.s.purchaseOrders.some(po => po.id === poId || po.reference === draft.reference))
    fail('PO_RECOVERY_CONFLICT', 'The purchase order identity or reference is already in use.');
  if (get(c.s, 'parties', draft.supplierId).kind !== 'supplier')
    fail('SUPPLIER', 'The original supplier is required to restore this draft.');
  for (const line of draft.lines) item(c.s, line.itemId);
  if (draft.destinationWarehouse && !c.s.locations.some(location => location.kind === 'bin' && location.warehouse === draft.destinationWarehouse))
    fail('WAREHOUSE', 'The original receiving warehouse is required to restore this draft.');

  const restored: Row = { ...draft, version: draft.version + 1, approval: null, approvalEscalation: null };
  delete restored.approvalRoute;
  c.s.purchaseOrders.push(restored);
  return restored;
}
