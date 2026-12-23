import { Customers } from '../customers'
import { BackorderRelease } from '../backorder-release'
import { WarehouseRouting } from './routing'
import { ScheduledSales } from './schedules'
import { SalesIntake } from './commercial'
import { useEffect, useState } from 'react'
import { records, type PierState, type RunCommand } from '../api'
import { companyCurrency } from '../business'
import { Field, Form, Lines, Select, text } from '../controls'
import { AgentDock } from './agent'
import { useLineCosts } from './costs'
import { OrderCard } from './detail'
import { Fulfil } from './fulfil'
import { needsAttention } from './model'
import { Queue, visibleOrders, type QueueFilter } from './queue'
import { Pricing, Quarantine, Shipments } from './records'

// Sales orders, as the owner-picked workbench: the queue on the left, the open
// order on the right with its shortage and the agent docked beneath, then
// fulfilment, entry and the sales records.

export function Sales({ state, run, busy, documentId = '', warehouse = '', orderWarehouse = '' }: { state: PierState; run: RunCommand; busy: boolean; documentId?: string; warehouse?: string; orderWarehouse?: string }) {
  const [documentType,setDocumentType]=useState('order'),[quoteUnit,setQuoteUnit]=useState(''),[quoteCurrency,setQuoteCurrency]=useState('USD')
  const [selected, setSelected] = useState(documentId), [filter, setFilter] = useState<QueueFilter>({ chip: 'open', channel: '', carrier: '', sort: 'promise' }), [prefill, setPrefill] = useState(false)
  const [lines, setLines] = useState<{ itemId: string; quantity: string; price?: string }[]>([])
  const orders = records(state, 'orders'), items = records(state, 'items').filter(item => !item.archived), parties = records(state, 'parties'), locations = records(state, 'locations').filter(location => location.kind === 'bin')
  const costs = useLineCosts(state.version)
  useEffect(() => { if (documentId) { const shipment = records(state, 'shipments').find(row => row.id === documentId); setSelected(shipment?.orderId || documentId) } }, [documentId, state])
  const visible = visibleOrders(state, warehouse, filter)
  const order = orders.find(row => row.id === selected) ?? visible.find(needsAttention) ?? visible[0]
  function open(id: string) { setSelected(id); setPrefill(false); window.location.hash = `sales/${id}` }
  function resolve(choice: string) {
    if (!order) return
    if (choice === 'split') setPrefill((order.routing?.reserveWarehouses?.length ?? 0) <= 1)
    requestAnimationFrame(() => { const target = document.getElementById(`${choice === 'split' ? 'dispatch' : 'promise'}-${order.id}`); target?.scrollIntoView({ block: 'start', behavior: 'smooth' }); target?.querySelector<HTMLInputElement>('input:not([type=checkbox])')?.focus({ preventScroll: true }) })
  }
  return <>
    <div className="page-title"><h1>Sales orders</h1><div className="actions"><a className="button primary" href="#new-order" onClick={event => { event.preventDefault(); document.getElementById('new-order')?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }}>New sales order</a></div></div>
    {/* All adds a Warehouse column; workbench-all gives the customer name that room back. */}
    <div className={warehouse ? 'workbench' : 'workbench workbench-all'}>
      <Queue state={state} warehouse={warehouse} filter={filter} setFilter={setFilter} selected={order?.id ?? ''} open={open} />
      <div className="workbench-side">
        {order ? <OrderCard state={state} order={order} run={run} busy={busy} costs={costs} resolve={resolve} /> : <section className="order-card order-none"><h2>No order open</h2><p className="muted">Enter an order below or choose one from the queue.</p></section>}
        <AgentDock state={state} run={run} busy={busy} />
        {order && <Fulfil state={state} order={order} run={run} busy={busy} prefill={prefill} />}
      </div>
    </div>
    <div id="new-order">
      <Form title="New sales order" submit="Create and reserve available stock" busy={busy}
        note="Orders on credit hold reserve no stock. Other orders reserve what is available and backorder the remainder."
        onSubmit={data => run(documentType === 'quote' ? 'quote.create' : 'order.create', {
          customerId: text(data, 'customerId'),
          customerPO: text(data, 'customerPO'),
          promiseDate: text(data, 'promiseDate'),
          requestedDate: text(data, 'requestedDate'),
          channel: text(data, 'channel'),
          warehouse: text(data, 'warehouse'),
          shipTo: {
            state: text(data, 'state').toUpperCase(),
            country: text(data, 'country').toUpperCase() || 'US',
            postalCode: text(data, 'postalCode'),
            address1: text(data, 'address1'),
          },
          freight: text(data, 'freight'),
          handling: text(data, 'handling'),
          ...(documentType === 'quote' ? {
            currency: quoteCurrency,
            ...(quoteCurrency === 'CAD' ? { usdRate: text(data, 'usdRate') } : {}),
            validUntil: text(data, 'validUntil'),
            discountPercent: text(data, 'discountPercent'),
          } : { currency: companyCurrency(state) }),
          lines: lines.map(({ price, ...line }) => ({
            ...line,
            ...(price?.trim() ? { price } : {}),
            ...(documentType === 'quote' ? { unit: text(data, 'quoteUnit') || undefined } : {}),
          })),
        }, { onResult: result => { if (result.creditHeld) open(result.id) } })}
      >
        <label className="field"><span>Document type</span><select name="documentType" aria-label="Document type" value={documentType} onChange={e=>setDocumentType(e.target.value)}><option value="order">Sales order</option><option value="quote">Versioned quote</option></select></label>
        <Select label="Customer" name="customerId" rows={parties.filter(party => party.kind === 'customer')} />
        <Field label="Customer PO" name="customerPO" required={false} hint="The customer's own order number. It prints on their invoice." />
        <Field label="Promise date" name="promiseDate" type="date" required={false} />
        {documentType === 'order' && <Field label="Customer requested date" name="requestedDate" type="date" required={false} />}
        <Select label="Order warehouse" name="warehouse" rows={[...new Set(locations.map(l => l.warehouse))].map(w => ({ id: w, version: 1, label: w }))} required={false} defaultValue={orderWarehouse || undefined} />
        <Field label="Channel" name="channel" defaultValue="manual" />
        <Field label={documentType === 'quote' ? 'Quote destination state' : 'Ship-to state'} name="state" required={documentType === 'quote'} />
        <Field label={documentType === 'quote' ? 'Quote destination ZIP' : 'Ship-to ZIP'} name="postalCode" required={false} />
        <Field label="Ship-to country" name="country" defaultValue="US" />
        <Field label="Ship-to address" name="address1" required={false} />
        {documentType === 'quote' && <>
          <label className="field"><span>Quote currency</span><select aria-label="Quote currency" value={quoteCurrency} onChange={e=>setQuoteCurrency(e.target.value)}><option value="USD">USD</option><option value="CAD">CAD</option></select></label>
          {quoteCurrency === 'CAD' && <Field label="Quote USD per CAD" name="usdRate" inputMode="decimal" hint="Review a positive USD value for one CAD. Enter every line price explicitly in CAD; USD customer tiers are unavailable." />}
          <Field label="Quote valid through" name="validUntil" type="date" defaultValue={new Date(Date.now()+30*86400000).toISOString().slice(0,10)} />
          <Field label="Quote discount percent" name="discountPercent" defaultValue="0" />
          <label className="field"><span>Quote quantity unit</span><select name="quoteUnit" aria-label="Quote quantity unit" value={quoteUnit} onChange={e=>setQuoteUnit(e.target.value)}><option value="">Item base units</option><option value="case">Cases</option></select></label>
        </>}
        <Field label={documentType === 'quote' ? 'Quote freight' : 'Order freight'} name="freight" inputMode="decimal" required={false} />
        <Field label={documentType === 'quote' ? 'Quote handling' : 'Order handling'} name="handling" inputMode="decimal" required={false} />
        <Lines items={items} price optionalPrice explicitPrice={documentType === 'quote' && quoteCurrency === 'CAD'} priceCurrency={documentType === 'quote' ? quoteCurrency : companyCurrency(state)} quantityLabel={documentType === 'quote' && quoteUnit === 'case' ? 'Quantity (cases)' : 'Quantity (base units)'} onChange={setLines} />
      </Form>
    </div>
    <div className="split sales-records"><Shipments state={state} run={run} busy={busy} orderId={selected} /><Quarantine state={state} run={run} busy={busy} /></div>
    <BackorderRelease state={state} run={run} busy={busy} />
    <section className="panel" aria-label="Routing settings"><h2>Settings</h2><WarehouseRouting state={state} run={run} busy={busy} /></section>
    <ScheduledSales state={state} run={run} busy={busy} />
    <SalesIntake state={state} run={run} busy={busy} />
    <Customers state={state} run={run} busy={busy} />
    <Pricing state={state} run={run} busy={busy} />
  </>
}
