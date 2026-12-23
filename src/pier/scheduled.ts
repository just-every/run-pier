import { deliverWebhooks } from './outbound-webhooks';
import { runWorkflowRules } from './workflow-schedule';
import { runRecurringSchedule } from './recurring-schedule';
import type { Bindings } from '../auth.server';
import { syncBooks } from './books/sync';
import { syncChannels } from './channels/sync';
import { load, loadRecorded, activeAutomationActors } from './storage';
import { execute } from './api';
import { endElapsedHolds } from './checkout-hold-records';
import { deliverCorrespondence } from './correspondence-delivery';
import { forecast } from './replenishment';
import { backorderDates } from './backorders';

/** A checkout hold that ran out is recorded within the minute, so channels and stock events hear that its pieces are free.
 * Reads and commands already treat it as ended from its stated time. */
async function recordEndedHolds(env: Bindings, now: string) {
  const s = await loadRecorded(env.DB);
  if (!endElapsedHolds(s, now)) return;
  const actors = await activeAutomationActors(env.DB), channel = s.channels.find(row => row.enabled && actors[row.approvedBy] === 'owner');
  const operator = channel && await env.DB.prepare('SELECT version,display_name FROM oa_operators WHERE id=?').bind(channel.approvedBy).first<any>();
  if (!channel || !operator) return;
  await execute(env, { id: channel.approvedBy, role: 'owner', name: operator.display_name, sessionId: 'scheduled-policy', operatorVersion: operator.version }, `schedule-holds-${channel.id}-${channel.version}-${Math.floor(Date.parse(now) / 60000)}`, 'automation.tick', {}, () => now, { collection: 'channels', id: channel.id, version: channel.version });
}

/** Bounded cron work, always tied to a still-active human's exact policy. */
export async function runReplenishmentSchedule(env: Bindings, scheduledTime = Date.now()) {
  const now = new Date(scheduledTime).toISOString(), slot = Math.floor(Date.parse(now) / 900000);
  await Promise.allSettled([recordEndedHolds(env, now)]);
  await Promise.allSettled([syncChannels(env),syncBooks(env)]);
  const actors = await activeAutomationActors(env.DB), s = await load(env.DB);
  const context = { s, now, commandId: '', actor: { id: '', role: 'viewer', name: 'Scheduled planning', sessionId: '', operatorVersion: 0 } };
  const low = forecast(context);
  const pending = [
    ...s.operationalExceptionPolicies.filter(p => p.enabled).map(p => ({ collection: 'operationalExceptionPolicies' as const, id: p.id, version: p.version, approvedBy: p.approvedBy })),
    ...s.slowStockPolicies.filter(p => p.enabled).map(p => ({ collection: 'slowStockPolicies' as const, id: p.id, version: p.version, approvedBy: p.approvedBy })),
    ...s.purchaseOrders.filter(po => po.sendPolicy?.enabled && !po.sendPolicy.messageId && po.sendPolicy.expiresAt > now).map(po => ({ collection: 'purchaseOrders' as const, id: po.id, version: po.sendPolicy.version, approvedBy: po.sendPolicy.approvedBy })),
    ...s.replenishmentPolicies.filter(p => p.autoDraft && low.some((r: any) => r.policyId === p.id && Number(r.remainingSuggestion ?? r.suggestedQuantity ?? r.suggested ?? 0) > 0)).map(p => ({ collection: 'replenishmentPolicies' as const, id: p.id, version: p.version, approvedBy: p.approvedBy })),
    ...backorderDates(context).filter(r => r.needsRepromise && s.orders.find(o => o.id === r.orderId)?.promisePolicy?.enabled).map(r => {
      const o = s.orders.find(o => o.id === r.orderId)!;
      return { collection: 'orders' as const, id: o.id, version: o.promisePolicy.version, approvedBy: o.promisePolicy.approvedBy };
    }),
  ].slice(0, 10);
  for (const policy of pending) {
    const role = actors[policy.approvedBy];
    if (!role || !['owner', 'buyer', ...(policy.collection === 'orders' ? ['operator'] : [])].includes(role)) continue;
    const operator = await env.DB.prepare('SELECT version,display_name FROM oa_operators WHERE id=?').bind(policy.approvedBy).first<any>();
    if (!operator) continue;
    const checkSlot = policy.collection === 'operationalExceptionPolicies' ? Math.floor(Date.parse(now) / 60000) : slot;
    await execute(env, { id: policy.approvedBy, role, name: operator.display_name, sessionId: 'scheduled-policy', operatorVersion: operator.version }, `schedule-${policy.id}-${policy.version}-${checkSlot}`, 'automation.tick', {}, () => now, policy);
  }
  await runRecurringSchedule(env,scheduledTime);
  await runWorkflowRules(env,scheduledTime);
  await deliverWebhooks(env);
  return deliverCorrespondence(env, now);
}
