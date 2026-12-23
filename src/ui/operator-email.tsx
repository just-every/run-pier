import { useState } from 'react'
import type { RecordData } from './api'
import { Field, Form, Select, text } from './controls'

async function post(path: string, body: object) {
  const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const answer = await response.json() as { error?: string }
  return response.ok ? null : answer.error ?? 'request_rejected'
}

const refusals: Record<string, string> = {
  email_in_use: 'Another operator already signs in with that address.',
  email_not_allowed: 'Sign-in is not open to that address.',
  own_email_only: 'You can set this only for an active operator who is not an owner.',
  confirm_by_mail: 'Pier can mail that address, so the operator changes it and confirms it themselves.',
}

/** Where mail from Pier does not reach the team, the owner sets the address a teammate signs in with. */
export function OperatorEmail({ operators, busy, refresh }: { operators: RecordData[]; busy: boolean; refresh: () => Promise<void> }) {
  const [notice, setNotice] = useState(''), [error, setError] = useState(''), [pending, setPending] = useState(false)
  async function save(data: FormData) {
    if (pending) return
    setPending(true); setNotice(''); setError('')
    try {
      const refused = await post('/auth/operator/email', { operatorId: text(data, 'operatorId'), email: text(data, 'email').trim() })
      if (refused === 'step_up_required') {
        const unsent = await post('/auth/step-up', { action: 'email:change', returnTo: '/app' })
        setError(unsent ? 'First show that it is you: run rer signin, open its link in this browser, then save again within ten minutes.'
          : 'First show that it is you: open the link just mailed to you in this browser, then save again within ten minutes.')
        return
      }
      if (refused) { setError(refusals[refused] ?? 'The address was not changed. Reload operators and try again.'); return }
      setNotice('Sign-in email saved.')
      await refresh()
      return true
    } catch { setError('The outcome is unconfirmed. Reload operators and check the address before saving again.') }
    finally { setPending(false) }
  }
  return <>
    <Form title="Set a sign-in email" submit="Save sign-in email" busy={busy || pending} onSubmit={save}
      note="Mail from Pier does not reach your team here, so you set the address an operator signs in with.">
      <Select label="Operator to correct" name="operatorId" rows={operators} />
      <Field label="New sign-in email" name="email" type="email" autoComplete="off" />
    </Form>
    {notice && <p className="notice" role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </>
}
