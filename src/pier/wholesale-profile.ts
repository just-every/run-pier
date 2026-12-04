import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { fail, fresh, requireRole, row, type Context } from './model'

export const wholesaleProfileId = 'wholesale'
export const saveWholesaleProfile = 'wholesaleProfile.save'
// RER can percent-encode a 300-character input when it normalizes the company website.
export const wholesaleWebsiteLimit = 9 * 300 + 'https://'.length

function optional(value: unknown, label: string, limit: number) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > limit) return fail('INPUT', `${label} must be text of at most ${limit} characters.`)
  return value.trim()
}

function profile(input: Record<string, unknown>) {
  const name = optional(input.name, 'Company name', 120)
  if (!name) fail('INPUT', 'Enter the company name.')
  const about = optional(input.about, 'Wholesale introduction', 500)
  const email = optional(input.email, 'Public email', 254)
  const phone = optional(input.phone, 'Public phone', 40)
  const website = optional(input.website, 'Public website', wholesaleWebsiteLimit)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('INPUT', 'Enter a public email address.')
  if (website) {
    const url = URL.parse(website)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) fail('INPUT', 'Enter a public HTTP or HTTPS website.')
  }
  const offers = input.offers ?? []
  if (!Array.isArray(offers) || offers.length > 50) return fail('INPUT', 'Enter up to 50 wholesale offering names.')
  return { name, about, email, phone, website, offers: offers.map(offer => optional(offer, 'Offering name', 160)).filter(Boolean), published: input.published === true }
}

export type WholesaleProfile = ReturnType<typeof profile> & { id: string; version: number }

export function changeWholesaleProfile(c: Context, type: string, input: Record<string, unknown>) {
  if (type !== saveWholesaleProfile) return
  requireRole(c, [])
  const current = c.s.wholesaleProfiles[0]
  if (current) fresh(current, input.version)
  else if (input.version !== 0) fail('STALE', 'Reload the wholesale page settings before saving.')
  const value = profile(input)
  return current ? Object.assign(current, value, { version: current.version + 1 })
    : row(c, 'wholesaleProfiles', { ...value, id: wholesaleProfileId })
}

export async function applyWholesaleProfile({ DB }: { DB: D1Database }, content: FirstRunContent, appName: string) {
  const { name, about, email, phone, website, offers } = content
  const names = Array.isArray(offers) ? offers.map((offer: { name: unknown }) => offer.name) : []
  if (!name && !about && !email && !phone && !website && names.length === 0) return
  const value = profile({ name: name ?? appName, about, email, phone, website, offers: names, published: true })
  const at = new Date().toISOString()
  const record = { ...value, id: wholesaleProfileId, version: 1, createdAt: at }
  const commandId = 'installer:wholesale-profile'
  const actorId = 'installer'
  const type = 'wholesaleProfile.initialize'
  const outcome = 'accepted'
  const id = `${commandId}:${outcome}`
  const changedFields = Object.keys(value)
  const audit = { id, at, actorId, commandId, type, outcome, authority: { role: 'installer' }, itemIds: [], documentIds: [record.id],
    changes: [{ kind: 'wholesaleProfiles', id: record.id, changedFields, redactedFields: changedFields, beforeVersion: null, afterVersion: 1, before: null, after: { id: record.id, version: 1 } }] }

  // One atomic batch. Only the isolate that inserts the profile can audit the
  // initialization or advance the revision used by ordinary operator commands.
  await DB.batch([
    DB.prepare("INSERT INTO pier_records(kind,id,version,data) VALUES('wholesaleProfiles',?,1,?) ON CONFLICT(kind,id) DO NOTHING")
      .bind(record.id, JSON.stringify(record)),
    DB.prepare("INSERT INTO pier_audit(id,at,actor_id,command_id,event_type,outcome,data) SELECT ?,?,?,?,?,?,json_set(?, '$.version', version + 1) FROM pier_meta WHERE id=1 AND changes()=1")
      .bind(id, at, actorId, commandId, type, outcome, JSON.stringify(audit)),
    DB.prepare('UPDATE pier_meta SET version=version+1 WHERE id=1 AND changes()=1'),
  ])
}
