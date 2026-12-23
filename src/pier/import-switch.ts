import branding from '../branding.json' with { type: 'json' }
import type { Bindings } from '../auth.server'
import { importsClosed } from '../modules/owner-claim/import-switch.mjs'
import { Problem } from './model'

/** Where a Business is linked, its owner turns imports off and on under Agents. Pier without a link always imports. */
export async function importsOpen(env: Bindings) {
  const closed = await importsClosed(env.DB, { setting: env.RER_IMPORT_DOOR, app: branding.name, origin: env.AUTH_ORIGIN })
  if (closed) throw new Problem('IMPORTS_CLOSED', `${closed.message} ${closed.next}`, null, 403)
}
