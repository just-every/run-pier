import { decimal, fail, fresh, get, movementFrontier, requireRole, row, text, type Context, type Row } from './model';
import { receiptBookViews } from './books/receipt-closure';

const policyId = 'operational-exceptions';
export const countDiscrepancy = 'count-discrepancy';
function currentOwner(c: Context, id: string) {
  const assignedRole = c.s.roles.find(role => role.id === id);
  return c.automationActors?.[id] === 'owner' && (!assignedRole || assignedRole.role === 'owner');
}
function lateDelivery(order: Row, today: string) {
  if (order.status === 'cancelled' || order.documentType === 'quote' && !order.acceptedAt) return false;
  return order.lines.some((line: Row) => {
    const outstanding = decimal(line.quantity) - decimal(line.dispatched) - decimal(line.cancelled);
    if (outstanding <= 0n) return false;
    const promisedBackorder = line.backorderPromiseDate ? decimal(line.backorderPromisedQuantity ?? '0') : 0n;
    // A backorder update covers only its recorded quantity. Other units
    // retain the original promise, including the already reserved stock.
    return outstanding > promisedBackorder && order.promiseDate && order.promiseDate < today ||
      promisedBackorder > 0n && line.backorderPromiseDate < today;
  });
}
function owner(c: Context, value: unknown) {
  const id = text(value, 'Assigned owner');
  if (!currentOwner(c, id)) fail('EXCEPTION_OWNER', 'Choose a current unrestricted owner.');
  return id;
}
function due(value: unknown) {
  const at = text(value, 'Due date');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(at) || !Number.isFinite(Date.parse(at))) fail('DATE', 'Choose a valid due date and time.');
  return new Date(at).toISOString();
}
function event(c: Context, record: Row, kind: string, detail: any = {}) {
  record.history.push({ kind, at: c.now, actorId: c.actor.id, commandId: c.commandId, ...detail });
  record.version++;
}

function activePolicy(c: Context) {
  const policy = c.s.operationalExceptionPolicies[0];
  return policy?.enabled && currentOwner(c, policy.approvedBy) ? policy : undefined;
}

export function requiresCountCaseApproval(c: Context, sourceId: string) {
  return !!activePolicy(c) || c.s.operationalExceptions.some(record =>
    record.kind === countDiscrepancy && record.sourceId === sourceId && record.status === 'open');
}

type CountLine = { itemId: string; status: string; expected: string; quantity: string };
function variances(count: Row): CountLine[] {
  return count.lines.filter((line: CountLine) => decimal(line.expected) !== decimal(line.quantity));
}
function countAncestors(c: Context, count: Row) {
  const ancestors: Row[] = [];
  const seen = new Set([count.id]);
  let parentId = count.supersedes;
  while (parentId && !seen.has(parentId)) {
    const parent = c.s.counts.find(r => r.id === parentId && r.locationId === count.locationId);
    // Recounting a posted count starts a new discrepancy review.
    if (!parent || ['posted', 'matched'].includes(parent.status)) break;
    ancestors.push(parent);
    seen.add(parent.id);
    parentId = parent.supersedes;
  }
  return ancestors;
}
function coversPositions(count: Row, positions: CountLine[]) {
  return positions.every(position => count.lines.some((line: CountLine) => line.itemId === position.itemId && line.status === position.status));
}

/** Under the case policy, physical approval must use a linked recount of the affected positions. */
export function countRecountProblem(c: Context, count: Row) {
  if (count.status !== 'review' || !c.s.locations.some(location => location.id === count.locationId && location.kind === 'bin')) return null;
  const policy = activePolicy(c);
  const cases = c.s.operationalExceptions.filter(r => r.kind === countDiscrepancy && r.status === 'open');
  if (!policy && !cases.length) return null;
  if (cases.some(r => r.sourceId === count.id)) return 'Capture and record a linked recount before approving this discrepancy.';

  const ancestors = countAncestors(c, count);
  const required = ancestors.flatMap(parent => [
    ...(policy && parent.status === 'review' ? variances(parent) : []),
    ...cases.filter(r => r.sourceId === parent.id).flatMap(r => r.count.lines),
  ]);
  if (required.length) return coversPositions(count, required) ? null : 'Record physical quantities for every discrepant position in the recount.';
  return policy && variances(count).length ? 'Capture and record a linked recount before approving this discrepancy.' : null;
}

