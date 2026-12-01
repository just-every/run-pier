import { useState } from 'react'
import { Badge, Empty, Facts, Field, Form, Table, text } from '../controls'
import { records, label, type PierState, type RunCommand, type RecordData } from '../api'
import { when } from '../display'

const retailerResponse: Record<string, string> = { A: 'Accepted (A)', E: 'Review required (E)', R: 'Rejected (R)' }

export function EdiDocuments({ state, run, busy, selected }: { state: PierState; run: RunCommand; busy: boolean; selected?: string }) {
  const [opened, setOpened] = useState('')
  const documents = records(state, 'ediDocuments').filter(d => !selected || d.ediOrderId === selected)
  const active = documents.find(d => d.id === opened)
  const readyToSend = active?.direction === 'outbound' && !active.attempted && ['prepared', 'unavailable'].includes(active.status)
  const canRecordSend = readyToSend && state.actor.role === 'owner' && ['855', '856'].includes(active.kind)
  return <section className="panel"><h2>EDI documents</h2>{!documents.length ? <Empty>Documents appear when an 850 is received, acknowledged, packed and dispatched.</Empty> : <Table headings={['Retailer / PO', 'Document', 'Due', 'Delivery', 'Retailer 997', '']}>
    {documents.map(d => <tr key={d.id}>
      <td>{label(records(state, 'ediPartners'), d.partnerId)}<small>{d.poNumber || records(state, 'ediOrders').find(o => o.id === d.ediOrderId)?.poNumber}</small></td>
      <td>{d.kind}<small>{d.control}</small></td>
      <td>{d.deadline ? when(d.deadline) : '—'}{d.onTime === true && <small>On time</small>}{d.onTime === false && <small>Sent late</small>}</td>
      <td><Badge>{d.externalSend ? 'Sent outside Pier' : d.status}</Badge>{d.sentAt && <small>Sent {when(d.sentAt)}</small>}<small>{d.detail || d.problem}</small></td>
      <td>{d.functionalAcknowledgment ? retailerResponse[d.functionalAcknowledgment.status] ?? d.functionalAcknowledgment.status ?? d.functionalAcknowledgment : d.sentAt && d.kind !== '997' ? 'Awaiting 997' : '—'}</td>
      <td><button onClick={() => setOpened(d.id)}>Open {d.kind}</button></td>
    </tr>)}
  </Table>}
  {active && <div className="record" key={active.id}>
    <h3>{active.kind} · {active.poNumber || records(state, 'ediOrders').find(o => o.id === active.ediOrderId)?.poNumber}</h3>
    {(active.detail || active.problem) && <p>{active.detail || active.problem}</p>}
    {active.kind === '810' && <p>Invoice {active.invoiceNumber} · USD {(Number(active.totalCents) / 100).toFixed(2)} · Actual shipment {records(state, 'shipments').find(s => s.id === active.shipmentId)?.reference}</p>}
    {active.externalSend && <Facts values={[
      { label: 'Transmitted outside Pier', value: <time dateTime={active.sentAt}>{active.sentAt}</time> },
      { label: 'Transmission receipt reference', value: active.externalSend.receiptReference },
    ]} />}
    <div className="actions">
      <a className="button" href={`/api/pier/edi/documents/${active.id}`} download>Download X12</a>
      <button disabled={busy || !readyToSend} onClick={() => run('edi.send', { documentId: active.id, version: active.version })}>Send {active.kind}</button>
    </div>
    {canRecordSend && <Form title="Record a send outside Pier" busy={busy} submit="Record external send"
      onSubmit={d => run('edi.send.record', { documentId: active.id, version: active.version, sentAt: text(d, 'sentAt').trim(), receiptReference: text(d, 'receiptReference') })}>
      <Field label="Actual transmission time" name="sentAt" hint="Use the time and zone from your provider receipt, for example 2026-12-01T14:30:00-05:00." spellCheck={false} />
      <Field label="Transmission receipt reference" name="receiptReference" maxLength={2000} />
    </Form>}
    <details><summary>Inspect X12 segments</summary><pre className="edi-x12">{active.x12?.replace(/~/g, '~\n')}</pre></details>
    {active.status === 'uncertain' && state.actor.role === 'owner' && <Form title="Reconcile bridge receipt" busy={busy} submit="Record verified bridge outcome" onSubmit={d => run('edi.send.reconcile', {documentId:active.id,version:active.version,outcome:text(d,'outcome'),reason:text(d,'reason'),providerId:text(d,'providerId'),sentAt:text(d,'sentAt')})}>
      <label className="field"><span>Verified bridge outcome</span><select name="outcome"><option value="accepted">Accepted by bridge</option><option value="not_received">Bridge confirms not received</option></select></label>
      <Field label="Bridge evidence" name="reason" /><Field label="Verified receipt ID" name="providerId" required={false} /><Field label="Verified send time (ISO with zone)" name="sentAt" required={false} />
    </Form>}
    {active.kind === '856' && <Labels state={state} run={run} busy={busy} document={active} />}
  </div>}
  </section>
}

function Labels({ state, run, busy, document }: { state: PierState; run: RunCommand; busy: boolean; document: RecordData }) {
  return <div><h3>Carton labels</h3><p>Each GS1-128 label uses the SSCC in this ASN. A reprint keeps its serial and contents. A print request does not confirm a physical label was printed.</p>{(document.cartons || []).map((carton: any) => {
    const printed = records(state, 'ediLabelEvents').some(e => e.documentId === document.id && e.sscc === carton.sscc)
    return <div className="record" key={carton.sscc}><h4>Carton {carton.number} · (00) {carton.sscc}</h4><img className="edi-barcode" src={`/api/pier/edi/labels/${document.id}/${carton.sscc}.svg`} alt={`GS1-128 SSCC ${carton.sscc}`} />
      <Form title={printed ? `Reprint carton ${carton.number}` : `Print carton ${carton.number}`} busy={busy} submit={printed ? 'Record reprint request' : 'Record print request'} onSubmit={d => run(printed ? 'edi.label.reprint' : 'edi.label.print', { documentId: document.id, sscc: carton.sscc, reason: text(d, 'reason') })}><Field label="Print reason" name="reason" defaultValue={printed ? '' : 'Initial carton label'} /></Form>
      <div className="actions"><a className="button" href={`/api/pier/edi/labels/${document.id}/${carton.sscc}`} target="_blank" rel="noreferrer">Open 4 × 6 print sheet</a><a className="button" href={`/api/pier/edi/labels/${document.id}/${carton.sscc}.zpl`} download>Download Zebra ZPL</a></div></div>
  })}</div>
}
