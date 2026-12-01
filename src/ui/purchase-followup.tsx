import { useState } from 'react'
import { ReplenishmentFollowThrough } from './replenishment-comparison';
import { type PierState, type RecordData, type RunCommand } from './api'
import { Amount, Facts, Field, Form, Table, text } from './controls'
import { day, ItemName, money, when } from './display'
import { PurchaseSend } from './purchase-send'
import { Correspondence } from './correspondence'
import type { ShortShipReview } from '../pier/purchase-short-ship'

function SupplierShortShip({ state, po, run, busy }: { state: PierState; po: RecordData; run: RunCommand; busy: boolean }) {
  const review: ShortShipReview | undefined = po.shortShipReview
  const source = po.shortShipSource
  const [fileError, setFileError] = useState('')
  const canPrepare = po.status === 'committed' && !po.dropshipId && !po.pendingSupplierChange && !review?.approval
  const canApprove = canPrepare && po.destinationWarehouse && po.version === review?.poVersion
  return <>
    {source && <p>Follow-on for <a href={`#purchasing/${source.poId}`}>{source.reference}</a>.</p>}
    {canPrepare && !po.destinationWarehouse && <p>Assign a receiving warehouse before reviewing a supplier shipment notice.</p>}
    {canPrepare && po.destinationWarehouse && <Form key={po.id}
      title="Review a supplier shipment notice" submit="Compare customer promises" busy={busy}
      note="Upload an original 004010 X12 856 for untracked each-unit items. The review checks listed items and uses the PO delivery date for that supply."
      onSubmit={async data => {
        const file = data.get('notice') as File
        setFileError('')
        if (file.size > 1024 * 1024) { setFileError('Choose an X12 file up to 1 MiB.'); return false }
        let x12: string
        try { x12 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()) }
        catch { setFileError('Choose an X12 file with valid UTF-8 text.'); return false }
        return run('po.shortShip.prepare', { poId: po.id, version: po.version, x12,
          senderId: text(data, 'senderId'), receiverId: text(data, 'receiverId'), promiseDate: text(data, 'promiseDate') })
      }}>
      <Field label="X12 856 file" name="notice" type="file" accept=".x12,.edi,.txt" />
      <Field label="Supplier sender ID" name="senderId" defaultValue={review?.notice.senderId} />
      <Field label="Pier receiver ID" name="receiverId" defaultValue={review?.notice.receiverId} />
      <Field label="Follow-on delivery date" name="promiseDate" type="date" defaultValue={review?.promiseDate} />
      {fileError && <p role="alert">{fileError}</p>}
    </Form>}
    {review && <section className="panel" aria-label="Supplier short-shipment review">
      <h3>Supplier short-shipment review</h3>
      <Facts values={[
        { label: '856 shipment reference', value: review.notice.shipmentReference },
        { label: 'Interchange / transaction', value: `${review.notice.interchangeControl} / ${review.notice.transactionControl}` },
        { label: 'Original supply due', value: day(review.arrivalDate) },
        { label: 'Follow-on delivery date', value: day(review.promiseDate) },
      ]} />
      <Table headings={['Item', 'Remaining on PO', 'Quantity on 856', 'Already received from 856', 'Shortfall', 'Unit price USD']} numeric={[1, 2, 3, 4, 5]}>{review.lines.map(line =>
        <tr key={line.poLineId}><td><ItemName state={state} id={line.itemId} /></td><td>{line.expected}</td><td>{line.noticed}</td><td>{line.alreadyReceived}</td><td>{line.short}</td><td><Amount value={line.price} /></td></tr>
      )}</Table>
      <h4>Open customer promises</h4>
      {review.promises.length ? <Table headings={['Order', 'Item', 'Promise', 'Open units', 'Reserved stock', 'Units at risk before → after notice', 'Coverage']} numeric={[3, 4]}>{review.promises.map(promise =>
        <tr key={promise.orderLineId}><td>{promise.reference}</td><td><ItemName state={state} id={promise.itemId} /></td><td>{promise.promiseDate ? day(promise.promiseDate) : 'No date'}</td><td>{promise.outstanding}</td><td>{promise.reserved}</td><td>{promise.previouslyAtRisk} → {promise.atRisk}</td><td>{{ stock: 'Covered by reserved stock', risk: 'At risk', inbound: 'Expected from inbound supply' }[promise.status]}</td></tr>
      )}</Table> : <p>No open customer lines match the notice.</p>}
      {review.approval ? <p>Approved follow-on <a href={`#purchasing/${review.approval.poId}`}>{review.approval.reference}</a> · due {day(review.promiseDate)}.</p>
        : review.purchase && canApprove ? <Form key={review.id} title="Approve the dated follow-on" submit="Approve and commit follow-on PO" busy={busy}
          note={`The revised original totals USD ${money(review.purchase.revisedSpend)}. The separate follow-on totals USD ${money(review.purchase.spend)}, with zero freight, duty and tax. Supplier sending requires separate approval.`}
          onSubmit={data => run('po.shortShip.approve', { poId: po.id, version: review.poVersion, reviewId: review.id, confirm: data.get('confirm') === 'on' })}>
          <label className="check"><input name="confirm" type="checkbox" required />Approve this exact purchase and reduce the original PO by the shortfall</label>
        </Form> : review.purchase ? <p>The purchase changed since this review. Prepare a new review before approving the follow-on.</p>
          : review.purchaseBlock ? <p>Follow-on unavailable. {review.purchaseBlock.message}</p> : <p>This notice has no shortfall to buy.</p>}
    </section>}
  </>
}

