import { useState } from 'react'
import { itemLabel, label, records, unit, type PierState, type RunCommand } from '../api'
import { day, ItemName, reference, when, words } from '../display'
import { difference } from '../quantity'
import { ShipmentTracking } from '../shipment-tracking'
import { Amount, Empty, Facts, Field, Form, Select, Table, text } from '../controls'

// The sales records below the workbench: shipments with their returns, the
// quarantine review, and customer pricing.

export function Shipments({ state, run, busy, orderId }: { state: PierState; run: RunCommand; busy: boolean; orderId: string }) {
  const orders = records(state, 'orders'), locations = records(state, 'locations').filter(location => location.kind === 'bin')
  const shipments = records(state, 'shipments').filter(shipment => !orderId || shipment.orderId === orderId)
  return <section className="panel"><h2>Shipments and returns</h2>
    {!shipments.length && <Empty>No shipments for this selection.</Empty>}
    {shipments.map(shipment => {
      const orderReference = reference(orders.find(row => row.id === shipment.orderId))
      return <div id={`document-${shipment.id}`} className="record" key={shipment.id}>
        <h3>Shipment {shipment.shipmentReference || shipment.reference}</h3>
        <small>Order {orderReference} · dispatched {when(shipment.createdAt)}</small>
        <ShipmentTracking shipment={shipment} orderReference={orderReference} />
        <Table numeric={[1]} headings={['Item', 'Dispatched quantity', 'Picked from reserved bins']}>{shipment.lines.map((line: any) => <tr key={line.id}><td><ItemName state={state} id={line.itemId} /></td><td>{line.quantity} {unit(state, line.itemId)}</td><td>{(line.reservations || []).map((source: any) => `${label(locations, source.locationId)} · ${source.quantity} ${unit(state, line.itemId)}`).join('; ') || '—'}</td></tr>)}</Table>
        <Form title="Return dispatched goods into quarantine" submit="Record quarantined return" busy={busy} onSubmit={data => run('return.create', { shipmentId: shipment.id, shipmentLineId: text(data, 'shipmentLineId'), locationId: text(data, 'locationId'), quantity: text(data, 'quantity'), reason: text(data, 'reason') })}><Select label="Shipment line" name="shipmentLineId" rows={shipment.lines.map((line: any) => ({ ...line, label: `${itemLabel(state, line.itemId)} · dispatched ${line.quantity}` }))} /><Select label="Quarantine bin" name="locationId" rows={locations} /><Field label="Returned quantity (base units)" name="quantity" inputMode="decimal" /><Field label="Return reason" name="reason" /></Form>
      </div>
    })}
  </section>
}

export function Quarantine({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const shipmentOf = (lineId: string) => { const shipment = records(state, 'shipments').find(row => row.lines.some((line: any) => line.id === lineId)); return shipment ? shipment.shipmentReference || shipment.reference : 'Removed shipment' }
  return <section className="panel"><h2>Quarantine review</h2>{!records(state, 'returns').length && <Empty>No returns awaiting review.</Empty>}{records(state, 'returns').map(returned => <div id={`document-${returned.id}`} className="record" key={returned.id}><h3><ItemName state={state} id={returned.itemId} /></h3><Facts values={[{ label: 'Returned quantity', value: `${returned.quantity} ${unit(state, returned.itemId)}` }, { label: 'Restocked', value: `${returned.restocked || (returned.status === 'restocked' ? returned.quantity : '0')} ${unit(state, returned.itemId)}` }, { label: 'Still quarantined', value: `${returned.status === 'quarantine' ? difference(returned.quantity, returned.restocked || '0') : '0'} ${unit(state, returned.itemId)}` }, { label: 'Status', value: returned.status === 'quarantine' && returned.approval ? 'Approved for restocking' : words(returned.status) }, { label: 'Shipment', value: shipmentOf(returned.shipmentLineId) }, { label: 'Version', value: returned.version }, { label: 'Reason', value: returned.reason }]} />{returned.status === 'quarantine' && <div className="actions">{returned.approval ? <><p>Approved restock: {returned.approval.quantity || difference(returned.quantity, returned.restocked || '0')} {unit(state, returned.itemId)}</p><button className="primary" disabled={busy || state.actor.role === 'agent'} onClick={() => run('return.restock', { returnId: returned.id, version: returned.version, quantity: returned.approval.quantity || difference(returned.quantity, returned.restocked || '0') })}>Restock approved return</button></> : <><Form title="Review restock quantity" submit="Approve partial restock" busy={busy} note="Approve only inspected sellable units. The remainder stays quarantined." onSubmit={data => run('return.approve', { returnId: returned.id, version: returned.version, quantity: text(data, 'quantity') })}><Field label="Restock quantity (base units)" name="quantity" inputMode="decimal" /></Form><button disabled={busy || state.actor.role === 'agent'} onClick={() => run('return.approve', { returnId: returned.id, version: returned.version })}>Approve exact return for restocking</button></>}</div>}</div>)}</section>
}

export function Pricing({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const [priceId, setPriceId] = useState('')
  const prices = records(state, 'priceLists'), customerPrice = prices.find(row => row.id === priceId), customers = records(state, 'parties').filter(party => party.kind === 'customer'), items = records(state, 'items').filter(item => !item.archived)
  return <>
    <Form key={`${priceId}-${customerPrice?.version}`} title={customerPrice ? 'Revise customer price' : 'Customer pricing'} busy={busy} note="Prices apply when a new order line has no explicit price. Existing orders keep their saved price. Date boundaries are inclusive UTC days." onSubmit={data => run('priceList.save', { ...(customerPrice ? { id: customerPrice.id, version: customerPrice.version } : {}), customerId: text(data, 'customerId'), itemId: text(data, 'itemId'), minimumQuantity: text(data, 'minimumQuantity'), price: text(data, 'price'), ...(text(data, 'validFrom') ? { validFrom: text(data, 'validFrom') } : {}), ...(text(data, 'validTo') ? { validTo: text(data, 'validTo') } : {}) })}>
      <Select label="Pricing customer" name="customerId" rows={customers} defaultValue={customerPrice?.customerId} /><Select label="Pricing item" name="itemId" rows={items} defaultValue={customerPrice?.itemId} /><Field label="Minimum order quantity (base units)" name="minimumQuantity" defaultValue={customerPrice?.minimumQuantity || '0'} inputMode="decimal" /><Field label="Customer unit price (USD)" name="price" defaultValue={customerPrice?.price} inputMode="decimal" /><Field label="Valid from" name="validFrom" type="date" required={false} defaultValue={customerPrice?.validFrom || ''} /><Field label="Valid through" name="validTo" type="date" required={false} defaultValue={customerPrice?.validTo || ''} />
    </Form><button onClick={() => setPriceId('')}>Add customer price</button>
    <section className="panel"><h2>Customer price list</h2>{!prices.length ? <Empty>No customer prices. Enter a line price when creating an order, or save a customer price here.</Empty> : <Table numeric={[2, 3]} headings={['Customer', 'Item', 'Minimum quantity', 'Unit price USD', 'Valid dates', '']}>{prices.map(row => <tr key={row.id}><td>{label(customers, row.customerId)}</td><td><ItemName state={state} id={row.itemId} /></td><td>{row.minimumQuantity} {unit(state, row.itemId)}</td><td><Amount value={row.price} unknown="Unpriced" /></td><td>{row.validFrom ? day(row.validFrom) : 'No start limit'} – {row.validTo ? day(row.validTo) : 'No end limit'}</td><td><button onClick={() => setPriceId(row.id)}>Edit price</button></td></tr>)}</Table>}</section>
  </>
}