function countSnapshot(count: Row, lines: CountLine[]) {
  return { id: count.id, locationId: count.locationId, createdAt: count.createdAt, frontier: count.frontier, reason: count.reason, lines: structuredClone(lines) };
}

function countEvidence(c: Context, record: Row) {
  if (record.status === 'closed' && record.closure) return record.closure;
  const recounts = c.s.counts.filter(count => count.locationId === record.count.locationId && countAncestors(c, count).some(parent => parent.id === record.sourceId));
  const approved = recounts.find(count => count.status === 'posted' && count.approval && coversPositions(count, record.count.lines));
  const replaced = new Set(recounts.map(count => count.supersedes));
  const current = recounts.findLast(count => !replaced.has(count.id));
  return {
    ready: !!approved,
    reason: approved ? '' : recounts.length ? 'Record and approve a linked recount covering every discrepant position.' : 'Open the original count and capture a recount.',
    count: record.count,
    recountId: approved?.id ?? current?.id ?? null,
    recount: approved ? {
      ...countSnapshot(approved, approved.lines),
      approval: structuredClone(approved.approval),
      movementIds: c.s.movements.filter(move => move.documentId === approved.id).map(move => move.id),
    } : null,
    checkedAt: c.now,
  };
}

/** Current stock and completed readback must agree; a retained green result alone is insufficient. */
export function operationalEvidence(c: Context, record: Row) {
  if (record.kind === countDiscrepancy) return countEvidence(c, record);
  const connection = c.s.bookConnections.find(r => r.enabled && !r.problem && currentOwner(c, r.approvedBy));
  const reconciliation = c.s.bookJobs.find(r => r.key === 'inventory-reconciliation');
  const policyAuthorized = !!activePolicy(c);
  const ledger = policyAuthorized && c.booksCredentialPresent === true && !!connection?.lastSync && reconciliation?.status === 'reconciled' &&
    reconciliation.connectionVersion === connection.version && reconciliation.movementSequence === movementFrontier(c.s) &&
    reconciliation.checkedAt <= connection.lastSync;
  const current = (jobs: Row[]) => jobs.length > 0 && jobs.every(job => job.remoteId && job.checkedAt && job.checkedAt <= connection?.lastSync && ['posted', 'reconciled'].includes(job.status));
  let ready = false, reason = '', source: any;
  if (record.kind === 'overdue-po-confirmation') {
    const po = c.s.purchaseOrders.find(r => r.id === record.sourceId);
    const receipts = c.s.receipts.filter(r => r.poId === po?.id && r.status === 'posted');
    const closures = receiptBookViews(c.s, !!connection).filter(r => receipts.some(receipt => receipt.id === r.id));
    const complete = !!po && !!po.approval && !po.pendingSupplierChange && po.status === 'committed' && po.lines.every((line: Row) => decimal(line.received) >= decimal(line.quantity));
    ready = complete && receipts.length > 0 && closures.length === receipts.length && closures.every(r => r.status === 'closed');
    const jobs = c.s.bookJobs.filter(job => closures.some(r => r.jobIds.includes(job.id)));
    ready &&= current(jobs);
    reason = !complete ? 'Complete the actual purchase receipt.' : !ready ? 'Reconcile every receipt and supplier payment in Pantry.' : '';
    source = { promise: record.promise, confirmation: po?.confirmation ?? null, receiptIds: receipts.map(r => r.id), receiptClosures: closures, jobIds: jobs.map(r => r.id) };
  } else {
    const order = c.s.orders.find(r => r.id === record.sourceId);
    const shipments = c.s.shipments.filter(r => r.orderId === order?.id);
    const written = new Set(c.s.invoices.filter(i => i.orderId === order?.id && i.status === 'authorized').map(i => i.id));
    const sale = (job: Row) => job.sourceKind === 'order' && job.sourceId === order?.id || job.sourceKind === 'invoice' && written.has(job.sourceId) || job.status !== 'skipped' && shipments.some(sh => job.key === `unbilled:${sh.id}`);
    const jobs = c.s.bookJobs.filter(job => job.kind === 'invoice' && sale(job) || job.kind === 'journal' && shipments.some(sh => job.key === `cogs:${sh.id}`));
    const complete = !!order && order.lines.every((line: Row) => decimal(line.dispatched) >= decimal(line.quantity));
    const returned = c.s.returns.some(r => shipments.some(sh => sh.id === r.shipmentId));
    ready = complete && shipments.length > 0 && !returned && current(jobs) && jobs.some(r => r.kind === 'invoice') && jobs.filter(r => r.kind === 'invoice').every(r => r.status === 'reconciled' && r.open === '0.00') && shipments.every(sh => jobs.some(j => j.kind === 'journal' && j.key === `cogs:${sh.id}`));
    reason = !complete ? 'Complete the actual customer shipment.' : returned ? 'Review the returned shipment and its ledger correction.' : !ready ? 'Reconcile the shipment, customer payment and cost journal in Pantry.' : '';
    source = { promise: record.promise, promiseHistory: order?.promiseHistory ?? [], shipmentIds: shipments.map(r => r.id), jobIds: jobs.map(r => r.id) };
  }
  if (!ledger) reason = 'Check Pantry: current inventory reconciliation and owner authority are required.';
  if (!policyAuthorized) reason = 'A current owner must renew the overdue case policy before closure.';
  return { ready: ready && ledger, reason, ...source, reconciliation: reconciliation ? { id: reconciliation.id, status: reconciliation.status, checkedAt: reconciliation.checkedAt, movementSequence: reconciliation.movementSequence, connectionVersion: reconciliation.connectionVersion } : null, checkedAt: c.now };
}

