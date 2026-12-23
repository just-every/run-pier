import type { Trust } from '../../modules/agent-door/index.ts'
import type { Bindings } from '../../auth.server'

/** The installation's owner-claim ring: what the Business that manages it signs with. Null where no Business does. */
export function businessTrust(env: Bindings): Trust | null {
  const issuer = env.RER_OWNER_CLAIM_ISSUER, installationId = env.RER_OWNER_CLAIM_INSTALLATION_ID, keys = env.RER_OWNER_CLAIM_PUBLIC_KEYS
  return issuer && installationId && keys ? { issuer, installationId, appOrigin: env.AUTH_ORIGIN, publicKeys: JSON.parse(keys) } : null
}

/** The agent door's own trust: a ring with a part missing fails closed. */
export function doorTrust(env: Bindings): Trust | null {
  const ring = businessTrust(env)
  if (!ring && (env.RER_OWNER_CLAIM_ISSUER || env.RER_OWNER_CLAIM_INSTALLATION_ID || env.RER_OWNER_CLAIM_PUBLIC_KEYS)) throw new Error('Incomplete agent door trust')
  return ring
}
