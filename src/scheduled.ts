import { operatorAuth, type Bindings } from './auth.server'
import { expireReplayCalls } from './modules/agent-door/index.ts'
import { expireSignInRows } from './modules/operator-auth/index.mjs'
import { runReplenishmentSchedule } from './pier/scheduled'

/** Every scheduled run: Pier's own work, then what agents' calls and sign-ins no longer need. One failure stops none of the others. */
export async function runSchedule(env: Bindings, scheduledTime: number) {
  // Nothing ends before the time this run was due, nor before it has really passed.
  const failures: unknown[] = [], now = () => Math.min(scheduledTime, Date.now())
  for (const job of [
    () => runReplenishmentSchedule(env, scheduledTime),
    () => expireReplayCalls({ options: { db: env.DB }, now }),
    () => expireSignInRows(env.DB, now),
    () => operatorAuth(env).expireLimits(),
  ]) {
    try { await job() }
    catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, 'Scheduled work failed')
}