/** No correspondence is created here. Existing exact human message approvals remain separate. */
export function refreshOperationalExceptions(c: Context, check = false) {
  const policy = activePolicy(c);
  if (check && policy) {
    const today = c.now.slice(0, 10);
    const bins = new Map(c.s.locations.filter(location => location.kind === 'bin').map(location => [location.id, location]));
    const approvedRecounts = new Set(c.s.counts.filter(count => count.status === 'posted' && count.approval).map(count => count.id));
    const discrepantCounts = new Map(c.s.counts
      .filter(count => bins.has(count.locationId) && (count.status === 'review' ||
        count.status === 'recounted' && approvedRecounts.has(count.resolvedByCountId)))
      .map(count => [count.id, variances(count)] as const).filter(([, lines]) => lines.length));
    const candidates = [
      ...c.s.purchaseOrders.filter(po => po.status === 'committed' && !po.confirmation && po.promiseDate < today && po.lines.some((line: Row) => decimal(line.received) < decimal(line.quantity))).map(source => ({ kind: 'overdue-po-confirmation', source, nextAction: 'Obtain supplier confirmation, receive the goods and reconcile Pantry.' })),
      ...c.s.orders.filter(order => lateDelivery(order, today)).map(source => ({ kind: 'late-customer-delivery', source, nextAction: 'Review the customer promise, ship the goods and reconcile Pantry.' })),
    ];
    const openCase = (data: Record<string, unknown>) => {
      row(c, 'operationalExceptions', { ...data, status: 'open',
        assigneeId: currentOwner(c, policy.assigneeId) ? policy.assigneeId : null,
        assigneeProblem: currentOwner(c, policy.assigneeId) ? null : 'Choose a current owner: the configured assignee no longer has authority.',
        dueAt: new Date(Date.parse(c.now) + policy.dueHours * 3_600_000).toISOString(),
        escalationOwnerId: policy.escalationOwnerId,
        policyVersion: policy.version, history: [{ kind: 'opened', at: c.now, actorId: c.actor.id, commandId: c.commandId }] });
    };
    for (const { kind, source, nextAction } of candidates) {
      if (c.s.operationalExceptions.some(r => r.kind === kind && r.sourceId === source.id)) continue;
      openCase({ kind, sourceId: source.id, reference: source.reference, nextAction,
        promise: { date: source.promiseDate, approval: source.approval ?? null, history: structuredClone(source.promiseHistory ?? []) } });
    }
    for (const source of c.s.counts) {
      const lines = discrepantCounts.get(source.id);
      if (!lines) continue;
      const ancestors = countAncestors(c, source);
      if (ancestors.some(parent => discrepantCounts.has(parent.id))) continue;
      const seriesId = ancestors.at(-1)?.id ?? source.id;
      if (c.s.operationalExceptions.some(r => r.kind === countDiscrepancy && r.seriesId === seriesId)) continue;
      const bin = bins.get(source.locationId)!;
      openCase({ kind: countDiscrepancy, seriesId, sourceId: source.id, reference: `${bin.warehouse} / ${bin.name}`,
        count: { ...countSnapshot(source, lines), version: source.version },
        nextAction: 'Recount the bin and approve the physical quantities.' });
    }
  }
  for (const record of c.s.operationalExceptions) {
    if (record.status === 'cancelled') continue;
    if (record.assigneeId && !currentOwner(c, record.assigneeId)) {
      const previousAssigneeId = record.assigneeId;
      record.assigneeId = null;
      record.assigneeProblem = 'Choose a current owner: the assigned owner no longer has authority.';
      event(c, record, 'unassigned', { previousAssigneeId, reason: record.assigneeProblem });
    }
    const evidence = operationalEvidence(c, record);
    if (record.status === 'closed' && !evidence.ready) {
      record.status = 'open'; record.reopenedAt = c.now; record.reopenReason = evidence.reason;
      event(c, record, 'reopened', { reason: evidence.reason, previousClosure: record.closure });
    } else if (record.status === 'open' && evidence.ready) {
      record.status = 'closed'; record.closedAt = c.now; record.closure = evidence;
      event(c, record, 'closed', { evidence });
    }
    if (record.status === 'open' && record.dueAt <= c.now && !record.escalatedAt && (record.kind !== countDiscrepancy || policy)) {
      record.escalatedAt = c.now;
      record.escalatedTo = currentOwner(c, record.escalationOwnerId) ? record.escalationOwnerId : null;
      record.escalationReason = record.escalatedTo ? 'Task unanswered by its due date.' : 'Task unanswered; the escalation owner no longer has authority. Current owner review is required.';
      event(c, record, 'escalated', { to: record.escalatedTo, reason: record.escalationReason });
    }
  }
}