export function PurchaseFollowup({ state, po, run, busy }: { state: PierState; po: RecordData; run: RunCommand; busy: boolean }) {
  const supplier = state.parties.find((p: any) => p.id === po.supplierId)
  const cost = po.expectedLandedCost
  const authorized = ['owner', 'buyer'].includes(state.actor.role)
  const canReviewShortShip = state.actor.role === 'owner' || state.actor.role === 'buyer' && !state.actor.permissions && state.actor.visibility?.costs !== false
  return <><ReplenishmentFollowThrough state={state} po={po} run={run} busy={busy} /><Facts values={[{ label: 'Receiving warehouse', value: po.destinationWarehouse || 'Any receiving warehouse' }, { label: 'Expected landed total USD', value: <Amount value={cost?.total} unknown={state.actor.role === 'agent' ? 'Hidden by your role' : 'Unvalued'} /> }, { label: 'Freight / duty estimate USD', value: state.actor.role === 'agent' ? 'Hidden by your role' : `${cost?.freight || '0'} / ${cost?.duty || '0'}` }, { label: 'Supplier confirmation', value: po.confirmation ? day(po.confirmation.promiseDate) : 'Awaiting confirmation' }]} />
    {canReviewShortShip && <SupplierShortShip key={po.id} state={state} po={po} run={run} busy={busy} />}
    {po.status === 'draft' && <button disabled={busy || !authorized} onClick={() => run('po.delete', { poId: po.id, version: po.version })}>Delete uncommitted draft</button>}
    {po.status === 'committed' && <>
      <PurchaseSend state={state} po={po} run={run} busy={busy} />
      <Form key={`send-${po.id}-${po.version}`} title="Send purchase order to supplier" submit="Approve recipient and send PO" busy={busy} disabled={!authorized} note="Review this exact purchase order and landed-cost estimate above. Approve the recipient and bounded confirmation reminders." onSubmit={data => run('po.send', { poId: po.id, version: po.version, recipient: text(data, 'recipient'), chaseEveryDays: text(data, 'chaseEveryDays'), maxChases: text(data, 'maxChases'), confirm: data.get('confirm') === 'on' })}>
        <Field label="Supplier email" name="recipient" type="email" defaultValue={supplier?.email || po.chasePolicy?.recipient} />
        <Field label="Chase every (days)" name="chaseEveryDays" type="number" min="1" max="30" defaultValue="3" />
        <Field label="Maximum confirmation chases" name="maxChases" type="number" min="0" max="5" defaultValue="2" />
        <label className="check"><input name="confirm" type="checkbox" required />Approve this exact PO, recipient and scheduled messages</label>
      </Form>
      {po.chasePolicy && <button disabled={busy || !authorized || po.chasePolicy.enabled === false} onClick={() => run('po.pauseChases', { poId: po.id, version: po.version })}>Stop supplier chases</button>}
      <Form key={`confirm-${po.id}-${po.version}`} title="Record supplier confirmation or new date" submit="Approve confirmed date" busy={busy} disabled={!authorized} note="Paste the supplier’s actual reply and its message reference. This approves the date change; customers with an authorized promise policy are updated." onSubmit={data => run('po.confirm', { poId: po.id, version: po.version, promiseDate: text(data, 'promiseDate'), source: text(data, 'source'), body: text(data, 'body'), confirm: data.get('confirm') === 'on' })}>
        <Field label="Confirmed delivery date" name="promiseDate" type="date" defaultValue={po.promiseDate} />
        <Field label="Supplier message reference" name="source" hint="For example, the message ID or a reference to the supplier email." />
        <label className="field"><span>Supplier reply</span><textarea aria-label="Supplier reply" name="body" required maxLength={2000} rows={4} /></label>
        <label className="check"><input name="confirm" type="checkbox" required />Approve this supplier date and authorized customer updates</label>
      </Form>
      <Form title="Record supplier reply" submit="Save correspondence" busy={busy} disabled={!authorized} onSubmit={data => run('po.reply', { poId: po.id, version: po.version, source: text(data, 'source'), body: text(data, 'body') })}><Field label="Reply message reference" name="source" /><Field label="Reply text" name="body" /></Form>
    </>}
    {po.supplierReplies?.length > 0 && <section className="panel"><h3>Supplier replies</h3>{po.supplierReplies.map((r: any) => <div className="record" key={r.id}><strong>{r.source}</strong><small>{when(r.at)}</small><p>{r.body}</p></div>)}</section>}
    <Correspondence state={state} recordId={po.id} run={run} busy={busy} />
  </>
}
