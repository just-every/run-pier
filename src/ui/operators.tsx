import { useRef, useState } from 'react'
import { label, records, type PierState, type RunCommand } from './api'
import { Empty, Field, Form, Table, text } from './controls'
import { words } from './display'
import { CommercialVisibility, OperatorRoleForm, roleLabel } from './operator-grants'
import { OperatorEmail } from './operator-email'

type Props = { state: PierState; run: RunCommand; busy: boolean; refresh: () => Promise<void> }

export function Operators({ state, run, busy, refresh }: Props) {
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [inviteUrl, setInviteUrl] = useState('')
  const [error, setError] = useState('')
  const [needsReload, setNeedsReload] = useState(false)
  const inFlight = useRef(false)
  const operators = records(state, 'operators')
  const canInvite = operators.some(operator => operator.id === state.actor.id && operator.role === 'owner' && operator.status === 'active')
  const grantFor = (id: string) => records(state, 'roles').find(role => role.id === id)?.permissions
  const assignable = operators.filter(operator => operator.id !== state.actor.id && operator.role !== 'owner')
  const correctable = assignable.filter(operator => operator.status === 'active')
  const customers = records(state, 'parties').filter(party => party.kind === 'customer')

  async function reload() {
    if (inFlight.current) return
    inFlight.current = true; setPending(true)
    try { await refresh(); setNeedsReload(false); setError('') }
    catch { setError('Current operators could not reload. Try reloading again before taking another action.') }
    finally { inFlight.current = false; setPending(false) }
  }

  async function invite(data: FormData) {
    if (inFlight.current || busy || needsReload) return
    inFlight.current = true; setPending(true); setNotice(''); setInviteUrl(''); setError('')
    const email = text(data, 'email').trim()
    try {
      const response = await fetch('/auth/invite', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, displayName: text(data, 'displayName').trim(), role: 'member', returnTo: '/app' }),
      })
      const body: unknown = await response.json()
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('unconfirmed')
      if (response.status >= 500) throw new Error('unconfirmed')
      if (!response.ok) {
        const code = 'error' in body && typeof body.error === 'string' ? body.error : 'request_rejected'
        setError(code === 'invitation_conflict'
          ? 'Invitation conflicts with an existing operator. Reload operators to check their current status.'
          : 'Invitation was not accepted. Check the name and email, then sign in again as the owner and retry.')
        return
      }
      if (response.status !== 202 || !('status' in body) || body.status !== 'accepted') throw new Error('unconfirmed')
      if ('inviteUrl' in body && typeof body.inviteUrl === 'string') setInviteUrl(body.inviteUrl)
      setNotice('inviteUrl' in body ? `Invitation made for ${email}. Mail from Pier does not reach them, so send them this link yourself. It works once and is shown only now.` : `Invitation accepted for ${email}. Email delivery is not confirmed. The operator must accept the invitation before signing in.`)
      try { await refresh() }
      catch { setNeedsReload(true); setError('The invitation was accepted, but current operators could not reload. Reload operators before taking another action.') }
    } catch {
      setNeedsReload(true)
      setError('The invitation outcome is unconfirmed. Reload operators and check their status before deciding whether to invite again. Email delivery is not confirmed.')
    } finally { inFlight.current = false; setPending(false) }
  }

  return <section className="panel"><h2>Operator roles</h2><p><a href="/security">Security settings</a> · <a href="/agents">Agents</a> · <a href="/agents/keys">Let your own agent in</a></p>
    <Table headings={['Operator', 'Status', 'Pier role', 'Commercial visibility', 'Physical stock grant']}>{operators.map(operator => {
      const assigned = records(state, 'roles').find(role => role.id === operator.id)
      return <tr key={operator.id}>
      <td>{operator.name || operator.email}<small>{operator.email}</small></td><td>{words(operator.status)}</td>
      <td>{roleLabel(assigned?.role || (operator.role === 'owner' ? 'owner' : 'viewer'))}</td>
      <td><CommercialVisibility role={assigned} nativeOwner={operator.role === 'owner'} />
        {assigned?.customerGrant && <small>{assigned.customerGrant.customerIds.map((id: string) => label(customers, id)).join(', ') || 'No customer access'}</small>}
      </td>
      <td>{grantFor(operator.id) ? <>{grantFor(operator.id).warehouses.join(', ') || 'No warehouses'}<small>{grantFor(operator.id).locationIds.length ? `Locations: ${grantFor(operator.id).locationIds.map((id: string) => records(state, 'locations').find(location => location.id === id)?.name || 'Removed location').join(', ')}` : 'All locations in these warehouses'}</small><small>{grantFor(operator.id).expiresAt ? `Expires ${grantFor(operator.id).expiresAt}` : 'No expiry'}</small></> : 'No physical stock restriction'}</td>
    </tr>})}</Table>
    {notice && <p className="notice" role="status">{notice}</p>}
    {inviteUrl && <label className="field"><span>Invitation link</span><input readOnly value={inviteUrl} onFocus={event => event.currentTarget.select()} /></label>}
    {error && <p className="error" role="alert">{error}</p>}
    <button disabled={busy || pending} onClick={() => void reload()}>Reload operators</button>
    {!needsReload && (canInvite ? <Form title="Invite an operator" submit="Invite operator" busy={busy || pending} onSubmit={invite}
      note="Invite a native member, then assign their Pier role below. New members have viewer access until you assign a role.">
      <Field label="Operator name" name="displayName" maxLength={120} autoComplete="name" />
      <Field label="Operator email" name="email" type="email" autoComplete="email" />
    </Form> : <p className="muted">A native owner must invite new operators.</p>)}
    {!needsReload && canInvite && state.teamMail === false && correctable.length > 0 && <OperatorEmail operators={correctable} busy={busy || pending} refresh={refresh} />}
    {!needsReload && (assignable.length ? <OperatorRoleForm state={state} operators={assignable} run={run} busy={busy || pending} /> : <Empty>Invite an operator to assign a Pier role.</Empty>)}
  </section>
}
