import { useState } from 'react'
import { itemLabel, label, records, unit, type PierState, type RecordData, type RunCommand } from '../api'
import { Amount, Table } from '../controls'
import { Icon } from '../icons'
import { Barcode } from '../barcode'
import { difference, fromMillionths, sum } from '../quantity'
import { isOpen, needsAttention, onHand, orderWarehouses, shipDay, shortage } from './model'
import type { ShipmentComparison } from '../../pier/backorders'

type ShipmentLine = NonNullable<ShipmentComparison['split']>[number]
type FreightQuote = ShipmentComparison['quotes'][number]

function ShipmentQuantities({ state, lines, asOf }: { state: PierState; lines: ShipmentLine[]; asOf: string }) {
  return <Table headings={['Item', 'Warehouse', 'Quantity', 'Availability']} numeric={[2]}>{lines.flatMap(line => {
    const item = itemLabel(state, line.itemId), u = unit(state, line.itemId)
    return [
      ...line.now.map(row => <tr key={`${line.orderLineId}-now-${row.warehouse}`}><td>{item}</td><td>{row.warehouse}</td>
        <td>{row.quantity} {u}</td><td>{row.quantity === '0' ? 'None ready now' : <>{shipDay(asOf)} · Ready now
          <small>{row.reserved} reserved{row.quantity !== row.reserved && ` · ${difference(row.quantity, row.reserved)} to reserve`}</small></>}</td></tr>),
      ...line.later.map((row, index) => <tr key={`${line.orderLineId}-later-${index}`}><td>{item}</td><td>{row.warehouse}</td>
        <td>{row.quantity} {u}</td><td>{row.overdueDate ? `Overdue since ${shipDay(row.overdueDate)}` : row.date ? `${shipDay(row.date)} · ${row.confirmed ? 'Confirmed' : 'Estimate'}` : 'No supply date'}
          <small>{row.basis}{row.poId && records(state, 'purchaseOrders').some(po => po.id === row.poId) && <> · <a href={`#purchasing/${row.poId}`}>{label(records(state, 'purchaseOrders'), row.poId)}</a></>}</small></td></tr>),
    ]
  })}</Table>
}

function ShipmentFreight({ state, quotes }: { state: PierState; quotes: FreightQuote[] }) {
  if (!quotes.length) return <p>No freight quotes recorded for this option.</p>
  return <>
    <p>Recorded freight prices apply to the cartons below. Additional or repacked cartons need their own rates.</p>
    {quotes.map(quote => <details key={quote.jobId}>
      <summary>{quote.warehouse} · Carton {quote.carton}{quote.mode === 'test' && ' · Test rates'}</summary>
      <p>{quote.contents.map(line => `${line.quantity} ${unit(state, line.itemId)} ${itemLabel(state, line.itemId)}`).join(' · ')}</p>
      <Table headings={['Carrier', 'Service', 'Quoted amount']} numeric={[2]}>{quote.rates.map(rate =>
        <tr key={rate.id}><td>{rate.carrier}</td><td>{rate.service}</td><td><Amount value={rate.amount} dollars currency={rate.currency} /></td></tr>)
      }</Table>
    </details>)}
  </>
}

function CompareShipments({ state, comparison }: { state: PierState; comparison: ShipmentComparison }) {
  return <section className="shipment-comparison" aria-label="Compare shipment options">
    <h4>Compare shipment options</h4>
    {comparison.routedWarehouse && <p>Routed warehouse · <strong>{comparison.routedWarehouse}</strong></p>}
    {comparison.split ? <section aria-label="Split shipment">
      <h5>Split shipment</h5>
      {comparison.splitRoutingReview && <p>Owner routing review required.</p>}
      <ShipmentQuantities state={state} lines={comparison.split} asOf={comparison.asOf} />
      <ShipmentFreight state={state} quotes={comparison.quotes.filter(quote =>
        comparison.split?.some(line => line.now.some(row => row.warehouse === quote.warehouse && row.reserved !== '0')))} />
    </section> : <p>{comparison.splitAllowed ? 'No split shipment is currently available.' : 'Split shipment requires a split routing rule and current customer permission.'}</p>}
    <h5>Wait and ship together</h5>
    {comparison.wait.map(option => <details key={option.warehouse} open={option.warehouse === comparison.routedWarehouse || undefined}>
      <summary>{option.warehouse} · {option.date ? `${shipDay(option.date)}${option.estimated ? ' (estimate)' : ''}` : 'No date for full shipment'}{option.routingReview && ' · Owner routing review required'}</summary>
      <ShipmentQuantities state={state} lines={option.lines} asOf={comparison.asOf} />
      <ShipmentFreight state={state} quotes={comparison.quotes.filter(quote => quote.warehouse === option.warehouse)} />
    </details>)}
    {!comparison.wait.length && <p>Picked or shipped work limits changes to the current warehouse allocations.</p>}
    {!comparison.split && !comparison.wait.length && comparison.quotes.length > 0 && <ShipmentFreight state={state} quotes={comparison.quotes} />}
    <p className="muted">Dates depend on receipt. Quantities to reserve and routing changes require review before dispatch.</p>
  </section>
}

