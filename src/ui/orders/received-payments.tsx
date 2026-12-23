import { records, type PierState, type RunCommand } from '../api';
import { InBooks } from '../books/source-status';
import { Amount, Field, Form, Select, Table, text } from '../controls';

const methods: Record<string, string> = { 'bank-transfer': 'Bank transfer', check: 'Check', cash: 'Cash', other: 'Other' };

export function ReceivedPayments({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const invoices = records(state, 'invoices'), payments = records(state, 'invoicePayments');
  const open = invoices.filter(i => i.status === 'authorized' && Number(i.balance) > 0);
  const customer = (id: string) => records(state, 'parties').find(p => p.id === id)?.name;
  return <>
    <Form title="Record a payment you received" submit="Record payment" busy={busy} disabled={!open.length}
      note="For money that reached your bank or your hand. Enter what the bank line says. For one transfer that covers several invoices, record each invoice's part. Pier enters the payment in Pantry with its invoice, so do not enter it there yourself as well."
      onSubmit={d => {
        const invoice = open.find(i => i.id === text(d, 'invoiceId'));
        return invoice && run('payment.received', { invoiceId: invoice.id, version: invoice.version, amount: text(d, 'amount').trim(), receivedOn: text(d, 'receivedOn'), method: text(d, 'method'), reference: text(d, 'reference') });
      }}>
      <Select label="Paid invoice" name="invoiceId" rows={open.map(i => ({ ...i, label: `${i.reference} · ${customer(i.customerId)} · open ${i.currency} ${String(i.balance).slice(0, -10)}` }))}/>
      <Field label="Amount that arrived" name="amount" inputMode="decimal"/>
      <Field label="Date the money arrived" name="receivedOn" type="date"/>
      <label className="field"><span>How it was paid</span><select name="method" aria-label="How it was paid">{Object.entries(methods).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
      <Field label="Bank line, check number or receipt" name="reference"/>
    </Form>
    {payments.length > 0 && <section className="panel"><h2>Payments received</h2><Table headings={['Date', 'Invoice', 'Amount', 'Evidence', '']}>
      {payments.map(payment => <tr key={payment.id}><td>{payment.receivedOn ?? payment.paidAt?.slice(0, 10)}</td>
        <td>{invoices.find(i => i.id === payment.invoiceId)?.reference}<p>{customer(payment.customerId)}</p></td>
        <td>{payment.currency} <Amount value={payment.amount} currency={payment.currency}/></td>
        <td>{payment.provider === 'stripe' ? 'Confirmed by Stripe' : `${methods[payment.paymentMethod]} · ${payment.reference}`}{payment.status === 'withdrawn' && <p>Withdrawn: {payment.withdrawReason}</p>}
          <InBooks state={state} jobKey={`native-payment:${payment.id}`} waiting={payment.status === 'succeeded' ? 'follows its invoice' : undefined}/></td>
        <td>{payment.provider === 'recorded' && payment.status === 'succeeded' && <details><summary>Withdraw entry</summary>
          <Form title="Withdraw a mistaken payment entry" submit="Withdraw entry" busy={busy} secondary note="The invoice is open again. The entry and your reason stay on record. If the payment is already in Pantry, reverse it there: Pier cannot, and Books asks you to."
            onSubmit={d => run('payment.withdraw', { paymentId: payment.id, version: payment.version, reason: text(d, 'reason') })}><Field label="Why the entry was wrong" name="reason"/></Form>
        </details>}</td></tr>)}
    </Table></section>}
  </>;
}
