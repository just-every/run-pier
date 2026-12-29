import { SlowStock } from './slow-stock'
import { useEffect, useState, type ReactNode } from 'react'
import { label, records, unit, type PierState, type RunCommand } from './api'
import { Amount, Empty, Facts, Field, Form, Select, Table, text } from './controls'
import { day, ItemName, person, reference, when, words } from './display'
import type { filteredReports } from '../pier/saved-reports'
import type { OverdueLine } from '../pier/overdue-lines'

type AmountValue = string | null
type MarginGroup = { key: string; quantity: string; revenue: AmountValue; cost: AmountValue; margin: AmountValue }
type Report = {
  filterBasis: string;
  kitMargins: MarginGroup[];
  lowStock: any[];
  overdueLines: { basis: string; rows: OverdueLine[] };
  overdueOrders: { rows: any[]; closedDays: any[] };
  currency: 'USD'; asOf: string; from: string; to: string; method: 'fifo' | 'average'
  generatedAt: string; sourceVersion: number
  filters: Record<string, string>
  inventoryAging: ReturnType<typeof filteredReports>['inventoryAging']
  methodHistory: { id: string; method: string; createdAt: string; reason: string; actorId: string }[]
  valuation: {
    rows: { itemId: string; locationId: string; status: string; quantity: string; value: AmountValue; unvaluedQuantity: string }[]
    total: AmountValue; unvaluedQuantity: string
    reconciliation: { receipts: AmountValue; openings: AmountValue; returns: AmountValue; adjustments: AmountValue; cogs: AmountValue; closing: AmountValue; difference: AmountValue }
  }
  margin: {
    rows: { shipmentId: string; orderId: string; itemId: string; customerId: string; channel: string; date: string; quantity: string; revenue: AmountValue; cost: AmountValue; margin: AmountValue }[]
    bySku: MarginGroup[]; byChannel: MarginGroup[]; byCustomer: MarginGroup[]
    revenue: AmountValue; cost: AmountValue; margin: AmountValue; unpricedLines: number; unvaluedLines: number
  }
  deadStock: { days: number; rows: { itemId: string; locationId: string; quantity: string; value: AmountValue; lastSale: string | null; lastMovement: string | null }[]; total: AmountValue }
}

const methodName = (method: string) => method === 'fifo' ? 'FIFO' : 'Moving average'
const today = () => new Date().toISOString().slice(0, 10)

// Keep exact decimal text in exports. Quoting handles delimiters; the prefix
// protects names/channel text from spreadsheet formula interpretation.
// With no rows, the file still says what was looked at and that nothing was found.
function downloadCsv(name: string, rows: object[], parameters: object, none = 'Nothing to list.') {
  const data = rows.length ? rows.map(row => ({ ...parameters, ...row })) : [{ ...parameters, result: none }]
  const keys = [...new Set(data.flatMap(row => Object.keys(row)))]
  const cell = (value: unknown) => {
    let valueText = value === null ? 'Unknown' : typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')
    if (/^[=+@\-\t\r]/.test(valueText) && !/^-?\d+(?:\.\d+)?$/.test(valueText)) valueText = `'${valueText}`
    return `"${valueText.replace(/"/g, '""')}"`
  }
  const csv = [keys.map(cell).join(','), ...data.map(row => keys.map(key => cell((row as Record<string, unknown>)[key])).join(','))].join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a'); link.href = url; link.download = `${name}${rows.length ? '' : '-none'}.csv`; link.click(); URL.revokeObjectURL(url)
}

function MarginGroups({ title, rows, name, exportRows }: { title: string; rows: MarginGroup[]; name: (key: string) => ReactNode; exportRows: () => void }) {
  return <section className="panel"><h2>{title}</h2>{!rows.length ? <Empty>No shipped sales in this period.</Empty> : <><button onClick={exportRows}>Download CSV</button><Table numeric={[1, 2, 3, 4]} headings={['Group', 'Shipped quantity (base units)', 'Revenue USD', 'COGS USD', 'Margin USD']}>{rows.map(row => <tr key={row.key}><td>{name(row.key)}</td><td>{row.quantity}</td><td><Amount value={row.revenue} unknown="Unpriced" /></td><td><Amount value={row.cost} /></td><td><Amount value={row.margin} unknown="Incomplete" /></td></tr>)}</Table></>}</section>
}

