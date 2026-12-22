import type { InstallerGrantOptions, PeopleAdapter } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'
import { scopes } from './native'

/** Whoever deployed this installation may issue their agent this one job, for the installation's owner. Dark without keys. */
export function installer(env: Bindings, people: PeopleAdapter): InstallerGrantOptions {
  return {
    keys: env.RER_AGENT_INSTALLER_KEYS ? JSON.parse(env.RER_AGENT_INSTALLER_KEYS) as Record<string, JsonWebKey> : null,
    async sponsor() {
      const owner = await env.DB.prepare("SELECT id FROM oa_operators WHERE role='owner' AND status='active' ORDER BY created_at,id LIMIT 1").first<{ id: string }>()
      return owner ? people.person(owner.id) : null
    },
    jobs: [{ id: 'run-stock', title: 'Run the stock', scopes: [scopes.read, scopes.write], specialist: 'inventory controller' }],
  }
}
