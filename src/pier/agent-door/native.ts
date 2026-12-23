import { ToolRefusal, type JsonSchemaObject, type ToolContext } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'
import { execute, followUp } from '../api'
import { canonicalJson, sha256 } from '../import-kit'
import { Problem, type Row, type State } from '../model'
import { orderView } from '../orders'
import { admitRead, commandProjection, roleState } from '../role-reads'
import { load } from '../storage'
import { doorActor } from './people'

export const scopes = { read: 'pier:read', write: 'pier:write' } as const
export interface DoorHost { env: Bindings; execution?: Pick<ExecutionContext, 'waitUntil'> }

export const text = { type: 'string', minLength: 1, maxLength: 200 }
export const quantity = { type: 'string', pattern: '^\\d{1,12}(\\.\\d{1,6})?$', description: 'Exact decimal in the item\'s base unit, as text.' }
export const day = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD' }
export const again = { type: 'boolean', description: 'True only for a separate one that happens to be the same as an earlier one. After a lost answer, repeat the call with the same idempotency_key instead.' }
export const object = (properties: Record<string, unknown>, required: string[] = []): JsonSchemaObject => ({ type: 'object', properties, required, additionalProperties: false } as JsonSchemaObject)
export const lines = (line: JsonSchemaObject) => ({ type: 'array', minItems: 1, maxItems: 200, items: line })

/** Native refusals keep their own code and say, as the person's screen would, what to change. */
export async function native<T>(call: () => Promise<T>): Promise<T> {
  try { return await call() }
  catch (error) {
    if (!(error instanceof Problem)) throw error
    const { details } = error
    throw new ToolRefusal(error.code.toLowerCase(), error.message, { status: error.status, reason: error.message, ...(details ? { details } : {}) })
  }
}

/** The sponsor's current Pier view, admitted exactly as the native GET door admits it. */
export async function view(host: DoorHost, ctx: ToolContext, path = '/api/pier/state') {
  const actor = await doorActor(host.env, ctx)
  admitRead(actor, new URL(path, host.env.AUTH_ORIGIN))
  return { actor, full: await load(host.env.DB) }
}

/** The records GET /api/pier/state would show this sponsor, through the same role projection. */
export async function records(host: DoorHost, ctx: ToolContext): Promise<State> {
  const { actor, full } = await view(host, ctx)
  const c = { s: full, actor, commandId: '', now: new Date(ctx.now()).toISOString() }
  return roleState(full, actor, { ...full, orders: full.orders.map(order => orderView(c, order)), supplierBills: [], forecasts: [], reorder: [], shipmentComparisons: {} })
}

/** One screen command, on the screen's own path: the same admission, checks, receipt and channel and books follow-up.
 * Its durable identity comes from the agent and its idempotency key, so an exact retry finds the first result. */
export async function command(host: DoorHost, ctx: ToolContext, type: string, { again, ...payload }: Record<string, unknown>, step = type): Promise<Row> {
  const actor = await doorActor(host.env, ctx)
  if (again) actor.agent!.again = true
  const commandId = `agent-${sha256(canonicalJson([ctx.agent.id, ctx.idempotencyKey, step])).slice(0, 48)}`
  const outcome = await execute(host.env, actor, commandId, type, payload)
  if (!outcome) throw new Problem('BUSY', 'Retry the same call.')
  await followUp(host.env, outcome, host.execution)
  return commandProjection(outcome.result, actor)
}