function InventoryAging({ state, report }: { state: PierState; report: Report }) {
  const { asOf, currency, filters, inventoryAging: aging, method, generatedAt, sourceVersion } = report
  function download() {
    const rows = [{ report: 'metadata' }, ...aging.rows.map(row => ({ report: 'inventory-aging', ...row, maxDays: row.maxDays ?? '' }))]
    downloadCsv(`pier-inventory-aging-${asOf}`, rows, {
      asOf, timezone: 'UTC', currency, method, generatedAt, sourceVersion, warehouse: filters.warehouse, filterSku: aging.filterSku,
      variantFamily: filters.variantFamily, agingCutoffs: aging.cutoffs.join(','), agingBasis: aging.basis,
    })
  }
  return <section className="panel">
    <h2>Inventory aging</h2>
    <p className="muted">{aging.basis}</p>
    <Facts values={[
      { label: 'As of UTC day', value: day(asOf) },
      { label: 'Warehouse', value: filters.warehouse || 'All warehouses' },
      { label: 'SKU', value: aging.filterSku || 'All SKUs' },
      { label: 'Age buckets (days)', value: aging.buckets.map(bucket => bucket.label).join(', ') },
    ]} />
    <button onClick={download}>Download inventory aging CSV</button>
    {!aging.rows.length ? <Empty>No owned stock matches these filters at this cutoff.</Empty> :
      <Table numeric={[2, 3, 4]} headings={['Item', 'Age (days)', 'Quantity', 'Value USD', 'Unvalued quantity']}>
        {aging.rows.map(row => <tr key={`${row.itemId}-${row.minDays}`}>
          <td><ItemName state={state} id={row.itemId} /></td><td>{row.bucket}</td><td>{row.quantity} {row.unit}</td>
          <td><Amount value={row.value} unknown="Incomplete" /></td><td>{row.unvaluedQuantity} {row.unit}</td>
        </tr>)}
      </Table>
    }
  </section>
}

