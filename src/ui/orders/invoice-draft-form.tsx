import { useState } from 'react';
import { records, type PierState, type RunCommand } from '../api';
import { Field, Form, Select, text } from '../controls';

export function InvoiceDraftForm({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const [orderId, setOrderId] = useState('');
  const [currency, setCurrency] = useState('USD');
  const orders = records(state, 'orders'), order = orders.find(o => o.id === orderId);
  const policy = order && (records(state, 'salesPolicies').find(p => p.kind === 'invoicing' && p.orderId === order.id) ?? records(state, 'salesPolicies').find(p => p.kind === 'invoicing' && !p.orderId && p.customerId === order.customerId));
  const prepay = policy?.mode === 'prepay';
  const convertToCad = currency === 'CAD' && !!order && (order.currency ?? 'USD') !== 'CAD';
  return <Form title="Prepare a customer invoice" submit="Create invoice draft" busy={busy}
    note="Shipment invoices contain exactly that shipment. Omit shipment for an accepted prepay order. With Pantry connected, Pier enters the invoice there once you authorize it. An invoice with sales tax or in another currency waits in Books for you to enter by hand."
    onSubmit={async data => {
      const saved = await run('invoice.draft', {
        orderId: text(data, 'orderId'),
        ...(text(data, 'shipmentId') ? { shipmentId: text(data, 'shipmentId') } : {}),
        invoiceDate: text(data, 'invoiceDate'), currency: text(data, 'currency'), usdRate: text(data, 'usdRate'),
        terms: { kind: text(data, 'terms') },
        ...(convertToCad ? {
          unitPrices: order!.lines.map((line: any) => ({ orderLineId: line.id, price: text(data, `cad-price:${line.id}`) })),
          priceReason: text(data, 'priceReason'),
        } : {}),
        charges: ['freight', 'handling', 'surcharge', 'discount'].filter(kind => text(data, kind)).map(kind => ({ kind, amount: text(data, kind), taxable: data.get('taxable') === 'on' })),
      });
      if (saved) { setOrderId(''); setCurrency('USD'); }
      return saved;
    }}>
    <Select label="Invoice order" name="orderId" rows={orders.map(o => ({ ...o, label: o.reference }))} value={orderId} onChange={id => { setOrderId(id); setCurrency(orders.find(o => o.id === id)?.currency ?? 'USD'); }}/>
    <Select label="Invoice shipment" name="shipmentId" required={false} rows={records(state, 'shipments').map(s => ({ ...s, label: s.reference }))}/>
    <Field label="Invoice date" name="invoiceDate" type="date" defaultValue={new Date().toISOString().slice(0, 10)}/>
    <label className="field"><span>Invoice payment terms</span><select name="terms" aria-label="Invoice payment terms"><option value="net30">Net 30</option><option value="dueReceipt">Due on receipt</option><option value="net15">Net 15</option><option value="net60">Net 60</option><option value="eom">End of month</option></select></label>
    <label className="field"><span>Invoice currency</span><select name="currency" aria-label="Invoice currency" value={currency} onChange={event => setCurrency(event.target.value)}><option value="USD">USD</option><option value="CAD">CAD</option>{!['USD', 'CAD'].includes(order?.currency ?? 'USD') && <option value={order!.currency}>{order!.currency}</option>}</select></label>
    <Field key={orderId} label="Retained USD exchange rate" name="usdRate" defaultValue={order?.usdRate ?? '1'} hint={currency === 'USD' ? undefined : `USD value of one ${currency}, retained with this invoice.`}/>
    {order && (order.currency ?? 'USD') !== 'USD' && <p>{order.documentType === 'quote' ? 'Accepted CAD quote' : `${order.currency} order`} · retained USD per {order.currency} {order.usdRate}. Each partial shipment keeps its {order.documentType === 'quote' ? 'accepted ' : ''}{order.currency} base-unit prices.</p>}
    {convertToCad && <fieldset key={order.id}><legend>Reviewed CAD prices for {order.reference}</legend>
      <p>Enter the CAD price for each order line in its base unit and explain the conversion.</p>
      {order.lines.map((line: any, index: number) => {
        const item = records(state, 'items').find(i => i.id === line.itemId);
        return <Field key={line.id} label={`CAD unit price ${index + 1} · ${item?.sku ?? line.itemId}`} name={`cad-price:${line.id}`} inputMode="decimal" hint={`Per ${item?.unit ?? line.unit ?? 'base unit'}; source price ${order.currency ?? 'USD'} ${line.price ?? 'unpriced'}.`}/>;
      })}
      <Field label="CAD price review reason" name="priceReason"/>
    </fieldset>}
    {['freight', 'handling', 'surcharge', 'discount'].map(kind => <Field key={`${orderId}-${prepay}-${kind}`} label={`Invoice ${kind} amount`} name={kind} required={false} inputMode="decimal" defaultValue={prepay ? order?.charges?.find((charge: any) => charge.kind === kind)?.amount?.replace(/0+$/, '').replace(/\.$/, '') ?? '' : ''}/>)}
    <label className="field"><input type="checkbox" name="taxable"/> Tax charge lines (detailed freight and handling rules take precedence)</label>
  </Form>;
}
