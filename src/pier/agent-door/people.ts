import { operatorAuthPeople, ToolRefusal, type PeopleAdapter, type Person } from '../../modules/agent-door/index.ts'
import { authConfig, operatorAuth, type Bindings } from '../../auth.server'
import { requireAssurance } from '../../strong-auth/assurance'
import { preparationScoped } from '../preparation-scope'
import { customerScoped } from '../permissions'
import type { Actor } from '../model'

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

export async function doorActor(env: Bindings, person: Pick<Person, 'id'>): Promise<Actor> {
  const row = await nativeRow(env, person.id), actor = row && actorOf(person.id, row)
  if (!actor) throw new ToolRefusal('sponsor_unavailable')
  return actor
}

export function pierPeople(env: Bindings): PeopleAdapter {
  const base = operatorAuthPeople({ db: env.DB, allowList: authConfig(env).allowList, session: request => operatorAuth(env).getSession(request) })
  const project = async (person: Person | null): Promise<Person | null> => {
    if (!person) return null
    const row = await nativeRow(env, person.id), actor = row && actorOf(person.id, row)
    return { ...person, role: actor?.role ?? person.role, active: person.active && !!actor }
  }
  return {
    person: async id => project(await base.person(id)),
    sponsor: async claims => project(await base.sponsor(claims)),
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