export function Reports({ state, run, busy, refresh }: { state: PierState; run: RunCommand; busy: boolean; refresh: () => Promise<void> }) {
  const [query, setQuery] = useState(() => ({ asOf: '', from: '', to: '', days: String(records(state, 'slowStockPolicies')[0]?.deadDays ?? 180), warehouse: '', customerId: '', channel: '', variantFamily: '', itemId: '', agingCutoffs: '' }))
  const [report, setReport] = useState<Report | null>(null), [loading, setLoading] = useState(false), [error, setError] = useState('')
  const locations = records(state, 'locations'), customers = records(state, 'parties'), orders = records(state, 'orders'), shipments = records(state, 'shipments')
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(''); setReport(null)
    void (async () => {
      try {
        const response = await fetch(`/api/pier/reports?${new URLSearchParams(query)}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
        const result = await response.json() as Report & { error?: { message?: string } }
        if (!response.ok) throw new Error(result.error?.message || 'Reports could not be loaded.')
        // A report may already contain documents added since the workbench loaded.
        if (!controller.signal.aborted && result.sourceVersion > state.version) await refresh()
        if (!controller.signal.aborted) setReport(result)
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Reports could not be loaded.')
      } finally { if (!controller.signal.aborted) setLoading(false) }
    })()
    return () => controller.abort()
  }, [query, state.version, refresh])
  const parameters = report ? { currency: report.currency, asOf: report.asOf, timezone: 'UTC', method: report.method, from: report.from, to: report.to, deadStockDays: report.deadStock.days, revenueBasis: 'Actual shipments; excludes tax and financial refunds' } : {}
  const exportRows = (name: string, rows: object[], none?: string) => report && downloadCsv(`pier-${name}-${report.asOf}`, rows,
    rows.length ? parameters : { ...parameters, generatedAt: report.generatedAt, sourceVersion: report.sourceVersion }, none)
  // Low stock is the stock when the report ran, whatever date the valuation uses.
  const exportLowStock = ({ generatedAt, sourceVersion, currency, filters, inventoryAging, lowStock }: Report) => {
    const asOf = generatedAt.slice(0, 10), items = records(state, 'items')
    downloadCsv(`pier-low-stock-${asOf}-${generatedAt.slice(11, 16).replace(':', '')}-utc`, lowStock.map(row => {
      const item = items.find(item => item.id === row.itemId)
      return { sku: item?.sku, itemName: item?.name, ...row }
    }), {
      asOf, timezone: 'UTC', generatedAt, sourceVersion, currency,
      filterWarehouse: filters.warehouse || 'All warehouses', filterSku: inventoryAging.filterSku || 'All SKUs', filterVariantFamily: filters.variantFamily || 'All variant families',
      basis: 'Stock and reorder points when the report ran. The valuation date does not apply.',
    }, 'No low stock: no item with a reorder point was at or below it.')
  }
  const warningPolicy = records(state, 'slowStockPolicies')[0]
  useEffect(() => { if (warningPolicy) setQuery(q => ({ ...q, days: String(warningPolicy.deadDays) })) }, [warningPolicy?.version])
  return <><div className="page-title"><h1>Reports</h1></div>
    {state.actor.role === 'owner' && <>
      <Form title="Save this analysis" submit="Save report" busy={busy} disabled={!report} note="Saves date choices, filters and aging cutoffs. Blank dates use the report defaults each time. Scheduling retains private snapshots." onSubmit={data => report ? run('report.save', { name: text(data, 'name'), parameters: report.filters }) : undefined}><Field label="Saved report name" name="name" /></Form>
      {records(state, 'savedReports').length > 0 && <Form title="Schedule saved analysis" submit="Save report schedule" busy={busy} onSubmit={data => { const saved = records(state,'savedReports').find(r=>r.id===text(data,'reportId'))!; return run('report.schedule',{reportId:saved.id,version:saved.version,cadenceMinutes:Number(text(data,'cadenceMinutes')),enabled:data.get('enabled')==='on',confirm:data.get('confirm')==='on'}) }}><Select label="Saved analysis" name="reportId" rows={records(state,'savedReports')} /><Field label="Schedule interval (UTC minutes)" name="cadenceMinutes" type="number" min={15} max={525600} defaultValue="1440" /><label className="field"><span><input name="enabled" type="checkbox" /> Enable private snapshots</span></label><label className="field"><span><input name="confirm" type="checkbox" required /> I approve this schedule and its saved filters.</span></label></Form>}
      <section className="panel"><h2>Saved report snapshots</h2><p className="muted">PIER-SCALE-1 capacity has not been measured. No capacity guarantee is claimed.</p>{!records(state,'reportSnapshots').length ? <Empty>No retained report snapshots.</Empty> : <Table headings={['Generated', 'Analysis', 'Source version', 'Export']}>{records(state,'reportSnapshots').slice().reverse().map(snapshot=><tr key={snapshot.id}><td>{when(snapshot.createdAt)}</td><td>{label(records(state,'savedReports'),snapshot.reportId)}<small>As of {snapshot.result.asOf} UTC · {snapshot.result.filters.warehouse || 'All warehouses'}</small></td><td>{snapshot.result.sourceVersion}</td><td><a href={`/api/pier/report-snapshots/${snapshot.id}.csv`} download>Download snapshot CSV</a></td></tr>)}</Table>}</section>
      {records(state,'savedReports').length > 0 && <Form title="Run saved analysis now" submit="Retain report snapshot" busy={busy} onSubmit={data=>{const saved=records(state,'savedReports').find(r=>r.id===text(data,'reportId'))!;return run('report.run',{reportId:saved.id,version:saved.version})}}><Select label="Analysis to run" name="reportId" rows={records(state,'savedReports')} /></Form>}
    </>}
    <SlowStock state={state} run={run} busy={busy} />
    <Form title="Report dates" submit="Run reports" busy={loading} note="Leave As of blank for today. Stock uses the selected UTC day. Overdue lines use the selected date in each warehouse. The sales period defaults to the start of the selected month." onSubmit={data => setQuery({ asOf: text(data, 'asOf'), from: text(data, 'from'), to: text(data, 'to'), days: text(data, 'days'), warehouse: text(data, 'warehouse'), customerId: text(data, 'customerId'), channel: text(data, 'channel'), variantFamily: text(data, 'variantFamily'), itemId: text(data, 'itemId'), agingCutoffs: text(data, 'agingCutoffs') })}>
      <Select label="Report warehouse" name="warehouse" required={false} defaultValue={query.warehouse} rows={[...new Set(locations.map(l=>l.warehouse))].map(warehouse=>({id:warehouse,version:1,label:warehouse}))} /><Select label="Report customer (sales)" name="customerId" required={false} defaultValue={query.customerId} rows={customers.filter(p=>p.kind==='customer')} /><Field label="Report channel (sales)" name="channel" required={false} defaultValue={query.channel} /><Field label="Report variant family" name="variantFamily" required={false} defaultValue={query.variantFamily} />
      <Select label="Report SKU" name="itemId" required={false} defaultValue={query.itemId} rows={records(state, 'items')} />
      <Field label="As of" name="asOf" type="date" required={false} defaultValue={query.asOf} max={today()} /><Field label="Sales from (UTC)" name="from" type="date" required={false} defaultValue={query.from} /><Field label="Sales through (UTC)" name="to" type="date" required={false} defaultValue={query.to} /><Field label="Dead stock inactivity (days)" name="days" type="number" min="1" max="36500" step="1" defaultValue={query.days} />
      <Field label="Aging bucket cutoffs (days)" name="agingCutoffs" required={false} defaultValue={query.agingCutoffs} placeholder="30, 60, 90, 180" maxLength={200} hint="Enter increasing days separated by commas. Blank uses 30, 60, 90 and 180. The last bucket covers every older layer." />
    </Form>
    {error && <p className="error" role="alert">{error}</p>}{loading && <p role="status">Loading reports…</p>}
    {report && <><p className="muted">{report.filterBasis}</p>
      <section className="panel"><h2>Report basis</h2><Facts values={[{ label: 'As of UTC day', value: day(report.asOf) }, { label: 'Cost method', value: methodName(report.method) }, { label: 'Currency', value: report.currency }, { label: 'Sales period (UTC)', value: `${day(report.from)} – ${day(report.to)}` }]} /><p className="muted">Revenue is recognized from actual shipments at saved order prices; COGS uses the stock costs consumed by those shipments. Tax and financial refunds are excluded; financial credit notes are not built. This is operational reporting, without general-ledger reconciliation. Unknown prices and costs make affected totals incomplete; they are never treated as zero. Amounts display to cents; CSV downloads retain exact decimals.</p></section>
      <InventoryAging state={state} report={report} />
      <section className="panel"><h2>Current low-stock report</h2><p>Current planning scope and position on {day(report.generatedAt.slice(0, 10))} at {report.generatedAt.slice(11, 16)} UTC; this list follows the reorder list even when the valuation date is historical.</p>
        {state.replenishmentProblem ? <p role="alert">{state.replenishmentProblem}</p> : <>
          <button onClick={() => exportLowStock(report)}>Download low-stock CSV</button>
          {!report.lowStock.length ? <Empty>No item with a reorder point is at or below it.</Empty> :
            <Table headings={['SKU', 'Destination', 'Position', 'Reorder point', 'Suggestion']}>{report.lowStock.map(row => <tr key={`${row.itemId}-${row.warehouse}`}><td><ItemName state={state} id={row.itemId} /></td><td>{row.scope === 'company' ? 'Company-wide → ' : ''}{row.warehouse}</td><td>{row.position}</td><td>{row.applied.reorderPoint}</td><td>{row.suggestedQuantity}</td></tr>)}</Table>}
        </>}
      </section>
      <section className="panel"><h2>Overdue sales and purchase lines</h2><p className="muted">{report.overdueLines.basis}</p>
        {report.overdueLines.rows.length ? <>
          <button onClick={() => downloadCsv(`pier-overdue-lines-${report.asOf}`, report.overdueLines.rows.map(row => ({ ...row, sourceUrl: new URL(row.sourceUrl, window.location.origin).href })), { asOf: report.asOf, filters: query, basis: report.overdueLines.basis })}>Download overdue lines CSV</button>
          <Table numeric={[4]} headings={['Source', 'Item', 'Warehouse', 'Due', 'Outstanding']}>
            {report.overdueLines.rows.map(row => <tr key={row.lineId}>
              <td><a href={row.sourceUrl}>{row.reference}</a><small>{row.kind}</small></td>
              <td><ItemName state={state} id={row.itemId} /></td>
              <td>{row.warehouse || 'Unassigned'}<small>{row.timeZone} · as of {day(row.cutoffDate)}</small></td>
              <td>{day(row.dueDate)}<small>{row.dateBasis}</small></td>
              <td>{row.outstandingQuantity} {row.unit}</td>
            </tr>)}
          </Table>
        </> : <Empty>No overdue sales or purchase lines.</Empty>}
      </section>
      <section className="panel"><h2>Overdue orders</h2><p className="muted">Unfinished orders due before the as-of day, with retained day-close misses for reconciliation. Current fulfillment state is shown; closed-day records preserve the state at closing.</p><button onClick={() => exportRows('overdue-orders', report.overdueOrders.rows, `No unfinished order had a promise or ship-by date before ${report.asOf} in ${report.filters.warehouse || 'any warehouse'}.`)}>Download overdue orders CSV</button>{report.overdueOrders.rows.length ? <Table headings={['Order', 'Warehouse', 'Due', 'Current state', 'Reason']}>{report.overdueOrders.rows.map(row => <tr key={row.orderId}><td><a href={`#sales/${row.orderId}`}>{row.order}</a></td><td>{row.warehouse || 'Unassigned'}</td><td>{day(row.dueDate)}</td><td>{row.state}</td><td>{row.reason}</td></tr>)}</Table> : <Empty>No overdue orders.</Empty>}<h3>Retained dispatch closes</h3><button onClick={() => exportRows('dispatch-closes', report.overdueOrders.closedDays, `No dispatch day was closed on or before ${report.asOf}.`)}>Download dispatch closes CSV</button>{report.overdueOrders.closedDays.map(close => <article key={close.id}><h4>{day(close.date)} · {close.warehouse || 'All warehouses'}</h4><p>{close.ordersShipped} orders · {close.units} units · last out {close.lastShipmentAt || 'None'} ({close.timeZone})</p>{close.missed.map((miss: any) => <p key={miss.orderId}>{miss.order}: {miss.boardReason || miss.reason}</p>)}</article>)}</section>
      <section className="panel"><h2>Stock valuation</h2><p className="muted">Remaining FIFO layers or moving-average cost by SKU, location and status. Includes all owned sellable, quarantine and in-transit stock; reservations remain owned stock. Unknown cost quantities are listed separately.</p><Facts values={[{ label: 'Inventory value USD', value: <Amount value={report.valuation.total} unknown="Incomplete" /> }, { label: 'Unvalued quantity (base units)', value: report.valuation.unvaluedQuantity }]} />{!report.valuation.rows.length ? <Empty>No owned stock at this cutoff.</Empty> : <><button onClick={() => exportRows('valuation', report.valuation.rows)}>Download valuation CSV</button><Table numeric={[3, 4, 5]} headings={['Item', 'Location', 'Status', 'Quantity', 'Value USD', 'Unvalued quantity']}>{report.valuation.rows.map(row => <tr key={`${row.itemId}-${row.locationId}-${row.status}`}><td><ItemName state={state} id={row.itemId} /></td><td>{label(locations, row.locationId)}</td><td>{words(row.status)}</td><td>{row.quantity} {unit(state, row.itemId)}</td><td><Amount value={row.value} /></td><td>{row.unvaluedQuantity} {unit(state, row.itemId)}</td></tr>)}</Table></>}
        <h3>Operational value reconciliation</h3><p className="muted">Openings + receipts + returns + signed adjustments − COGS = closing inventory. Differences and unknown amounts need review.</p><button onClick={() => exportRows('reconciliation', [report.valuation.reconciliation])}>Download reconciliation CSV</button><Facts values={Object.entries(report.valuation.reconciliation).map(([key, value]) => ({ label: `${key === 'cogs' ? 'COGS' : words(key)} USD`, value: <Amount value={value} unknown="Incomplete" /> }))} />
      </section>
      <section className="panel"><h2>Shipment sales and gross margin</h2><Facts values={[{ label: 'Revenue USD', value: <Amount value={report.margin.revenue} unknown="Incomplete — unpriced" /> }, { label: 'COGS USD', value: <Amount value={report.margin.cost} unknown="Incomplete — unvalued" /> }, { label: 'Gross margin USD', value: <Amount value={report.margin.margin} unknown="Incomplete" /> }, { label: 'Unpriced / unvalued lines', value: `${report.margin.unpricedLines} / ${report.margin.unvaluedLines}` }]} />{!report.margin.rows.length ? <Empty>No shipped sales in this period.</Empty> : <><button onClick={() => exportRows('shipment-margin', report.margin.rows)}>Download shipment margin CSV</button><Table numeric={[6, 7, 8, 9]} headings={['Shipment', 'Order', 'Item', 'Customer', 'Channel', 'Date (UTC)', 'Shipped quantity', 'Revenue USD', 'COGS USD', 'Margin USD']}>{report.margin.rows.map((row, index) => <tr key={`${row.shipmentId}-${row.itemId}-${index}`}><td><a href={`#sales/${row.shipmentId}`}>{shipments.find(shipment => shipment.id === row.shipmentId)?.reference || row.shipmentId}</a></td><td><a href={`#sales/${row.orderId}`}>{reference(orders.find(order => order.id === row.orderId))}</a></td><td><ItemName state={state} id={row.itemId} /></td><td>{label(customers, row.customerId)}</td><td>{row.channel}</td><td>{day(row.date.slice(0, 10))}</td><td>{row.quantity} {unit(state, row.itemId)}</td><td><Amount value={row.revenue} unknown="Unpriced" /></td><td><Amount value={row.cost} /></td><td><Amount value={row.margin} unknown="Incomplete" /></td></tr>)}</Table></>}</section>
      <section className="panel"><h2>Kit margin after physical returns</h2><p>Operational kit sales at saved order prices less physically returned kits, with their actual component or assembly cost reversed. Financial tax and credit-note reconciliation remains in Books.</p></section>
      <MarginGroups title="Net kit margin" rows={report.kitMargins} name={key=><ItemName state={state} id={key}/>} exportRows={()=>exportRows('net-kit-margin',report.kitMargins)}/>
      <MarginGroups title="Margin by SKU" rows={report.margin.bySku} name={key => <ItemName state={state} id={key} />} exportRows={() => exportRows('margin-by-sku', report.margin.bySku)} />
      <MarginGroups title="Margin by channel" rows={report.margin.byChannel} name={key => key} exportRows={() => exportRows('margin-by-channel', report.margin.byChannel)} />
      <MarginGroups title="Margin by customer" rows={report.margin.byCustomer} name={key => label(customers, key)} exportRows={() => exportRows('margin-by-customer', report.margin.byCustomer)} />
      <section className="panel"><h2>Dead stock</h2><p className="muted">SKU/bin positions with owned stock and no sale shipment, kitting consumption or transfer out within {report.deadStock.days} days before the UTC cutoff, across all owned statuses. New stock ages from its first arrival; a sale shipment, kitting consumption or transfer out resets the inactivity clock. Receipts and physical returns do not reset an existing clock. Last movement includes any stock movement; imported sales history is not available.</p><Facts values={[{ label: 'Dead stock value USD', value: <Amount value={report.deadStock.total} unknown="Incomplete" /> }, { label: 'Inactivity threshold', value: `${report.deadStock.days} days` }]} />{!report.deadStock.rows.length ? <Empty>No stock meets this inactivity definition.</Empty> : <><button onClick={() => exportRows('dead-stock', report.deadStock.rows)}>Download dead stock CSV</button><Table numeric={[2, 3]} headings={['Item', 'Location', 'Owned quantity', 'Value USD', 'Last sale (UTC)', 'Last movement (UTC)']}>{report.deadStock.rows.map(row => <tr key={`${row.itemId}-${row.locationId}`}><td><ItemName state={state} id={row.itemId} /></td><td>{label(locations, row.locationId)}</td><td>{row.quantity} {unit(state, row.itemId)}</td><td><Amount value={row.value} /></td><td>{row.lastSale ? day(row.lastSale.slice(0, 10)) : 'No recorded sale'}</td><td>{row.lastMovement ? <a href="#activity">{day(row.lastMovement.slice(0, 10))}</a> : 'No recorded movement'}</td></tr>)}</Table></>}</section>
      <section className="panel"><h2>Cost method history</h2><p className="muted">Dated owner decisions. Changes use the server’s current date; backdating is unavailable. Historical reports use the method effective at their cutoff.</p>{!report.methodHistory.length ? <Empty>No cost method change recorded.</Empty> : <Table headings={['Effective date', 'Method', 'Recorded by', 'Reason']}>{report.methodHistory.map(row => <tr key={row.id}><td>{when(row.createdAt)}</td><td>{methodName(row.method)}</td><td>{person(state, row.actorId)}</td><td>{row.reason}</td></tr>)}</Table>}</section>
      {state.actor.role === 'owner' && <Form title="Change costing method" submit="Confirm current-date method change" busy={busy} note="This owner decision takes effect today on the server. Review the method and reason before confirming." onSubmit={data => run('costing.method', { method: text(data, 'method'), reason: text(data, 'reason'), confirm: data.get('confirm') === 'on' })}>
        <Select label="Costing method" name="method" rows={[{ id: 'fifo', version: 1, label: 'FIFO' }, { id: 'average', version: 1, label: 'Moving average' }]} /><Field label="Reason for method change" name="reason" /><label className="field"><span><input type="checkbox" name="confirm" required /> I confirm this current-date costing decision.</span></label>
      </Form>}
    </>}
  </>
}
