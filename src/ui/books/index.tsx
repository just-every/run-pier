import { Facts } from '../controls'
import { BookConnectionForm, BookConnections, PantryIntro } from './connection'
import { SupplierBills } from './supplier-bills'
import { BookDocuments } from './documents'
import { BookReview } from './review'
import { ReceiptClosures } from './receipt-closure'
import { connections, jobs, needsReview, type BooksProps } from './model'

export function Books(props: BooksProps & { section?: string }) {
  const { state, run, busy } = props
  const owner = state.actor.role === 'owner'
  const purchasing = state.actor.role === 'buyer' && !state.actor.permissions && state.actor.visibility?.costs !== false
  const purchase = props.section?.startsWith('purchase-')
  const invoices = <SupplierBills {...props} billId={purchase ? undefined : props.section} poId={purchase ? props.section?.slice(9) : undefined} />
  if (!owner) return <>
    <div className="page-title"><h1>Books</h1></div>
    <p className="muted">The owner manages the Pantry connection, sync and accounting exports.</p>
    {(purchasing || state.actor.role === 'agent' && !state.actor.permissions) && invoices}
  </>
  const rows = jobs(state)
  const connected = connections(state).some(row => row.enabled)
  // Connecting needs the whole explanation, so every connect or reconnect opens Books settings.
  const edit = () => { window.location.hash = 'books/settings' }
  if (props.section === 'settings') return <>
    <div className="page-title"><div><h1>Books settings</h1><p className="muted">Pantry connection and posting accounts</p></div><a className="button" href="#books">Back to Books</a></div>
    <PantryIntro />
    <BookConnectionForm {...props} connection={connections(state)[0]} close={() => { window.location.hash = 'books' }} />
    <section className="panel"><h2>Connection status</h2><p>{!connected ? 'Pantry is not connected.' : connections(state)[0]?.problem ? 'Connection broken: Pier is not sending to Pantry.' : 'Connected to Pantry with an integration credential.'}</p>{connections(state)[0]?.problem && <p className="error">{connections(state)[0].problem}</p>}{connected && <button disabled={busy} onClick={() => void run('book.disconnect', {})}>Disconnect</button>}</section>
  </>
  return <>
    <div className="page-title"><div><h1>Books</h1><p className="muted">Accounting documents, payments and reconciliation</p></div><div className="actions"><a className="button" href="#books/settings">Books settings</a><button className="primary" disabled={busy || !connected} onClick={() => void run('book.sync', {})}>{busy ? 'Working…' : 'Sync now'}</button></div></div>
    <Facts values={[{ label: 'Posted', value: rows.filter(job => job.status === 'posted').length }, { label: 'Reconciled', value: rows.filter(job => job.status === 'reconciled').length }, { label: 'In review', value: rows.filter(needsReview).length }, { label: 'Pending', value: rows.filter(job => job.status === 'pending').length }]} />
    <ReceiptClosures {...props} />
    {invoices}
    <BookReview {...props} />
    <BookConnections {...props} edit={edit} />
    <BookDocuments {...props} />
    <section className="panel"><h2>Accounting exports</h2><p>Download documents for your accountant or manual import. An export does not confirm a posting or reconcile a document.</p><div className="actions"><a className="button" href="/api/pier/books/export.csv" download>Download CSV</a><a className="button" href="/api/pier/books/export.iif" download>Download QuickBooks Desktop IIF</a></div><p className="muted">IIF is for QuickBooks Desktop. For QuickBooks Online, review the CSV with your accountant and map it for manual import. Direct QuickBooks Online and Xero connections are pending owner app authorization; their adapters have fixture tests only.</p></section>
  </>
}