/** Reads reflect current authority before the next retained case check. */
export function operationalCaseView(c: Context, record: Row) {
  const evidence = operationalEvidence(c, record);
  const revoked = record.assigneeId && !currentOwner(c, record.assigneeId);
  return { ...record, evidence,
    ...(revoked ? { assigneeId: null, assigneeProblem: 'Choose a current owner: the assigned owner no longer has authority.' } : {}),
    ...(record.status === 'closed' && !evidence.ready ? { status: 'open', reopenReason: evidence.reason } : {}),
  };
}

export function operationalExceptions(c: Context, type: string, p: any): Row | undefined {
  if (!type.startsWith('exception.')) return;
  requireRole(c, ['owner']);
  const policy = c.s.operationalExceptionPolicies[0];
  if (type === 'exception.policy') {
    if (policy) fresh(policy, p.version); else if (p.version !== 0) fail('STALE', 'Reload case settings.');
    const dueHours = Number(p.dueHours);
    if (!Number.isInteger(dueHours) || dueHours < 1 || dueHours > 720) fail('POLICY', 'Choose 1 to 720 hours before escalation.');
    const values = { enabled: p.enabled === true, assigneeId: owner(c, p.assigneeId), escalationOwnerId: owner(c, p.escalationOwnerId), dueHours, approvedBy: c.actor.id };
    return policy ? Object.assign(policy, values, { version: policy.version + 1 }) : row(c, 'operationalExceptionPolicies', { ...values, id: policyId });
  }
  if (type === 'exception.check') { refreshOperationalExceptions(c, true); return { id: policyId, version: policy?.version ?? 0, count: c.s.operationalExceptions.length }; }
  const record = get(c.s, 'operationalExceptions', p.exceptionId); fresh(record, p.version);
  if (record.status !== 'open') fail('EXCEPTION_STATE', 'Only an open case can be changed.');
  if (type === 'exception.assign') {
    Object.assign(record, { assigneeId: owner(c, p.assigneeId), assigneeProblem: null, dueAt: due(p.dueAt), nextAction: text(p.nextAction, 'Next action') });
    if (record.kind !== countDiscrepancy) Object.assign(record, { escalatedAt: null, escalatedTo: null });
    event(c, record, 'assigned', { assigneeId: record.assigneeId, dueAt: record.dueAt, nextAction: record.nextAction }); return record;
  }
  if (type === 'exception.cancel') {
    if (p.confirm !== true) fail('APPROVAL', 'Explicitly confirm cancellation of this case.');
    record.status = 'cancelled'; record.closedAt = c.now; record.cancellation = { reason: text(p.reason, 'Cancellation reason'), actorId: c.actor.id, at: c.now };
    event(c, record, 'cancelled', record.cancellation); return record;
  }
  if (type === 'exception.resolve') {
    const evidence = operationalEvidence(c, record);
    if (!evidence.ready) fail('EXCEPTION_EVIDENCE', evidence.reason);
    record.status = 'closed'; record.closedAt = c.now; record.closure = evidence;
    event(c, record, 'closed', { evidence }); return record;
  }
  fail('COMMAND', 'Unknown exception command.');
}
