import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { basics, installation } from './harness.mjs';

test('an owner restores a deleted purchase draft in place and keeps later business records', async t => {
  const h = await installation();
  t.after(() => h.close());
  const { supplier, item, customer } = await basics(h);
  const draftPayload = {
    supplierId: supplier.id, destinationWarehouse: 'North', promiseDate: '2026-12-18',
    lines: [{ itemId: item.id, quantity: '2.5', price: '4.25' }], reason: 'December stock',
  };
  const creationId = randomUUID();
  const draft = await h.command('po.draft', draftPayload, { commandId: creationId });
  const approved = await h.command('po.approve', { poId: draft.id, version: draft.version });
  await h.command('po.draft', { ...draftPayload, reason: 'Separate planned delivery' });
  const entry = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entry.status, 303);
  const buyer = entry.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const { operator } = await (await h.request('/auth/session', { as: buyer })).json();
  await h.command('role.set', { operatorId: operator.id, role: 'buyer' });
  const deleteCommandId = randomUUID();
  await h.command('po.delete', { poId: draft.id, version: draft.version }, { as: buyer, commandId: deleteCommandId });
  const laterOrder = await h.command('order.create', { customerId: customer.id, lines: [{ itemId: item.id, quantity: '3' }] });
  const laterPurchase = await h.command('po.draft', { ...draftPayload, reason: 'Later supply' });
  const before = await h.state();
  assert.ok(!before.purchaseOrders.some(po => po.id === draft.id));
  const payload = { poId: draft.id, deletedVersion: draft.version, deleteCommandId, reason: 'Accidental deletion while clearing drafts' };

  await h.command('po.restoreDraft', payload, { as: buyer, error: 'FORBIDDEN' });
  await h.command('po.restoreDraft', { ...payload, deleteCommandId: creationId }, { error: 'PO_RECOVERY_SOURCE' });
  await h.command('po.restoreDraft', { ...payload, deletedVersion: draft.version + 1 }, { error: 'STALE' });
  assert.equal((await h.state()).version, before.version);

  const recoveryId = randomUUID();
  const restored = await h.command('po.restoreDraft', payload, { commandId: recoveryId });
  assert.deepEqual(restored, { ...approved, version: draft.version + 1, approval: null, approvalEscalation: null });
  assert.deepEqual(await h.command('po.restoreDraft', payload, { commandId: recoveryId }), restored);
  const after = await h.state();
  assert.equal(after.purchaseOrders.length, before.purchaseOrders.length + 1);
  assert.deepEqual(after.purchaseOrders.find(po => po.id === laterPurchase.id), before.purchaseOrders.find(po => po.id === laterPurchase.id));
  assert.deepEqual(after.orders.find(order => order.id === laterOrder.id), before.orders.find(order => order.id === laterOrder.id));
  for (const key of ['movements', 'reservations', 'receipts', 'correspondence']) assert.deepEqual(after[key], before[key], key);

  const audit = await (await h.request('/api/pier/audit?documentId=' + draft.id)).json();
  const recovery = audit.find(event => event.type === 'po.restoreDraft');
  assert.equal(recovery.commandId, recoveryId);
  assert.deepEqual(recovery.recovery, { deleteCommandId, deletedVersion: draft.version });
  assert.equal(recovery.reason, payload.reason);
  assert.ok(audit.some(event => event.commandId === deleteCommandId && event.actorId === operator.id));

  await h.command('po.delete', { poId: restored.id, version: restored.version }, { as: buyer });
  await h.command('po.restoreDraft', payload, { error: 'PO_RECOVERY_SOURCE' });
  const trailingDeletion = randomUUID();
  await h.command('po.delete', { poId: laterPurchase.id, version: laterPurchase.version }, { commandId: trailingDeletion });
  const replacement = await h.command('po.draft', { ...draftPayload, reason: 'Uses highest available reference' });
  assert.equal(replacement.reference, laterPurchase.reference);
  await h.command('po.restoreDraft', {
    ...payload, poId: laterPurchase.id, deletedVersion: laterPurchase.version, deleteCommandId: trailingDeletion,
  }, { error: 'PO_RECOVERY_CONFLICT' });
  const final = await h.state();
  assert.ok(!final.purchaseOrders.some(po => po.id === laterPurchase.id));
  assert.equal(final.purchaseOrders.find(po => po.reference === replacement.reference).id, replacement.id);
});
