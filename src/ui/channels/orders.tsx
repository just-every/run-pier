import { useState } from 'react'
import { itemLabel, label, records, unit } from '../api'
import { Empty, Table } from '../controls'
import { when } from '../display'
import { connections, listingAnchor, listings, type ChannelOrder, type ChannelProps, type OrderDiagnosis } from './model'

const reasons: Record<OrderDiagnosis['cause'], string> = {
  'stale-availability': 'Stale channel availability at intake',
  'stock-shortage': 'Stock shortage at intake',
  routing: 'Waiting for warehouse routing',
  unconfirmed: 'Shortage with incomplete publication evidence',
}

function Shortage({ line, state, run, busy, showListing }: ChannelProps & { line: OrderDiagnosis; showListing: (id: string) => void }) {
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<string>()
  const locations = records(state, 'locations'), orders = records(state, 'orders')
  const quantity = (value: string, itemId = line.itemId) => `${value} ${unit(state, itemId)}`.trim()
  const { current, intake, mapping, resync } = line
  const listing = mapping && listings(state).find(row => row.id === mapping.listingId)
  const listingLocations = listing?.publications?.length ? [
    ...(listing.publicationLocations ?? []), ...(listing.unconfirmedPublications ?? []),
  ] : []
  const evidenceLocation = current?.target?.locationId ?? intake?.target?.locationId
  const mappedLocation = listingLocations.find(row => row.locationId === evidenceLocation)?.locationId ?? listingLocations[0]?.locationId
  const anchor = mapping && listingAnchor(mapping.listingId, mappedLocation)
  const confirm = () => {
    if (!resync) return
    setMessage('')
    setReview(undefined)
    void run('channel.resync', { channelOrderId: resync.channelOrderId, orderLineId: resync.orderLineId, reviewKey: resync.reviewKey }, {
      onRefused: refusal => setMessage(refusal.message),
      onResult: result => setMessage(result.reviewChanged ? 'Stock evidence changed. Review the refreshed listing.'
        : result.channels?.[0]?.published ? 'The channel accepted the reviewed stock update.'
        : result.channels?.[0]?.problem || 'The resync is unconfirmed. Review current publication evidence.'),
    })
  }
  return <details className="channel-shortage">
    <summary>{itemLabel(state, line.itemId)} · {quantity(line.backorder)} backordered</summary>
    <p><strong>{reasons[line.cause]}</strong></p>
    {mapping && <p>Listing {anchor && listing ? <a href={`#${anchor}`} onClick={() => showListing(anchor)}>{mapping.sku || mapping.externalId}</a> : mapping.sku || mapping.externalId}
      {mapping.sku && mapping.sku !== mapping.externalId && <> · {mapping.externalId}</>}{mapping.matchedBy && <> · Matched by {mapping.matchedBy}</>}</p>}
    {intake ? <>
      <p>{intake.accepted ? <>Last accepted at intake {quantity(intake.accepted.quantity)} · {when(intake.accepted.acceptedAt)}
        {intake.accepted.warehouses.length > 0 && <> · {intake.accepted.warehouses.join(', ')}</>}</> : 'No accepted publication recorded at intake.'}</p>
      {intake.target && <p>Publishable at intake {quantity(intake.target.quantity)} · {intake.target.warehouses.join(', ')}</p>}
      {intake.updateProblem && <p className="channel-problem">{when(intake.updateProblem.at)} · {intake.updateProblem.message}</p>}
    </> : <p>Publication evidence at intake is unavailable.</p>}
    <p>Requested {quantity(line.requested)} · Reserved now {quantity(line.reserved)}</p>
    {line.reservations.length > 0 && <ul>{line.reservations.map(row => <li key={row.id}>{quantity(row.quantity, row.itemId)} · {label(locations, row.locationId)}</li>)}</ul>}
    {line.competingReservations.length > 0 && <><p>Other orders reserving this SKU in the shortage’s warehouse scope</p>
      <ul>{line.competingReservations.map(row => <li key={row.id}>{quantity(row.quantity)} · {label(locations, row.locationId)} · <a href={`#sales/${encodeURIComponent(row.orderId)}`}>{label(orders, row.orderId)}</a></li>)}</ul>
    </>}
    {current?.target && <p>Publishable now {quantity(current.target.quantity)} · {current.target.warehouses.join(', ')}
      {current.accepted && <> · Last accepted {quantity(current.accepted.quantity)} on {when(current.accepted.acceptedAt)}</>}</p>}
    {state.actor.role === 'owner' && resync && (review === resync.reviewKey
      ? <div><p>Send {quantity(resync.quantity)} for this listing{resync.locationId ? ` at ${resync.locationId}` : ''}.</p><div className="actions">
        <button className="primary" disabled={busy} onClick={confirm}>Approve resync</button>
        <button disabled={busy} onClick={() => setReview(undefined)}>Cancel</button>
      </div></div>
      : <button disabled={busy} onClick={() => setReview(resync.reviewKey)}>Review resync</button>)}
    {message && <p role="status">{message}</p>}
  </details>
}

export function ChannelOrders(props: ChannelProps & { showListing: (id: string) => void }) {
  const { state } = props
  const rows = records(state, 'channelOrders') as ChannelOrder[], channels = connections(state)
  const queued = rows.filter(row => !row.orderId).length
  return <section className="channel-orders" aria-labelledby="channel-orders-title"><div className="channel-section-heading"><h2 id="channel-orders-title"><span className="channel-diamond" aria-hidden="true" />Channel orders</h2><span className="muted">{queued} waiting</span></div>
    {!rows.length ? <Empty>No channel orders received yet.</Empty> : <Table headings={['Channel', 'Order', 'Reservation', 'Reason / result']}>{rows.map(row => <tr key={row.id}>
      <td>{channels.find(channel => channel.id === row.channelId)?.name ?? 'Removed connection'}</td>
      <td>{row.orderId ? <a href={`#sales/${encodeURIComponent(row.orderId)}`}>{row.reference || row.externalId}</a> : row.reference || row.externalId}</td>
      <td>{row.reservedAt ? when(row.reservedAt) : row.source?.reservationId ? 'Reserved by the shop · not linked' : 'Queued · not reserved'}</td>
      <td className={row.diagnoses?.length ? 'channel-order-evidence' : undefined}>
        {row.problem ? <span className="channel-problem">{row.problem}</span> : !row.diagnoses?.length && (row.orderId ? 'Linked to Pier order' : 'Waiting for matching and stock checks')}
        {row.diagnoses?.map(line => <Shortage key={line.orderLineId} {...props} line={line} />)}
      </td>
    </tr>)}</Table>}
  </section>
}
