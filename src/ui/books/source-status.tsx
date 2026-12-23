import { Amount, Facts } from '../controls'
import { type PierState, records } from '../api'
import { connections, jobs, posting, type BookJob } from './model'
import { ReceiptClosure } from './receipt-closure'

const ids = (rows: { id: string }[]) => new Set(rows.map(row => row.id))
/** Everything the books hold, or wait for, about one order: Pier's own documents and those the owner wrote. */
function orderJobs(state: PierState, orderId: string) {
  const invoices = ids(records(state, 'invoices').filter(i => i.orderId === orderId)), shipments = ids(records(state, 'shipments').filter(s => s.orderId === orderId))
  const sources: Record<string, Set<string>> = {
    order: new Set([orderId]), invoice: invoices, shipment: shipments,
    invoiceCredit: ids(records(state, 'invoiceCredits').filter(c => invoices.has(c.invoiceId))),
    invoicePayment: ids(records(state, 'invoicePayments').filter(p => invoices.has(p.invoiceId))),
  }
  const returned = ids(records(state, 'returns').filter(r => shipments.has(r.shipmentId)))
  return jobs(state).filter(job => sources[job.sourceKind]?.has(job.sourceId) || job.key.startsWith('uncredited:') && returned.has(job.sourceId))
}
function receiptJobs(state: PierState, receiptId: string, poId?: string) {
  const bills = ids(records(state, 'supplierBills').filter(b => b.poId === poId))
  return jobs(state).filter(job => job.sourceKind === 'receipt' && job.sourceId === receiptId || job.sourceKind === 'supplierBill' && bills.has(job.sourceId))
}
function title(job: BookJob) {
  if (job.key.startsWith('unbilled:')) return 'Goods without an invoice'
  if (job.key.startsWith('uncredited:')) return 'Return without a credit note'
  if (job.key.startsWith('native-void:')) return 'Voided invoice'
  return { bill: 'Supplier bill', journal: 'Cost of goods', credit: 'Credit note', payment: 'Payment' }[job.kind as string] ?? 'Sales invoice'
}

export function SourceBooks({ state, sourceId, sourceKind }: { state: PierState; sourceId: string; sourceKind: 'order' | 'receipt' }) {
  const receipt = sourceKind === 'receipt' ? records(state, 'receipts').find(r => r.id === sourceId) : undefined
  const rows = sourceKind === 'order' ? orderJobs(state, sourceId) : receiptJobs(state, sourceId, receipt?.poId)
  if (!rows.length && !receipt) return null
  return <div className="record">{receipt && <ReceiptClosure state={state} receiptId={receipt.id} />}<h3>Books</h3>{rows.map(job => <Facts key={job.id} values={[
    {label: title(job), value: job.reference},
    {label: 'Posting', value: posting(job)},
    ...(job.wait && job.reason ? [{label: 'Why', value: job.reason}] : []),
    ...(!job.wait && ['invoice', 'bill'].includes(job.kind) ? [{label: job.kind === 'bill' ? 'Paid in Pantry' : 'Received in Pantry', value: <Amount value={job.paid} unknown="Not checked" />}, {label: 'Open USD', value: <Amount value={job.open} unknown="Not checked" />}] : []),
    ...(job.kind === 'bill' ? [{label:'Receipt evidence',value:job.received&&job.status==='reconciled'?'Received · payable closed':job.readyToPay?'Received · ready to pay in linked Pantry evidence':job.received?'Matched in Pantry':'Awaiting receipt confirmation'}] : []),
  ]} />)}<a href="#books">Open books and review queue</a></div>
}

/** One line under a document written in Pier: whether Pantry has it, and if not, why. */
export function InBooks({ state, jobKey, waiting }: { state: PierState; jobKey: string; waiting?: string }) {
  if (!connections(state).some(row => row.enabled)) return null
  const job = jobs(state).find(row => row.key === jobKey), detail = job ? (job.status === 'skipped' ? job.resolution : job.reason) : waiting
  if (!job && !waiting) return null
  return <p>Books: {job ? <>{posting(job)}{detail && ` · ${detail}`}</> : detail}{job && ['review', 'uncertain'].includes(job.status) && <> <a href="#books">Open the review queue</a></>}</p>
}
