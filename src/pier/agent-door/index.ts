import branding from '../../branding.json' with { type: 'json' }
import { createAgentDoor, type Trust } from '../../modules/agent-door/index.ts'
import { createBusinessSettings } from '../../modules/business-settings/index.ts'
import { operatorAuth, runtimeBindings, type Bindings } from '../../auth.server'
import { assured } from '../../strong-auth/assurance'
import { installer } from './installer'
import { scopes } from './native'
import { pierPeople } from './people'
import { instructions, pierTools } from './tools'
import { pierTeam } from './team'

export const capabilities = ['tools', 'policy', 'pause', 'audit', 'idempotency'] as const
export const notTools = [
  { clauses: ['SCAN-001', 'SCAN-002', 'WMS-001', 'WMS-004', 'WMS-005'], reason: 'device' as const },
  { clauses: ['UX-001'], reason: 'screen' as const },
  { clauses: ['MIGRATE-001', 'MIGRATE-002'], reason: 'import-door' as const },
  { clauses: ['SEC-001', 'SEC-002', 'API-001', 'SCALE-001', 'OPS-001', 'OPEN-001'], reason: 'installation' as const },
]
const doorPaths = /^\/(?:mcp(?:\/|$)|agents(?:\/|$)|api\/rer\/|\.well-known\/oauth-protected-resource|rer-business)/

function trust(env: Bindings): Trust | null {
  const issuer = env.RER_OWNER_CLAIM_ISSUER, installationId = env.RER_OWNER_CLAIM_INSTALLATION_ID, keys = env.RER_OWNER_CLAIM_PUBLIC_KEYS
  if (!issuer && !installationId && !keys) return null
  if (!issuer || !installationId || !keys) throw new Error('Incomplete agent door trust')
  return { issuer, installationId, appOrigin: env.AUTH_ORIGIN, publicKeys: JSON.parse(keys) }
}

/** Someone signed in whose authenticator code is missing or too old renews it on Security, as on every other page.
 * Signing in again would not help them. */
async function needsCode(request: Request, env: Bindings) {
  if (request.method !== 'GET' || !/^\/agents(?!\/api\/)(?:\/|$)/.test(new URL(request.url).pathname)) return false
  const session = await operatorAuth(env).getSession(request)
  return !!session && !await assured(env, session.id, session.operator.id)
}

/** One production door: signed Business settings first, then the agent door, both on the installation's claim ring. */
export async function agentResponse(request: Request, original: Bindings, execution?: Pick<ExecutionContext, 'waitUntil'>): Promise<Response | null> {
  if (!doorPaths.test(new URL(request.url).pathname)) return null
  const env = runtimeBindings(original), ring = trust(env)
  const settings = createBusinessSettings({ db: env.DB, business: { settings: 1, values: ['display_name'], team: { roles: { admin: 'admin', member: 'member' } } }, team: pierTeam(env),
    trust: ring ? { v: 1, issuer: ring.issuer, audience: ring.appOrigin, subject: ring.installationId, email: env.OWNER_EMAIL, keys: ring.publicKeys } : null })
  const business = await settings.handle(request)
  if (business) return business
  const people = pierPeople(env)
  if (await needsCode(request, env)) return new Response(null, { status: 303, headers: { location: '/security', 'cache-control': 'no-store' } })
  return createAgentDoor({ seed: 'pier', name: (branding as { name?: string }).name?.trim() || 'Pier', specialist: 'inventory controller', instructions, db: env.DB, origin: env.AUTH_ORIGIN, trust: ring,
    capabilities, people, installer: installer(env, people), ownKeys: { look: [scopes.read], work: [scopes.write] }, tools: pierTools({ env, execution }), resources: [], notTools,
    // Pier erases in one atomic write (erasure.ts), so no call ever meets a half-erased person.
    erasure: { secret: env.SESSION_SECRET, fenced: async () => false } }).handle(request)
}