export function Exception({ state, order, run, busy, resolve }: { state: PierState; order: RecordData; run: RunCommand; busy: boolean; resolve: (choice: string) => void }) {
  const [choice, setChoice] = useState('')
  const short = shortage(state, order)
  if (!short || !isOpen(order)) return null
  const { line, po, poLine, expectedDate, estimated } = short
  const comparison: ShipmentComparison | undefined = state.shipmentComparisons?.[order.id]
  const item = records(state, 'items').find(row => row.id === line.itemId), u = unit(state, line.itemId), where = orderWarehouses(state, order)[0] || ''
  const stock = onHand(state, line.itemId, where), parties = records(state, 'parties')
  const reserved = sum(order.lines.map((row: any) => row.reserved))
  const donor = records(state, 'orders').filter(row => row.id !== order.id && isOpen(row) && (!order.promiseDate || !row.promiseDate || row.promiseDate > order.promiseDate))
    .map(row => ({ order: row, held: sum(records(state, 'reservations').filter(r => r.orderId === row.id && r.itemId === line.itemId).map(r => fromMillionths(String(r.quantity)))) }))
    .filter(row => row.held !== '0').sort((a, b) => String(b.order.promiseDate || '9999').localeCompare(String(a.order.promiseDate || '9999')))[0]
  const moved = donor ? (Number(donor.held) < Number(line.backorder) ? donor.held : line.backorder) : '0'
  // After a partial dispatch the panel speaks about what is still unshipped.
  const shipped = line.dispatched !== '0', remaining = difference(line.quantity, sum([line.dispatched, line.cancelled]))
  const rest = shipped ? `the remaining ${remaining}` : `all ${line.quantity}`
  // Only moves that can happen now are offered: nothing reserved means no split, no later holder means no reallocation.
  const options = [
    comparison?.split?.some(line => line.now.some(row => row.reserved !== '0')) && (order.documentType !== 'quote' || order.acceptedAt) && reserved !== '0' && { id: 'split', title: 'Review reserved dispatch', detail: 'Open dispatch for quantities already reserved.', facts: [] },
    { id: 'backorder', title: `Backorder ${line.backorder}`, detail: expectedDate ? `Review ${rest} for ${shipDay(expectedDate)}` : `Hold ${rest} until supply arrives`, facts: [['Ship date', expectedDate ? shipDay(expectedDate) : 'No supplier date'], ...(expectedDate ? [['Basis', estimated ? 'Estimate' : 'Confirmed supply']] : [])] },
    donor && { id: 'reallocate', title: `Reallocate ${moved}`, detail: `From ${donor.order.reference}, ${label(parties, donor.order.customerId)}`, facts: [[`${donor.order.reference} ships`, donor.order.promiseDate ? shipDay(donor.order.promiseDate) : 'No date']] },
  ].filter(Boolean) as { id: string; title: string; detail: string; facts: string[][] }[]
  const selected = options.some(option => option.id === choice)
  async function apply() {
    if (choice !== 'reallocate' || !donor) return resolve(choice)
    const prepared = await run('proposal.prepare', { kind: 'reallocation', assumptions: `${order.reference} for ${label(parties, order.customerId)} is ${line.backorder} ${u} short of ${item?.name}. ${donor.order.reference} holds ${donor.held} ${u} and ships later${donor.order.promiseDate ? ` (${shipDay(donor.order.promiseDate)})` : ''}; reallocating ${moved} ${u} lets ${order.reference} ship complete. Review both customer promises before approving.`, evidence: [order.id, donor.order.id], plan: { fromOrderId: donor.order.id, toOrderId: order.id, itemId: line.itemId, quantity: moved } })
    if (prepared) setChoice('')
  }
  // Red is for the exception: a shortage that will still fill by the promise reads in harbour yellow.
  return <div className={needsAttention(order) ? 'exception' : 'exception on-time'} role="region" aria-label="Shortage">
    <div className="exception-head">
      <Icon name="alert" />
      <h3>{item?.name ?? 'An item'} <span className="nowrap">({item?.sku})</span> is short</h3><p>{shipped ? `${line.dispatched} of ${line.quantity} shipped · ${remaining} to ship (${line.backorder} short) · ${stock.quantity} on hand${where ? ` at ${where}` : ''}` : `${line.reserved} reserved${where ? ` at ${where}` : ''} of ${stock.quantity} on hand · ${line.quantity} ordered (${line.backorder} short)`}</p>
      {po && poLine ? <a className="po-tag" href={`#purchasing/${po.id}`}><Icon name="box" /><span><b>{po.reference}</b> {label(parties, po.supplierId)}<small>{poLine.received} of {poLine.quantity} received{difference(poLine.quantity, poLine.received) !== '0' && <em> ({difference(poLine.quantity, poLine.received)} open)</em>}</small><Barcode value={po.reference} kind="document" className="barcode po-barcode" /></span></a>
        : <a className="po-tag" href="#purchasing"><Icon name="box" /><span><b>No inbound order</b><small>Plan a purchase in Purchasing</small></span></a>}
    </div>
    {comparison && <CompareShipments state={state} comparison={comparison} />}
    <fieldset className="resolutions" data-count={options.length}><legend className="visually-hidden">Resolution</legend>{options.map(option => <label key={option.id} className="resolution">
      <span className="resolution-title"><input type="radio" name={`resolution-${order.id}`} value={option.id} checked={choice === option.id} onChange={() => setChoice(option.id)} />{option.title}</span>
      <span className="resolution-detail">{option.detail}</span>
      {option.facts.length > 0 && <dl>{option.facts.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>}
    </label>)}</fieldset>
    <div className="exception-actions"><button type="button" className="primary" disabled={!selected || busy} onClick={() => void apply()}>{choice === 'reallocate' ? 'Prepare reallocation for review' : 'Apply resolution'}</button><button type="button" disabled={!choice} onClick={() => setChoice('')}>Cancel</button></div>
  </div>
}
