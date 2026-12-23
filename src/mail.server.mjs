import { createMailSender } from './modules/mail/index.mjs'
import { parseAddress } from './modules/mail/src/core/validation.mjs'

const mailOff = Object.freeze({
 async send() {
  return { status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' }
 },
})

const silentMail = env => env.RER_DEMO === '1' || env.AUTH_LOCAL === 'true'

// The Business relay delivers to the Business owner only.
const ownerOnlyMail = env => env.MAIL_PROVIDER === 'rer' && !silentMail(env)

// The address the relay mails; an unreadable owner admits no one.
function relayOwnerEmail(env) {
 try { return parseAddress(env.OWNER_EMAIL).email.toLowerCase() } catch { return null }
}

// On the relay a teammate's address is answered like an unknown one: no link and
// no send, so the public response does not reveal who works here.
export function operatorMailHooks(env) {
 if (!ownerOnlyMail(env)) return {}
 const reaches = ({ email }) => email === relayOwnerEmail(env)
 return { beforeMagicLink: reaches, mailReaches: reaches }
}

// Whether sign-in mail reaches people other than the owner. Where it does not, the owner sets their sign-in address.
export function teamMail(env) {
 return Boolean(env.MAIL_PROVIDER && !['none', 'development'].includes(env.MAIL_PROVIDER) && env.MAIL_FROM) && !silentMail(env) && !ownerOnlyMail(env)
}

// Local dev and demos suppress mail silently (Base's development sender keeps
// nothing); operator-auth accepts that result there, so a demo's sign-in link or
// invitation completes and nothing is sent. A production install sends through
// its configured provider.
export function operatorMail(env) {
 if (silentMail(env)) return createMailSender({ provider: 'development', mode: 'development' })
 if (env.MAIL_PROVIDER === 'none') return mailOff
 return env.MAIL_PROVIDER && env.MAIL_PROVIDER !== 'development' ? createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'rer' ? { relayUrl: env.MAIL_RELAY_URL } : {}), ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) }) : undefined
}
