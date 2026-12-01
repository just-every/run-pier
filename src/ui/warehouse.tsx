import { Stocktakes } from './stocktakes'
import { label, records, unit, type PierState, type RecordData, type RunCommand } from './api'
import { ItemName, sourceDocument, when, words } from './display'
import { Badge, Empty, Facts, Field, Form, Select, Table, text } from './controls'
import { difference, fromMillionths } from './quantity'
import { CountRecord } from './count-record'
import { WarehouseSlotting } from './warehouse-slotting'

const receivedQuantity = (transfer: RecordData) => transfer.received ?? (transfer.status === 'received' ? transfer.quantity : '0')

export function Transfers({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const locations = records(state, 'locations'), bins = locations.filter(row => row.kind === 'bin'), transit = locations.filter(row => row.kind === 'transit')
  return <><div className="page-title"><h1>Transfers</h1></div><Form title="Dispatch available stock to transit" submit="Dispatch transfer" busy={busy} note="Transfer stock is unavailable for sale until destination receipt. Record each arrival separately; the remainder stays in transit." onSubmit={data => run('transfer.send', { itemId: text(data, 'itemId'), fromLocationId: text(data, 'fromLocationId'), toLocationId: text(data, 'toLocationId'), transitLocationId: text(data, 'transitLocationId'), quantity: text(data, 'quantity'), reason: text(data, 'reason') })}><Select label="Item" name="itemId" rows={records(state, 'items').filter(item => !item.archived)} /><Select label="Source bin" name="fromLocationId" rows={bins} /><Select label="Destination bin" name="toLocationId" rows={bins} /><Select label="Transit location" name="transitLocationId" rows={transit} /><Field label="Quantity (base units)" name="quantity" inputMode="decimal" /><Field label="Transfer reason" name="reason" /></Form>
    {!records(state, 'transfers').length ? <Empty>{transit.length ? 'No transfers yet. Send one with the form above; the stock rides in the in-transit location until it is received.' : 'No transfers. Add an in-transit location in Stock before dispatching.'}</Empty> : <Table numeric={[3]} headings={['Item', 'From → to', 'In-transit location', 'Quantity', 'Status', 'Sent', '']}>
      {records(state, 'transfers').map(transfer => <tr id={`document-${transfer.id}`} key={transfer.id}><td><ItemName state={state} id={transfer.itemId} /></td><td>{label(locations, transfer.fromLocationId)} → {label(locations, transfer.toLocationId)}</td><td>{label(locations, transfer.transitLocationId)}</td><td>{transfer.quantity} {unit(state, transfer.itemId)}<small>{receivedQuantity(transfer)} received · {difference(transfer.quantity, receivedQuantity(transfer))} still in transit</small></td><td><Badge>{words(transfer.status)}</Badge></td><td><span className="nowrap">{when(transfer.createdAt)}</span>{transfer.reason && <small>{transfer.reason}</small>}</td><td>{transfer.status === 'transit' ? <button disabled={busy} onClick={() => run('transfer.receive', { transferId: transfer.id, version: transfer.version })}>Confirm full destination receipt</button> : '—'}</td></tr>)}
    </Table>}{records(state, 'transfers').filter(transfer => transfer.status === 'transit').map(transfer => <div key={transfer.id}><Form title={`Receive transfer: ${label(locations, transfer.fromLocationId)} → ${label(locations, transfer.toLocationId)}`} submit="Record destination receipt" busy={busy} note={`${difference(transfer.quantity, receivedQuantity(transfer))} ${unit(state, transfer.itemId)} still in transit. Enter only what physically arrived.`} onSubmit={data => run('transfer.receive', { transferId: transfer.id, version: transfer.version, quantity: text(data, 'quantity') })}><Field label="Received quantity (base units)" name="quantity" inputMode="decimal" /></Form>{transfer.status === 'transit' && <Form title={`Arrival promise: ${label(locations, transfer.fromLocationId)} → ${label(locations, transfer.toLocationId)}`} submit="Save transfer arrival" busy={busy} onSubmit={data => run('transfer.promise', { transferId: transfer.id, version: transfer.version, expectedDate: text(data, 'expectedDate'), reason: text(data, 'reason') })}><Field label="Transfer arrival date" name="expectedDate" type="date" defaultValue={transfer.expectedDate || ''} /><Field label="Transfer arrival reason" name="reason" /></Form>}</div>)}<WarehouseSlotting state={state} run={run} busy={busy} /></>
}

export function Counts({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const counts = records(state, 'counts'), locations = records(state, 'locations')
  const holds = new Map(counts.filter(count => count.awaitingRecount).map(count => [count.locationId, count.id]))
  const replaced = new Set(counts.map(count => count.supersedes))
  const recountStarted = new Set(counts.map(count => count.recountOf))
  return <><div className="page-title"><h1>Counts</h1></div><Stocktakes state={state} run={run} busy={busy} />
    <Form title="Capture bin count frontier" submit="Begin count" busy={busy} note="A variance holds the bin until a recount. A movement after capture requires a fresh count before approval." onSubmit={data => run('count.capture', { locationId: text(data, 'locationId') })}>
      <Select label="Bin" name="locationId" rows={locations.filter(location => location.kind === 'bin' && !holds.has(location.id))} />
    </Form>
    {!counts.length && <Empty>No counts captured.</Empty>}
    {counts.map(count => {
      const hold = holds.get(count.locationId)
      const superseded = count.awaitingRecount ? recountStarted.has(count.id) : replaced.has(count.id)
      const open = !['posted', 'matched', 'recounted'].includes(count.status) && !superseded
      const canRecord = open && (!hold || count.recountOf === hold)
      const status = count.awaitingRecount ? 'Awaiting recount' : superseded && count.status !== 'posted' ? 'Replaced by a recount' : words(count.status)
      return <section id={`document-${count.id}`} className="panel" key={count.id}>
        <h2>{label(locations, count.locationId)}</h2>
        <Facts values={[{ label: 'Captured', value: when(count.createdAt) }, { label: 'Status', value: status }, { label: 'Captured movements', value: count.frontierCount }, ...(open ? [{ label: 'Frontier check', value: count.stale ? 'Movements changed; recount required' : 'Captured frontier is current' }] : []), { label: 'Version', value: count.version }, { label: 'Reason', value: count.reason || '—' }]} />
        {count.awaitingRecount && <p>Picks and stock moves are paused in this bin until the recount is completed.</p>}
        {count.status === 'matched' && <p>Count matches. The bin is open again and stock quantities are unchanged.</p>}
        <details><summary>Movement changes since capture</summary>{count.interveningMovements?.length ? <Table numeric={[2]} headings={['When', 'Item', 'Signed quantity', 'Source']}>{count.interveningMovements.map((movement: any) => <tr key={movement.id}><td><span className="nowrap">{when(movement.createdAt)}</span></td><td><ItemName state={state} id={movement.itemId} /></td><td>{fromMillionths(String(movement.quantity))} {unit(state, movement.itemId)}</td><td><a href={`#activity/${movement.id}`}>{sourceDocument(state, movement.documentId).name}</a></td></tr>)}</Table> : <Empty>No movements since capture.</Empty>}{count.removedMovementIds?.length > 0 && <p className="muted">{count.removedMovementIds.length} captured movements no longer exist in this bin’s history.</p>}</details>
        {canRecord && <CountRecord key={`${count.id}-${count.version}`} state={state} count={count} run={run} busy={busy} />}
        <Table numeric={[2, 3]} headings={['Item', 'Status', 'Captured expected', 'Physical quantity']}>{count.lines.map((line: any) => <tr key={`${line.itemId}-${line.status}`}><td><ItemName state={state} id={line.itemId} /></td><td>{words(line.status)}</td><td>{line.expected} {unit(state, line.itemId)}</td><td>{line.quantity} {unit(state, line.itemId)}</td></tr>)}</Table>
        {count.recountProblem && <p role="status">{count.recountProblem}</p>}
        {(canRecord || (open && count.awaitingRecount)) && <div className="actions">
          <button disabled={busy} onClick={() => run('count.recount', { countId: count.id })}>Capture a recount</button>
          {count.canApprove && !count.recountProblem && <button className="primary" disabled={busy || state.actor.role === 'agent'} onClick={() => run('count.approve', { countId: count.id, version: count.version })}>Approve version {count.version} adjustment</button>}
        </div>}
      </section>
    })}
  </>
}
