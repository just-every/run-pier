import type { ManagedMember, TeamAdapter } from '../../modules/business-settings/types.ts'
import type { Bindings } from '../../auth.server'

/** A signed roster binds existing native operators only; it never creates people or Pier roles. */
export function pierTeam(env: Bindings): TeamAdapter {
  const db = env.DB
  return {
    async ownerEmail() { return (await db.prepare("SELECT email FROM oa_operators WHERE role='owner' ORDER BY created_at,id LIMIT 1").first<{ email: string }>())?.email ?? null },
    async prepare({ members, managed }) {
      const rows: ManagedMember[] = []
      for (const member of members) {
        const prior = managed.find(row => row.businessId === member.id)
        const native = prior?.operatorId
          ? await db.prepare('SELECT id,status FROM oa_operators WHERE id=?').bind(prior.operatorId).first<{ id: string; status: string }>()
          : await db.prepare('SELECT id,status FROM oa_operators WHERE email=?').bind(member.email).first<{ id: string; status: string }>()
        rows.push({ email: member.email, operatorId: native?.id ?? null, invite: member.invite, state: native?.status === 'active' ? 'active' : native ? 'inactive' : 'invited' })
      }
      for (const prior of managed) if (!members.some(member => member.id === prior.businessId || member.email === prior.email)) rows.push({ ...prior, state: 'inactive' })
      return { statements: [], rows, async afterCommit() {} }
    },
  }
}
