import { operatorAuthPeople, ToolRefusal, type PeopleAdapter, type Person, type ToolContext } from '../../modules/agent-door/index.ts'
import { authConfig, operatorAuth, type Bindings } from '../../auth.server'
import { requireAssurance } from '../../strong-auth/assurance'
import { preparationScoped } from '../preparation-scope'
import { customerScoped } from '../permissions'
import { accessVersionSql } from '../agent-authority'
import { businessTrust } from './trust'
import type { Actor } from '../model'

/** How the door names a call made on an installer-issued grant, and on a key the owner made. */
const grantClient = /^(installer-grant|own-key):(.+)$/
interface NativeRow { version: number; operatorRole: string; status: string; displayName: string; data: string | null; enrolled: number; required: number }

/** The sponsor's current native authority: oa_operators owns identity, Pier's role record owns the edition role.
 * An agent has no session, so the strong-auth policy is met by the sponsor's own confirmed factor. */
async function nativeRow(env: Bindings, id: string) {
  return env.DB.prepare(`SELECT o.version,o.role AS operatorRole,o.status,o.display_name AS displayName,r.data,
    EXISTS(SELECT 1 FROM pier_strong_users u JOIN pier_strong_factors f ON f.operator_id=u.operator_id AND f.generation=u.generation
      WHERE u.operator_id=o.id AND f.confirmed=1 AND u.restore_paused=0) AS enrolled,
    COALESCE((SELECT required FROM pier_strong_policy WHERE id=1),0) AS required
    FROM oa_operators o LEFT JOIN pier_records r ON r.kind='roles' AND r.id=o.id WHERE o.id=?`).bind(id).first<NativeRow>()
}

function actorOf(id: string, row: NativeRow): Actor | null {
  if (row.status !== 'active' || row.required && !row.enrolled) return null
  const data = row.data ? JSON.parse(row.data) : null
  const actor: Actor = { id, name: row.displayName, sessionId: '', operatorVersion: row.version,
    role: data?.role ?? (row.operatorRole === 'owner' ? 'owner' : 'viewer'), permissionVersion: data?.version ?? 0,
    permissions: data?.permissions, visibility: data?.visibility, preparationGrant: data?.preparationGrant, customerGrant: data?.customerGrant }
  const now = new Date().toISOString()
  // Expired grants and preparation-only grants are not door sponsors (their native doors are narrower than reads).
  if (actor.role !== 'owner' && (actor.permissions?.expiresAt && actor.permissions.expiresAt <= now || preparationScoped(actor) || customerScoped(actor))) return null
  return actor
}

/** The person this call acts for, with the agent that makes it. */
export async function doorActor(env: Bindings, ctx: ToolContext): Promise<Actor> {
  const row = await nativeRow(env, ctx.person.id), actor = row && actorOf(ctx.person.id, row)
  if (!actor) throw new ToolRefusal('sponsor_unavailable', 'The person this agent acts for may not use Pier now.')
  const [, issued, grantId] = ctx.clientId?.match(grantClient) ?? []
  return { ...actor, agent: { id: ctx.agent.id, name: ctx.agent.name, paired: !!env.RER_OWNER_CLAIM_PUBLIC_KEYS, consent: ctx.consent,
    grantId, ownKey: issued === 'own-key', approvedBy: ctx.approvers.map(person => person.id) } }
}

export function pierPeople(env: Bindings): PeopleAdapter {
  const auth = operatorAuth(env)
  const base = operatorAuthPeople({ db: env.DB, allowList: authConfig(env).allowList, session: request => auth.getSession(request),
    provenNow: request => auth.provenWhereMailReaches!(request),
    // The installation claim and rer signin open a session without showing that its person is there. Where a Business is
    // linked, such a session reads and pauses, and decides only after a sign-in or an Open that does show it.
    ...(businessTrust(env) ? { provesPerson: (request: Request) => auth.provesPerson!(request) } : {}) })
  const project = async (person: Person | null): Promise<Person | null> => {
    if (!person) return null
    const row = await nativeRow(env, person.id), actor = row && actorOf(person.id, row)
    return { ...person, role: actor?.role ?? person.role, active: person.active && !!actor }
  }
  return {
    person: async id => project(await base.person(id)),
    sponsor: async claims => project(await base.sponsor(claims)),
    // A key ends with the access its maker had, so it follows the Pier role as well as the operator.
    async accessVersion(id) { return await env.DB.prepare(accessVersionSql).bind(id).first<string>('version') },
    provenNow: base.provenNow, provesPerson: base.provesPerson, businessRunningSql: base.businessRunningSql,
    businessMember: person => base.businessMember!(person),
    // Only a positively running Business keeps Business authority: no settings row is a stop.
    async businessStopped() { return !await env.DB.prepare('SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0').first() },
    async session(request) {
      const session = await operatorAuth(env).getSession(request)
      if (!session) return null
      try { await requireAssurance(env, session.id, session.operator.id) } catch { return null }
      const person = await project(await base.person(session.operator.id))
      return person?.active ? person : null
    },
  }
}
