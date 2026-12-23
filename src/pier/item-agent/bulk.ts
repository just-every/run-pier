import { backorderDates } from '../backorders';
import { decimal, fail, fresh, get, requireRole, row, text, type Context, type Row } from '../model';
import { differences, digest, refuseChanged, type Input } from '../proposal-inputs';
import { purchasing } from '../purchasing';
import { expectedLandedCost, purchasingWorkflow } from '../purchasing-workflow';
import { bulkImpact } from './bulk-impact';

/** What one waiting row was previewed from: its record, the terms it is priced by, and the promises it was shown to affect. */
function rowInputs(c: Context, plan: Row, entry: Row): Input[] {
  const purchase = entry.type === 'po.revise', target = (purchase ? c.s.purchaseOrders : c.s.orders).find(record => record.id === entry.targetId);
  if (!target) return [{ name: 'The record it changes', digest: digest(null) }];
  const itemIds = new Set([...target.lines, ...(entry.payload.lines ?? [])].map((line: Row) => line.itemId)), partyId = purchase ? entry.payload.supplierId : target.customerId;
  const promises = backorderDates(c).filter(dated => purchase || dated.orderId === target.id).flatMap(dated => dated.lines.filter((line: any) => itemIds.has(line.itemId) && decimal(line.backorder) > 0n)
    // An estimate counted from today moves every day by itself.
    .map((line: any) => [dated.orderId, line.orderLineId, line.backorder, line.promiseDate, line.estimated, line.estimated ? null : line.expectedDate]));
  return [
    { name: `${purchase ? 'Purchase' : 'Sales'} order ${target.reference}`, digest: digest(target) },
    ...c.s.items.filter(item => itemIds.has(item.id)).map(item => ({ name: `Item ${item.sku}`, digest: digest(item) })),
    ...c.s.parties.filter(party => party.id === partyId).map(party => ({ name: party.name, digest: digest(party) })),
    ...(purchase ? [{ name: 'The supplier terms', digest: digest(c.s.supplierItems.filter(terms => terms.supplierId === partyId && itemIds.has(terms.itemId))) }] : []),
    { name: 'The customer promises it affects', digest: digest(promises) },
    { name: 'The access of whoever prepared this', digest: digest(c.automationActors?.[plan.preparation.actorId]) },
  ];
}
const waiting = (c: Context, plan: Row) => Object.fromEntries(plan.rows.filter((entry: Row) => entry.status === 'prepared').map((entry: Row) => [entry.id, rowInputs(c, plan, entry)]));
/** An applied row's own effect does not count against the rows beside it that were still good. */
export function advanceBulk(c: Context, plan: Row) {
  const now = waiting(c, plan);
  plan.inputs = Object.fromEntries(Object.entries(plan.inputs).filter(([id]) => now[id]).map(([id, before]) => [id, plan.changed.includes(id) ? before : now[id]]));
  delete plan.changed;
}
function ordinary(c: Context, entry: any) {
  if (entry.type === 'po.revise') return purchasing(c, entry.type, entry.payload)!;
  if (entry.type === 'order.repromise') return purchasingWorkflow(c, entry.type, entry.payload)!;
  return fail('BULK_COMMAND', 'Choose a purchase revision or a reviewed customer promise.');
}
function preview(c: Context, entries: any) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 50) fail('BULK_ROWS', 'Choose one to 50 changes.');
  const simulation = { ...c, s: structuredClone(c.s) };
  const targets = new Set<string>();
  return entries.map((entry: any) => {
    if (!entry || !['po.revise', 'order.repromise'].includes(entry.type) || !entry.payload || typeof entry.payload !== 'object') fail('BULK_COMMAND', 'Choose a purchase revision or a reviewed customer promise.');
    const collection = entry.type === 'po.revise' ? 'purchaseOrders' : 'orders';
    const targetId = entry.payload.poId ?? entry.payload.orderId;
    if (targets.has(targetId)) fail('BULK_ROWS', 'Each record can appear only once in a plan.');
    targets.add(targetId);
    const before = structuredClone(get(simulation.s, collection, targetId));
    // This is the ordinary domain command, on an isolated copy: validation and
    // role admission cannot be bypassed by the planning door.
    ordinary(simulation, entry);
    const after = structuredClone(get(simulation.s, collection, targetId));
    return { id: crypto.randomUUID(), type: entry.type, payload: structuredClone(entry.payload), targetId, before, after,
      impact: bulkImpact(c, simulation, entry, before, after),
      status: 'prepared' };
  });
}
export function bulk(c: Context, type: string, p: any) {
  if (!['itemAgent.bulkPreview', 'itemAgent.bulkEdit', 'itemAgent.bulkApply'].includes(type)) return;
  if (type === 'itemAgent.bulkPreview') {
    requireRole(c, ['buyer', 'operator', 'agent']);
    const rows = preview(c, p.rows);
    const plan = row(c, 'proposals', { kind: 'bulk-review', status: 'prepared', rows,
      preparation: { actorId: c.actor.id, at: c.now, commandId: c.commandId }, events: [] });
    plan.inputs = waiting(c, plan);
    return plan;
  }
  const plan = get(c.s, 'proposals', p.proposalId);
  if (plan.kind !== 'bulk-review') fail('PROPOSAL', 'Choose a bulk review.');
  fresh(plan, p.version);
  if (type === 'itemAgent.bulkEdit') {
    requireRole(c, ['buyer', 'operator', 'agent']);
    if (plan.rows.some((entry: any) => entry.status !== 'prepared')) fail('PROPOSAL_STATE', 'Prepare a new plan after applying a row.');
    plan.rows = preview(c, p.rows);
    plan.inputs = waiting(c, plan);
    plan.events.push({ outcome: 'edited', actorId: c.actor.id, commandId: c.commandId, at: c.now });
  } else {
    const entry = plan.rows.find((entry: any) => entry.id === p.rowId);
    if (!entry || entry.status !== 'prepared') fail('PROPOSAL_STATE', 'Choose an unapplied row.');
    requireRole(c, entry.type === 'po.revise' ? ['buyer'] : ['buyer', 'operator']);
    const reason = text(p.reason, 'Approval reason');
    refuseChanged(differences(plan.inputs?.[entry.id], () => rowInputs(c, plan, entry)));
    const now = waiting(c, plan);
    plan.changed = Object.keys(now).filter(id => differences(plan.inputs[id], () => now[id]).length);
    const result = ordinary(c, entry);
    entry.status = 'applied';
    entry.approval = { actorId: c.actor.id, role: c.actor.role, at: c.now, version: plan.version, reason };
    entry.resultId = result.id;
    entry.commandId = c.commandId;
    plan.events.push({ outcome: 'applied', ordinaryType: entry.type, targetId: entry.targetId, resultId: result.id, actorId: c.actor.id, commandId: c.commandId, at: c.now });
    plan.status = plan.rows.every((entry: any) => entry.status === 'applied') ? 'reviewed' : 'prepared';
  }
  plan.version++;
  return plan;
}
