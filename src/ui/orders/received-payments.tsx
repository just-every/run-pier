import { records, type PierState, type RecordData, type RunCommand } from '../api';
import { receivedMethods } from '../../pier/payments/received-methods';
import { Amount, Field, Form, text } from '../controls';

/** Payments on one invoice, with the form for money that arrived outside a connected provider. */
export function ReceivedPayments({state,invoice,run,busy}:{state:PierState;invoice:RecordData;run:RunCommand;busy:boolean}){
  if(invoice.status!=='authorized')return null;
  const balance=String(invoice.balance),open=!balance.startsWith('-')&&Number(balance)>0;
  return <>
    {records(state,'invoicePayments').filter(p=>p.invoiceId===invoice.id).map(payment=><div key={payment.id}>
      <p>{payment.status==='reversed'?'Reversed payment':'Paid'} {payment.currency} <Amount value={payment.amount} currency={payment.currency}/> · {payment.provider==='received'?`${receivedMethods[payment.paymentMethod]} ${payment.reference} · ${payment.receivedOn}`:`Stripe · ${String(payment.paidAt).slice(0,10)}`}{payment.reversalReason?` · ${payment.reversalReason}`:''}</p>
      {payment.provider==='received'&&payment.status==='succeeded'&&<details><summary>Correct this payment</summary>
        <Form title={`Reverse payment ${payment.reference}`} submit="Reverse recorded payment" busy={busy} secondary
          note="The entry stays in the record and the invoice becomes open again. No money moves."
          onSubmit={d=>run('payment.received.reverse',{paymentId:payment.id,version:payment.version,reason:text(d,'reason')})}>
          <Field label={`Reversal reason for ${payment.reference}`} name="reason"/>
        </Form>
      </details>}
    </div>)}
    {open&&<details><summary>Record a payment received</summary>
      <Form key={invoice.version} title={`Payment received for ${invoice.reference}`} submit="Record payment received" busy={busy} secondary
        note="Enter only money you have seen arrive, for example on your bank statement."
        onSubmit={d=>run('payment.received',{invoiceId:invoice.id,version:invoice.version,amount:text(d,'amount'),receivedOn:text(d,'receivedOn'),method:text(d,'method'),reference:text(d,'reference')})}>
        <Field label={`Amount received for ${invoice.reference} (${invoice.currency})`} name="amount" defaultValue={balance.slice(0,-10)}/>
        <Field label={`Date received for ${invoice.reference}`} name="receivedOn" type="date"/>
        <label className="field"><span>How it arrived</span><select name="method" aria-label={`How the payment for ${invoice.reference} arrived`}>{Object.entries(receivedMethods).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        <Field label={`Payment reference for ${invoice.reference}`} name="reference"/>
      </Form>
    </details>}
  </>;
}
