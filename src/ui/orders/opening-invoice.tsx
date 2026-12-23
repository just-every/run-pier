import { records, type PierState, type RunCommand } from '../api';
import { Field, Form, Select, text } from '../controls';

/** One open invoice from the system the company used before. */
export function OpeningInvoice({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const customers = records(state, 'parties').filter(p => p.kind === 'customer');
  return <Form title="Bring an unpaid invoice from your old system" submit="Record unpaid invoice" busy={busy} disabled={!customers.length}
    note="For an invoice the customer already has. It keeps its number, and the open amount counts in what they owe. No stock moves and no sale is added."
    onSubmit={d => run('invoice.opening', { customerId: text(d, 'customerId'), number: text(d, 'number').trim(), invoiceDate: text(d, 'invoiceDate'), dueDate: text(d, 'dueDate'), openAmount: text(d, 'openAmount').trim(), system: text(d, 'system') })}>
    <Select label="Customer who owes it" name="customerId" rows={customers}/>
    <Field label="Old invoice number" name="number"/>
    <Field label="Old invoice date" name="invoiceDate" type="date"/>
    <Field label="Old invoice due date" name="dueDate" type="date"/>
    <Field label="Still open (USD)" name="openAmount" inputMode="decimal"/>
    <Field label="Old system" name="system"/>
  </Form>;
}
