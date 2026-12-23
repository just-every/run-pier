import { useState } from 'react'
import { itemLabel, records, label, type PierState, type RecordData, type RunCommand } from './api'
import { Amount, Empty, Field, Form, Select, Table, text } from './controls'


function CreditPolicy({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const [customerId, selectCustomer] = useState('')
  const customers = records(state, 'parties').filter(c => c.kind === 'customer')
  const customer = customers.find(c => c.id === customerId)
  return <Form title="Customer credit policy" submit="Save credit policy" busy={busy} disabled={!customer}
    note="The limit compares open invoice balances plus the new order total in USD. Overdue invoices are assessed by UTC due date."
    onSubmit={data => customer && run('customer.creditPolicy', {
      customerId: customer.id, version: customer.version,
      creditLimit: text(data, 'creditLimit').trim() || null,
      holdOverdue: data.has('holdOverdue'),
      reason: text(data, 'reason'),
    })}>
    <Select label="Credit policy customer" name="customerId" rows={customers} value={customerId} onChange={selectCustomer} />
    {customer && <div key={customer.id + ':' + customer.version}>
      <Field label="Credit limit (USD)" name="creditLimit" inputMode="decimal" required={false} defaultValue={customer.creditPolicy?.creditLimit ?? ''} hint="Leave blank for no credit limit." />
      <label className="field"><span><input type="checkbox" name="holdOverdue" defaultChecked={customer.creditPolicy?.holdOverdue === true} /> Hold orders with overdue invoices</span></label>
      <Field label="Credit policy reason" name="reason" />
    </div>}
  </Form>
}

const termsLabels: Record<string, string> = { dueReceipt: 'Due on receipt', net15: 'Net 15', net30: 'Net 30', net60: 'Net 60', eom: 'End of month' }

function paymentTerms(terms: RecordData['paymentTerms']) {
  if (!terms) return 'No payment terms on file'
  if (terms.kind === 'earlyDiscount') return `${terms.discountPercent}% within ${terms.withinDays} days, net ${terms.netDays}`
  return termsLabels[terms.kind] ?? 'No payment terms on file'
}

function CustomerHistory({ state, customer }: { state: PierState; customer: RecordData }) {
  const orders = records(state, 'orders').filter(order => order.customerId === customer.id)
  const ordersById = new Map(orders.map(order => [order.id, order]))
  const shipments = records(state, 'shipments').filter(shipment => ordersById.has(shipment.orderId))
  const contacts = [...new Set<string>([customer.email, ...(customer.contacts ?? [])].filter(Boolean))]
  return <details>
    <summary>{customer.name}</summary>
    <h2>Contacts</h2>
    {contacts.length ? <ul>{contacts.map(contact => <li key={contact}>{contact}</li>)}</ul> : <Empty>No contacts on file.</Empty>}
    <h2>Payment terms</h2>
    <p>{paymentTerms(customer.paymentTerms)}</p>
    <h2>Order history</h2>
    {orders.length ? <ul>{orders.map(order => <li key={order.id}>
      <strong>{order.reference}</strong>{order.createdAt && <> · {order.createdAt.slice(0, 10)}</>}{order.promiseDate && <> · Promised {order.promiseDate}</>}
      <ul>{order.lines.map((line: RecordData) => <li key={line.id}>{itemLabel(state, line.itemId)} · {line.quantity} ordered · {line.dispatched} shipped{line.cancelled !== '0' && <> · {line.cancelled} cancelled</>}</li>)}</ul>
    </li>)}</ul> : <Empty>No orders on file.</Empty>}
    <h2>Shipment history</h2>
    {shipments.length ? <ul>{shipments.map(shipment => <li key={shipment.id}>
      <strong>{shipment.reference}</strong> · {ordersById.get(shipment.orderId)?.reference}{shipment.createdAt && <> · {shipment.createdAt.slice(0, 10)}</>}
      <ul>{shipment.lines.map((line: RecordData) => <li key={line.id}>{itemLabel(state, line.itemId)} · {line.quantity} shipped</li>)}</ul>
    </li>)}</ul> : <Empty>No shipments on file.</Empty>}
  </details>
}

export function Customers({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const customers = records(state, 'parties').filter(c => c.kind === 'customer'), reps = records(state, 'salesReps')
  if (state.customerScoped) return <section className="panel customer-workbench">
    <h1>Customers</h1>
    {customers.length ? customers.map(customer => <CustomerHistory key={customer.id} customer={customer} state={state} />) : <Empty>No customers are assigned to you.</Empty>}
  </section>
  if (state.actor.role !== 'owner') return null
  return <section className="panel customer-workbench"><h2>Customers and receivables</h2><p>Native invoice balances, credit notes and verified payments, grouped by currency. Aging uses UTC dates and counts an invoice due today as current. Negative balances are current customer credit. With Pantry connected, Books shows which of these invoices, credit notes and payments your ledger holds. Pier pays no refunds: send one from Stripe or your bank.</p>
    <CreditPolicy state={state} run={run} busy={busy} />
    <Form title="Customer contacts and terms" submit="Save customer profile" busy={busy} onSubmit={data => { const customer = customers.find(c => c.id === text(data, 'customerId'))!; return run('customer.profile', { customerId: customer.id, version: customer.version, contacts: text(data, 'contacts').split('\n').filter(Boolean), addresses: text(data, 'addresses').split('\n').filter(Boolean), paymentTerms: { kind: text(data, 'terms') }, reason: text(data, 'reason') }) }}><Select label="Profile customer" name="customerId" rows={customers} /><label className="field"><span>Contacts (one per line)</span><textarea name="contacts" /></label><label className="field"><span>Addresses (one per line)</span><textarea name="addresses" /></label><label className="field"><span>Default payment terms</span><select name="terms"><option value="dueReceipt">Due on receipt</option><option value="net15">Net 15</option><option value="net30">Net 30</option><option value="net60">Net 60</option><option value="eom">End of month</option></select></label><Field label="Customer profile reason" name="reason" /></Form>
    <Form title="Add sales representative" submit="Save sales representative" busy={busy} onSubmit={data => run('salesRep.save', { name: text(data, 'name'), kind: text(data, 'kind'), operatorId: text(data, 'operatorId') })}><Field label="Representative name" name="name" /><label className="field"><span>Representative kind</span><select name="kind"><option value="outside">Outside rep without sign-in</option><option value="operator">Pier operator</option></select></label><Select label="Pier operator (for operator reps)" name="operatorId" rows={state.people || []} required={false} /></Form>
    <Form title="Assign customer representative" submit="Save customer representative" busy={busy} onSubmit={data => { const customer = customers.find(c => c.id === text(data, 'customerId'))!; return run('customer.rep', { customerId: customer.id, version: customer.version, salesRepId: text(data, 'salesRepId'), reason: text(data, 'reason') }) }}><Select label="Represented customer" name="customerId" rows={customers} /><Select label="Default representative" name="salesRepId" rows={reps} /><Field label="Representative assignment reason" name="reason" /></Form>
    <Form title="Reassign order representative" submit="Save order representative" busy={busy} onSubmit={data => { const order = records(state, 'orders').find(o => o.id === text(data, 'orderId'))!; return run('order.salesRep', { orderId: order.id, version: order.version, salesRepId: text(data, 'salesRepId'), reason: text(data, 'reason') }) }}><Select label="Representative order" name="orderId" rows={records(state, 'orders').map(o => ({ ...o, label: o.reference }))} /><Select label="Order representative" name="salesRepId" rows={reps} /><Field label="Order reassignment reason" name="reason" /></Form>
    {records(state, 'customerProfiles').map(profile => { const customer = customers.find(c => c.id === profile.customerId); return <details key={profile.customerId}><summary>{customer?.name} · {label(reps, customer?.salesRepId)}</summary>{customer?.contacts?.map((contact: string) => <p key={contact}>{contact}</p>)}{customer?.addresses?.map((address: string) => <p key={address}>{address}</p>)}<Table headings={['Currency', 'Current', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days', 'Balance']} numeric={[1, 2, 3, 4, 5, 6]}>{Object.entries(profile.aging).map(([currency, buckets]: [string, any]) => <tr key={currency}><td>{currency}</td>{['current', '1-30', '31-60', '61-90', 'over90'].map(bucket => <td key={bucket}><Amount value={buckets[bucket]} /></td>)}<td><Amount value={profile.balance[currency]} /></td></tr>)}</Table><Table headings={['Invoice', 'Due date', 'Representative', 'Open balance']} numeric={[3]}>{profile.invoices.map((i: any) => <tr key={i.invoiceId}><td>{i.reference}</td><td>{i.dueDate}</td><td>{i.salesRep?.name || 'Unassigned'}</td><td>{i.currency} <Amount value={i.balance} /></td></tr>)}</Table><p>{profile.orderIds.length} native orders · {profile.shipmentIds.length} native shipments</p></details> })}
  </section>
}
