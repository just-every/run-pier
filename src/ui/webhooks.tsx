import { useState } from 'react'
import { records, type PierState, type RunCommand, type RecordData } from './api'
import { Field, Form, Select, text, Facts, Empty } from './controls'

const fieldLabels = {
  'order.changed': { status: 'Order status', lines: 'Line quantities' },
  'stock.changed': { quantity: 'On-hand quantity', reserved: 'Reserved quantity', held: 'Held quantity', available: 'Available quantity' },
}
type EventType = keyof typeof fieldLabels
const eventOptions = [
  { id: 'order.changed', version: 1, name: 'Order changes' },
  { id: 'stock.changed', version: 1, name: 'Stock changes' },
]
const defaultFields = (type: EventType) => Object.keys(fieldLabels[type])

export function Webhooks({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const [selected, setSelected] = useState('')
  const [eventType, setEventType] = useState<EventType>('order.changed')
  const [fields, setFields] = useState(defaultFields('order.changed'))
  const subscriptions = records(state, 'webhookSubscriptions')
  const subscription = subscriptions.find(row => row.id === selected)
  function selectSubscription(id: string) {
    const row = subscriptions.find(subscription => subscription.id === id)
    const type = row?.events?.[0] ?? 'order.changed'
    setSelected(id)
    setEventType(type)
    setFields(row?.fields ?? defaultFields(type))
  }
  if (state.actor.role !== 'owner') return <p>Only a current owner can configure or inspect outbound webhooks.</p>
  return <div className="webhooks-page"><div className="page-title"><div><h1>Outbound webhooks</h1><p>Settings · Signed order and stock notifications</p></div><a href="#activity">Back to Activity</a></div>
    <p>Choose the fields to send to an approved public HTTPS destination. Stock notifications cover physical bins across this installation. Store a copy of the signing secret at your receiver.</p>
    <Select label="Subscription" rows={subscriptions} value={selected} onChange={selectSubscription} required={false} />
    <button disabled={busy} onClick={() => selectSubscription('')}>New subscription</button>
    <Form key={`${selected}:${subscription?.scopeVersion ?? 0}`} title={subscription ? 'Replace subscription scope' : 'New subscription'} submit="Save draft subscription" busy={busy} disabled={!fields.length}
      onSubmit={data => run('webhook.save', { ...(subscription ? { subscriptionId: subscription.id, version: subscription.version } : {}), name: text(data, 'name'), destination: text(data, 'destination'), events: [eventType], fields, secret: text(data, 'secret') }, { onResult: value => setSelected(value.id) })}>
      <Field label="Subscription name" name="name" defaultValue={subscription?.name ?? ''} />
      <Field label="HTTPS destination" name="destination" type="url" defaultValue={subscription?.destination ?? ''} />
      <Field label="Signing secret" name="secret" type="password" minLength={32} maxLength={256} autoComplete="new-password" />
      <Select label="Event type" rows={eventOptions} value={eventType} onChange={value => {
        if (value !== 'order.changed' && value !== 'stock.changed') return
        setEventType(value)
        setFields(defaultFields(value))
      }} />
      <fieldset><legend>Allowed fields</legend>{Object.entries(fieldLabels[eventType]).map(([field, label]) => <label key={field}><input type="checkbox" checked={fields.includes(field)} onChange={event => setFields(current => event.target.checked ? [...current, field] : current.filter(value => value !== field))} /> {label}</label>)}</fieldset>
    </Form>
    {subscription && <Subscription key={`${subscription.id}:${subscription.version}`} subscription={subscription} state={state} run={run} busy={busy} />}
    {!subscriptions.length && <Empty>Save a draft and preview a stock position or an order to approve your first destination.</Empty>}
  </div>
}
function Subscription({ subscription: s, state, run, busy }: { subscription: RecordData; state: PierState; run: RunCommand; busy: boolean }) {
  const [checked, setChecked] = useState(false)
  const args = { subscriptionId: s.id, version: s.version }
  const stock = s.events?.[0] === 'stock.changed'
  const eventName = stock ? 'stock' : 'order'
  const canPreview = !s.enabled && !s.revokedAt && !s.restorePaused
  const deliveries = records(state, 'webhookDeliveries').filter(row => row.subscriptionId === s.id).slice().reverse()
  const events = new Map(records(state, 'webhookEvents').map(event => [event.id, event]))
  const items = new Set(records(state, 'items').map(item => item.id))
  return <>
    <section className="panel" aria-label="Current subscription"><h2>{s.name}</h2><Facts values={[
      { label: 'Status', value: s.enabled ? 'Approved' : s.revokedAt ? 'Revoked' : s.restorePaused ? 'Paused after restore' : 'Draft' }, { label: 'Destination', value: s.destination },
      { label: 'Fields', value: s.fields.join(', ') }, { label: 'Signing key version', value: s.secretVersion },
    ]} /><p>{stock ? 'Each notification contains the selected quantities after a committed change to a SKU and bin position.' : 'Each notification identifies the source order, its version and the command that changed it.'}</p></section>
    {(s.revokedAt || s.restorePaused) && <p>Save the subscription with a fresh signing secret to preview and approve it again.</p>}
    {canPreview && <Form title="Preview exact payload" submit={`Preview ${eventName} payload`} busy={busy} onSubmit={data => run('webhook.preview', {
      ...args, ...(stock ? { itemId: text(data, 'itemId'), locationId: text(data, 'locationId'), status: text(data, 'status') } : { orderId: text(data, 'orderId') }),
    })}>
      {stock ? <>
        <Select label="Preview SKU" name="itemId" rows={records(state, 'items')} />
        <Select label="Preview bin" name="locationId" rows={records(state, 'locations').filter(row => row.kind === 'bin').map(row => ({ ...row, label: `${row.warehouse} · ${row.name}` }))} />
        <Select label="Stock status" name="status" defaultValue="sellable" rows={[{ id: 'sellable', version: 1, name: 'Sellable' }, { id: 'quarantine', version: 1, name: 'Quarantine' }]} />
      </> : <Select label="Preview order" name="orderId" rows={records(state, 'orders').filter(row => row.documentType !== 'quote' || row.acceptedAt).map(row => ({ ...row, name: row.reference }))} />}
    </Form>}
    {s.preview && <section className="panel" aria-label="Payload preview"><h2>Payload preview</h2><p>Exact destination: {s.preview.destination}</p><pre className="webhook-payload">{JSON.stringify(s.preview.payload, null, 2)}</pre>
      {canPreview && <><label><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} /> I approve this destination and these fields for future {eventName} events.</label><button className="primary" disabled={busy || !checked} onClick={() => void run('webhook.approve', { ...args, destination: s.destination, fields: s.fields, previewDigest: s.preview.digest, confirm: checked })}>Approve exact destination</button></>}
    </section>}
    {s.enabled && <>
      <Form title="Rotate signing secret" submit="Rotate signing secret" busy={busy} onSubmit={data => run('webhook.rotate', { ...args, secret: text(data, 'secret'), confirm: data.get('confirm') === 'on' })}>
        <Field label="New signing secret" name="secret" type="password" minLength={32} maxLength={256} autoComplete="new-password" />
        <label><input name="confirm" type="checkbox" required /> My receiver is ready for the new secret immediately.</label>
      </Form>
      <section className="panel"><h2>Revoke connection</h2><p>Stops queued deliveries and removes the signing credential. Historical outcomes remain inspectable.</p><button disabled={busy} onClick={() => void run('webhook.revoke', args)}>Revoke subscription</button></section>
    </>}
    <section className="panel"><h2>Delivery outcomes</h2><p>A delivered result means an HTTP acceptance, not a shipment, stock change or accounting result. Failed, uncertain and interrupted attempts never resend automatically.</p>
      <button disabled={busy || !s.enabled} onClick={() => void run('webhook.process', {})}>Process approved deliveries</button>
      {!deliveries.length ? <Empty>No {eventName} changes have been queued since approval.</Empty> : deliveries.map(delivery => <Delivery key={delivery.id} delivery={delivery} event={events.get(delivery.eventId)} itemExists={items.has(delivery.itemId)} canRecover={s.enabled && s.approvedBy === state.actor.id && s.scopeVersion === delivery.scopeVersion} run={run} busy={busy} />)}
    </section>
  </>
}
function Delivery({ delivery: d, event, itemExists, canRecover, run, busy }: { delivery: RecordData; event?: RecordData; itemExists: boolean; canRecover: boolean; run: RunCommand; busy: boolean }) {
  const sku = event?.data?.sku ?? 'Source SKU'
  return <article className="panel webhook-delivery" aria-label={`Delivery ${d.eventId}`}><h3>{d.status}</h3>
    {d.eventType === 'stock.changed' ? <p>{itemExists ? <a href={`#stock/${d.itemId}`}>{sku}</a> : sku} · {event?.data?.warehouse} · {event?.data?.bin} · {event?.source?.status}</p> : <p><a href={`#sales/${d.orderId}`}>Source order</a> · version {d.orderVersion}</p>}
    <p>Event <code>{d.eventId}</code></p><p>{d.problem}</p>
    {d.preRestoreOutcome && <p>At backup: {d.preRestoreOutcome.status}{d.preRestoreOutcome.problem && ` · ${d.preRestoreOutcome.problem}`}</p>}
    <details><summary>Retained payload and attempts</summary><pre className="webhook-payload">{d.body}</pre>{d.attempts.map((attempt: any) => <p key={attempt.id}>{attempt.status} · key {attempt.secretVersion} · {attempt.httpStatus ? `HTTP ${attempt.httpStatus}` : 'No confirmed response'} · attempt {attempt.id}</p>)}{d.reviews?.map((review: any, index: number) => <p key={index}>{review.resolution} · {review.reason}</p>)}</details>
    {canRecover && ['failed','uncertain','sending','blocked'].includes(d.status) && <Form title="Reviewed delivery recovery" submit="Record receiver review" busy={busy} onSubmit={data => run('webhook.recover', { deliveryId: d.id, version: d.version, resolution: text(data, 'resolution'), reason: text(data, 'reason'), confirm: data.get('confirm') === 'on' })}>
      <p>Check this event identity at the receiver first. Requeue only after confirming it was not accepted. A recovery uses the same event identity and a new attempt identity.</p>
      <label className="field"><span>Receiver outcome</span><select name="resolution" aria-label="Receiver outcome" required><option value="">Choose reviewed outcome</option><option value="receiver-confirmed-accepted">Receiver confirms acceptance; do not resend</option><option value="receiver-confirmed-not-accepted">Receiver confirms no acceptance; queue one new attempt</option></select></label>
      <Field label="Receiver reconciliation evidence" name="reason" />
      <label><input type="checkbox" name="confirm" required /> I checked the receiver for this exact event and approve the recorded recovery.</label>
    </Form>}
  </article>
}
