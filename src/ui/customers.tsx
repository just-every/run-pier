import { records, label, type PierState, type RunCommand } from './api'
import { Amount, Field, Form, Select, Table, text } from './controls'
export function Customers({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  if (state.actor.role !== 'owner') return null
  const customers = records(state, 'parties').filter(c => c.kind === 'customer'), reps = records(state, 'salesReps')
  const hasBusinessProfile = records(state, 'businessProfile').some(b => b.id === 'business')
  const retainedStatements = records(state, 'salesDocuments').filter(d => d.kind === 'customer-statement' && !d.copyOf && !d.privacyErasedAt).reverse()
  return <section className="panel customer-workbench"><h2>Customers and receivables</h2><p>Native invoice balances, credit notes and verified payments, grouped by currency. Aging uses UTC dates and counts an invoice due today as current. Negative balances are current customer credit. Connected ledger reconciliation and refunds remain pending.</p>
    <Form title="Customer contacts and terms" submit="Save customer profile" busy={busy} onSubmit={data => { const customer = customers.find(c => c.id === text(data, 'customerId'))!; return run('customer.profile', { customerId: customer.id, version: customer.version, contacts: text(data, 'contacts').split('\n').filter(Boolean), addresses: text(data, 'addresses').split('\n').filter(Boolean), paymentTerms: { kind: text(data, 'terms') }, reason: text(data, 'reason') }) }}><Select label="Profile customer" name="customerId" rows={customers} /><label className="field"><span>Contacts (one per line)</span><textarea name="contacts" /></label><label className="field"><span>Addresses (one per line)</span><textarea name="addresses" /></label><label className="field"><span>Default payment terms</span><select name="terms"><option value="dueReceipt">Due on receipt</option><option value="net15">Net 15</option><option value="net30">Net 30</option><option value="net60">Net 60</option><option value="eom">End of month</option></select></label><Field label="Customer profile reason" name="reason" /></Form>
    <Form title="Add sales representative" submit="Save sales representative" busy={busy} onSubmit={data => run('salesRep.save', { name: text(data, 'name'), kind: text(data, 'kind'), operatorId: text(data, 'operatorId') })}><Field label="Representative name" name="name" /><label className="field"><span>Representative kind</span><select name="kind"><option value="outside">Outside rep without sign-in</option><option value="operator">Pier operator</option></select></label><Select label="Pier operator (for operator reps)" name="operatorId" rows={state.people || []} required={false} /></Form>
    <Form title="Assign customer representative" submit="Save customer representative" busy={busy} onSubmit={data => { const customer = customers.find(c => c.id === text(data, 'customerId'))!; return run('customer.rep', { customerId: customer.id, version: customer.version, salesRepId: text(data, 'salesRepId'), reason: text(data, 'reason') }) }}><Select label="Represented customer" name="customerId" rows={customers} /><Select label="Default representative" name="salesRepId" rows={reps} /><Field label="Representative assignment reason" name="reason" /></Form>
    <Form title="Reassign order representative" submit="Save order representative" busy={busy} onSubmit={data => { const order = records(state, 'orders').find(o => o.id === text(data, 'orderId'))!; return run('order.salesRep', { orderId: order.id, version: order.version, salesRepId: text(data, 'salesRepId'), reason: text(data, 'reason') }) }}><Select label="Representative order" name="orderId" rows={records(state, 'orders').map(o => ({ ...o, label: o.reference }))} /><Select label="Order representative" name="salesRepId" rows={reps} /><Field label="Order reassignment reason" name="reason" /></Form>
    {records(state, 'customerProfiles').map(profile => {
      const customer = customers.find(c => c.id === profile.customerId)
      const statements = retainedStatements.filter(d => d.recordId === profile.customerId)
      return <details key={profile.customerId}>
        <summary>{customer?.name} · {label(reps, customer?.salesRepId)}</summary>
        {customer?.contacts?.map((contact: string) => <p key={contact}>{contact}</p>)}
        {customer?.addresses?.map((address: string) => <p key={address}>{address}</p>)}
        <Table headings={['Currency', 'Current', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days', 'Balance']} numeric={[1, 2, 3, 4, 5, 6]}>
          {Object.entries(profile.aging).map(([currency, buckets]: [string, any]) => <tr key={currency}><td>{currency}</td>{['current', '1-30', '31-60', '61-90', 'over90'].map(bucket => <td key={bucket}><Amount value={buckets[bucket]} currency={currency} /></td>)}<td><Amount value={profile.balance[currency]} currency={currency} /></td></tr>)}
        </Table>
        <Table headings={['Invoice', 'Due date', 'Representative', 'Open balance']} numeric={[3]}>
          {profile.invoices.map((i: any) => <tr key={i.invoiceId}><td>{i.reference}</td><td>{i.dueDate}</td><td>{i.salesRep?.name || 'Unassigned'}</td><td>{i.currency} <Amount value={i.balance} currency={i.currency} /></td></tr>)}
        </Table>
        <p>{profile.orderIds.length} native orders · {profile.shipmentIds.length} native shipments</p>
        {hasBusinessProfile
          ? <button type="button" disabled={busy} onClick={() => run('print.generate', { kind: 'customer-statement', sourceId: profile.customerId })}>Generate statement PDF</button>
          : <p>Add your company identity in <a href="#purchasing">Purchasing</a> to generate statements.</p>}
        {statements.map(statement => <p key={statement.id}>
          <a download={statement.filename} href={`/api/pier/sales-documents/${statement.id}.pdf`}>
            Download retained statement PDF · <time dateTime={statement.createdAt}>{statement.createdAt.replace('T', ' ').slice(0, 19)} UTC</time>
          </a>
        </p>)}
      </details>
    })}
  </section>
}
