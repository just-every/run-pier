import type { Bindings } from '../auth.server';
import { execute } from './api';
import { Problem, type Row } from './model';
import { activeAutomationActors, load } from './storage';

export async function runWorkflowRules(env: Bindings, scheduledTime: number) {
  const state = await load(env.DB), actors = await activeAutomationActors(env.DB), now = new Date(scheduledTime).toISOString();
  const active = state.workflowRules.filter(r => r.enabled && !r.killed && actors[r.approvedBy] === 'owner');
  const advance = async (rule: Row, receiptJob?: Row) => {
    const op = await env.DB.prepare(`SELECT version,display_name FROM oa_operators WHERE id=? AND status='active'`).bind(rule.approvedBy).first<any>();
    if (!op) return;
    const actor = { id: rule.approvedBy, role: 'owner', name: op.display_name, operatorVersion: op.version, sessionId: 'workflow-policy' };
    const policy = { collection: 'workflowRules' as const, id: rule.id, version: rule.version };
    const run = (type: string, payload: object) => execute(env, actor, 'workflow-' + crypto.randomUUID(), type, { ruleId: rule.id, ...payload }, () => now, policy);
    if (!receiptJob || receiptJob.status === 'running') await run('workflow.recover', {});
    let job = receiptJob ?? (await run('workflow.enqueue', {})).result;
    if (job.status !== 'pending') return;
    job = (await run('workflow.claim', { jobId: job.id, version: job.version })).result;
    if (job.status === 'running') await run('workflow.finish', { jobId: job.id, version: job.version });
  };
  const receiptRules = new Map(active.filter(rule => rule.kind === 'receipt-allocation').map(rule => [rule.id, rule]));
  const receiptTick = Math.floor(scheduledTime / 60000) % 15 === 0;
  const jobs = state.workflowJobs.filter(job => receiptTick && job.releaseId && receiptRules.has(job.ruleId) &&
    (job.status === 'pending' || job.status === 'running' && job.leaseUntil <= now)).slice(0, 10);
  for (const job of jobs) {
    try { await advance(receiptRules.get(job.ruleId)!, job); }
    catch (error) {
      // A concurrent claim or a pause can supersede the scheduler's read.
      if (!(error instanceof Problem) || !['AUTH', 'STALE', 'WORKFLOW_JOB'].includes(error.code)) throw error;
    }
  }
  for (const rule of active.filter(rule => rule.kind !== 'receipt-allocation').slice(0, 10)) await advance(rule);
}
