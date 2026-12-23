import type { AuthHooks, MailSender } from './modules/operator-auth/index.mjs'
import type { Bindings } from './auth.server'
export function operatorMail(env: Bindings): MailSender | undefined
/** What sign-in needs to know where the relay mails the Business owner only. */
export function operatorMailHooks(env: Bindings): Pick<AuthHooks, 'beforeMagicLink' | 'mailReaches'>
/** Whether sign-in mail reaches people other than the owner. */
export function teamMail(env: Bindings): boolean
