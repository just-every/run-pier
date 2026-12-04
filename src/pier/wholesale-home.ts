import { rejectedResponse } from '../base/rejected-response'
import { admitted } from '../base/setup-state'
import { themeFrame } from '../base/theme-frame'
import { identity } from '../identity'
import { wholesaleProfileId, type WholesaleProfile } from './wholesale-profile'
import type { Bindings } from '../auth.server'

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

export async function wholesaleHome(request: Request, env: Bindings): Promise<Response | null> {
  if (new URL(request.url).pathname !== '/' || !admitted(request, env.AUTH_ORIGIN)) return null
  const saved = await env.DB.prepare("SELECT data FROM pier_records WHERE kind='wholesaleProfiles' AND id=?")
    .bind(wholesaleProfileId).first<{ data: string }>()
  if (!saved) return null
  const { name, about, email, phone, website, offers, published }: WholesaleProfile = JSON.parse(saved.data)
  if (!published) return null
  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }
  if (!['GET', 'HEAD'].includes(request.method)) return rejectedResponse(request, new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } }))

  const frame = await themeFrame({ href: identity.theme, accentColor: identity.accentColor })
  const dial = /^[+\d ().-]+$/.test(phone) && /\d/.test(phone) ? phone.replace(/[^+\d]/g, '') : ''
  const contact = [
    email && `<li><a href="mailto:${encodeURIComponent(email).replace('%40', '@')}">${escape(email)}</a></li>`,
    phone && `<li>${dial ? `<a href="tel:${dial}">${escape(phone)}</a>` : escape(phone)}</li>`,
    website && `<li><a href="${escape(website)}">Company website</a></li>`,
  ].filter(Boolean)
  const body = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)} · Wholesale</title>${frame.head}<link rel="stylesheet" href="/wholesale.css"></head><body><main class="wholesale-home"><h1>${escape(name)}</h1>`
    + (about ? `<p>${escape(about)}</p>` : '')
    + (offers.length ? `<section><h2>What we supply</h2><ul>${offers.map(offer => `<li>${escape(offer)}</li>`).join('')}</ul></section>` : '')
    + (contact.length ? `<section><h2>Wholesale enquiries</h2><p>Get in touch for trade pricing, availability and order enquiries.</p><ul>${contact.join('')}</ul></section>` : '')
    + '<footer><a href="/signin?returnTo=%2Fapp">Staff sign in</a></footer></main></body></html>'
  return new Response(request.method === 'HEAD' ? null : body, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; ${frame.policy}` } })
}
