import { OrderRouting } from './routing'
import { Commercial } from './commercial'
import { itemLabel, label, records, unit, type PierState, type RecordData, type RunCommand } from '../api'
import { ItemName } from '../display'
import { fromMillionths } from '../quantity'
import { Field, Form, Select, Table, text } from '../controls'
import { SourceBooks } from '../books/source-status'
import { BackorderPromises } from '../backorder-promises'
import { OrderPricing } from '../order-pricing'
import { orderStatus } from './model'

// What can be done with the selected order: reserve stock that arrived, see the
// reserved bins, pick and dispatch in parts, re-promise a backorder, or cancel
// what has not shipped. `prefill` fills each line's dispatch with its reservation.
export function Fulfil({ state, order, run, busy, prefill }: { state: PierState; order: RecordData; run: RunCommand; busy: boolean; prefill: boolean }) {
  const locations = records(state, 'locations').filter(location => location.kind === 'bin'), open = orderStatus(order) !== 'Closed'
  if(order.fulfilment==='dropship')return <div className="fulfil"><section className="panel"><h2>Supplier direct fulfilment</h2><p>This order ships directly from its supplier. Review Direct supplier dropships below for confirmation, tracking, cost and customer credit. No Pier warehouse receipt, pick or stock movement is created.</p></section><Commercial state={state} order={order} run={run} busy={busy}/></div>
  return <div className="fulfil"><p><a href={`/api/pier/orders/${order.id}/packing-slip`} target="_blank" rel="noreferrer">Open printable quote / packing slip</a></p>{order.documentType === 'quote' && !order.acceptedAt && <section className="panel"><h3>{order.creditHeld ? 'Quote on credit hold' : 'Reserved quote'}</h3><p>Acceptance checks the customer’s credit policy. Dispatch requires an accepted quote and an order with no active credit hold.</p><button disabled={busy} onClick={()=>run('quote.accept',{orderId:order.id,version:order.version})}>Accept quote</button></section>}
    {open && !order.creditHeld && <div className="actions"><button disabled={busy} onClick={() => run('order.reserve', { orderId: order.id })}>Reserve newly available stock</button></div>}
    <OrderRouting state={state} order={order} run={run} busy={busy} />
    <Commercial state={state} order={order} run={run} busy={busy} />
    <OrderPricing state={state} order={order} run={run} busy={busy} />
    <SourceBooks state={state} sourceId={order.id} sourceKind="order" />
    {!order.creditHeld && <div id={`promise-${order.id}`}><BackorderPromises state={state} order={order} run={run} busy={busy} /></div>}
    <section className="panel"><h3>Reserved sources for physical picking</h3><Table numeric={[2]} headings={['Item', 'Reserved source bin', 'Reserved quantity']}>{records(state, 'reservations').filter(reservation => reservation.orderId === order.id || order.lines.some((line: any) => line.id === reservation.orderLineId)).map(reservation => <tr key={reservation.id}><td><ItemName state={state} id={reservation.itemId} /></td><td>{label(locations, reservation.locationId)}{records(state,'traceReservations').find(a=>a.reservationId===reservation.id)?.parts.map((part:any)=>{const identity=records(state,'traceIdentities').find(i=>i.id===part.identityId);return <small key={part.identityId}>{identity?.lot} {identity?.serial} · {identity?.expiry||'No expiry'}</small>})}</td><td>{fromMillionths(String(reservation.quantity))} {unit(state, reservation.itemId)}</td></tr>)}</Table></section>
    {open && !order.creditHeld && <div id={`dispatch-${order.id}`}><Form key={`${order.id}-${order.version}-${prefill}`} title="Pick and dispatch reserved lines" submit="Confirm partial dispatch" busy={busy} note="Enter only the quantities physically picked for this shipment. Dispatch consumes this order’s reservations." onSubmit={data => run('dispatch.create', { orderId: order.id,...(text(data,'warehouse')?{warehouse:text(data,'warehouse')}:{}), shipmentReference: text(data, 'shipmentReference'), lines: order.lines.map((line: any) => ({ orderLineId: line.id, quantity: text(data, line.id) })).filter((line: any) => line.quantity && line.quantity !== '0') })}><Field label="Shipment reference" name="shipmentReference" />{order.routing?.reserveWarehouses?.length>1&&<Select label="Dispatch warehouse" name="warehouse" rows={order.routing.reserveWarehouses.map((id:string)=>({id,version:1,label:id}))}/>}{order.lines.map((line: any) => <Field key={line.id} label={`${itemLabel(state, line.itemId)} · dispatch (${unit(state, line.itemId)})`} display={<><ItemName state={state} id={line.itemId} /> · dispatch ({unit(state, line.itemId)})</>} name={line.id} required={false} inputMode="decimal" defaultValue={prefill && line.reserved !== '0' ? line.reserved : undefined} hint={`Reserved ${line.reserved}; backorder ${line.backorder}`} />)}</Form></div>}
    {open && <Form title="Cancel remaining demand" submit="Cancel unshipped demand and release reservations" secondary busy={busy} note="Already dispatched quantities and shipment history are preserved." onSubmit={data => run('order.cancel', { orderId: order.id, reason: text(data, 'reason') })}><Field label="Cancellation reason" name="reason" /></Form>}
  </div>
}
