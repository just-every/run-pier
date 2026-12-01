import { useState } from 'react'
import { ssccFromScan } from '../../pier/edi/sscc'
import { TraceFields, emptyTrace } from '../trace'
import { label, records, unit, type PierState, type RecordData, type RunCommand } from '../api'
import { ItemName, person, reference, when } from '../display'
import { Badge, Empty, Field, Form, Select, Table, text } from '../controls'
import { difference, sum } from '../quantity'
import { Refusal, ScanBox } from './scanner'
import type { reviewNotices } from '../../pier/physical-documents'

type ReviewNotice = ReturnType<typeof reviewNotices>[number] & { shipmentReference?: string }

// Scan-to-receive: one open tally per purchase order. Scans count on the
// server as they happen; posting the tally receives it into the scanned bins
// and keeps every line's over or short on the receipt.

const tally = (receiving: RecordData, poLineId: string) => sum(receiving.scans.filter((scan: any) => scan.poLineId === poLineId).map((scan: any) => scan.quantity))
const open = (line: any) => { const value = difference(line.quantity, line.received); return value.startsWith('-') ? '0' : value }

function ReceivingScan({state,receiving,run,busy}:{state:PierState;receiving:RecordData;run:RunCommand;busy:boolean}) {
  const [trace, setTrace] = useState(emptyTrace)
  const [confirmation, setConfirmation] = useState<{ sscc: string; version: number }>()
  const confirmedSscc = confirmation?.version === receiving.version ? confirmation.sscc : undefined
  const notices: ReviewNotice[] = receiving.notices ?? []
  return <>
    <TraceFields value={trace} onChange={setTrace} />
    {notices.flatMap(notice => notice.cartons
      .filter(carton => carton.lines.every(line => !notice.consumedLines.includes(line.sourceLine)))
      .map(carton => <div key={carton.sscc} role="group" aria-label={`Pallet ${carton.sscc}`}>
        <p>Supplier notice {notice.shipmentReference && <strong>{notice.shipmentReference}</strong>}<small>SSCC {carton.sscc}</small></p>
        <Table headings={['Item', 'Base units', 'Lot', 'Expiry']} numeric={[1]}>
          {carton.lines.map(line => <tr key={line.sourceLine}>
            <td><ItemName state={state} id={line.itemId} /></td>
            <td>{line.quantity} {unit(state, line.itemId)}</td>
            <td>{line.trace?.lot ?? '—'}</td>
            <td>{line.trace?.expiry ?? '—'}</td>
          </tr>)}
        </Table>
        <label className="check"><input type="checkbox" checked={confirmedSscc === carton.sscc} disabled={busy}
          onChange={event => setConfirmation(event.target.checked ? { sscc: carton.sscc, version: receiving.version } : undefined)} />I checked the notice and confirm the whole pallet receipt</label>
      </div>))}
    <ScanBox taskKey={`receiving:${receiving.id}`} label="Scan item or bin"
      hint={confirmedSscc ? 'Scan the confirmed pallet’s SSCC to post it to this bin.' : 'A case barcode receives the whole case. Times repeats one code.'}
      count busy={busy} onScan={async (code, count) => {
        const confirmSscc = confirmedSscc === ssccFromScan(code)
        const saved = await run('receiving.scan', {
          receivingId: receiving.id, code, confirmSscc, ...(confirmSscc ? { version: receiving.version } : {}),
          ...(count ? { count } : {}), trace,
        })
        if (saved) setTrace(value => ({ ...value, serial: '' }))
        return saved
      }} />
  </>
}

export function Receive({ state, run, busy, error }: { state: PierState; run: RunCommand; busy: boolean; error: string }) {
  const pos = records(state, 'purchaseOrders').filter(po => po.status === 'committed'), bins = records(state, 'locations').filter(location => location.kind === 'bin')
  const tallies = records(state, 'receivings').filter(row => row.status === 'open')
  const scanned = records(state, 'receipts').filter(receipt => receipt.receivingId).slice().reverse()
  const waiting = pos.filter(po => !tallies.some(row => row.poId === po.id) && po.lines.some((line: any) => open(line) !== '0'))
  return <>
    {waiting.length ? <Form title="Receive a purchase order by scanning" submit="Start receiving" busy={busy} note="Scan each unit or case barcode as it comes off the truck. Scan a bin label to put the next scans away there." onSubmit={data => run('receiving.start', { poId: text(data, 'poId'), locationId: text(data, 'locationId') })}><Select label="Purchase order" name="poId" rows={waiting.map(po => ({ ...po, label: `${reference(po)} · ${label(records(state, 'parties'), po.supplierId)}` }))} /><Select label="Put away to bin" name="locationId" rows={bins.map(bin => ({ ...bin, label: `${bin.name} · ${bin.warehouse}` }))} /></Form> : !tallies.length && <Empty>No committed purchase orders are waiting to be received.</Empty>}
    {tallies.map(receiving => { const po = pos.find(row => row.id === receiving.poId) || records(state, 'purchaseOrders').find(row => row.id === receiving.poId)!; const lines: { line: any; now: string; gap: string }[] = po.lines.map((line: any) => { const now = tally(receiving, line.id), gap = difference(now, open(line)); return { line, now, gap } }); const over = lines.some(row => row.gap !== '0' && !row.gap.startsWith('-'))
      return <section className="panel" id={`document-${receiving.id}`} key={receiving.id}><h2>Receiving {reference(po)}</h2><p className="muted">{po.supplierId && <>{label(records(state, 'parties'), po.supplierId)} · </>}putting away to <strong>{label(bins, receiving.locationId)}</strong> · started {when(receiving.createdAt)}{receiving.startedBy && <> by {person(state, receiving.startedBy)}</>}</p>
        <ReceivingScan state={state} receiving={receiving} run={run} busy={busy}/>
        <Refusal error={error} />
        {state.actor.role === 'owner' && <details><summary>Link an unknown supplier barcode</summary><Form title="Resolve supplier barcode" submit="Link supplier barcode" busy={busy} note="Linking changes no stock. Scan the code again after reviewing its pack quantity." onSubmit={data => { const item = records(state, 'items').find(item => item.id === text(data, 'itemId'))!; return run('receiving.link', { receivingId: receiving.id, itemId: item.id, version: item.version, code: text(data, 'code'), quantity: text(data, 'quantity'), reason: text(data, 'reason') }) }}><Select label="Purchase order item" name="itemId" rows={records(state, 'items').filter(item => !item.archived && po.lines.some((line: any) => line.itemId === item.id))} /><Field label="Unknown supplier barcode" name="code" /><Field label="Barcode base quantity" name="quantity" inputMode="decimal" /><Field label="Barcode linking reason" name="reason" /></Form></details>}

        <Table numeric={[1, 2, 3, 4]} headings={['Item', 'Ordered', 'Still expected', 'Scanned now', 'Over / short']}>{lines.map(({ line, now, gap }) => <tr key={line.id}><td><ItemName state={state} id={line.itemId} /></td><td>{line.quantity} {unit(state, line.itemId)}</td><td>{open(line)} {unit(state, line.itemId)}</td><td>{now} {unit(state, line.itemId)}</td><td>{gap === '0' ? <Badge>Matches</Badge> : gap.startsWith('-') ? <Badge>{`Short ${gap.slice(1)}`}</Badge> : <Badge>{`Over ${gap}`}</Badge>}</td></tr>)}</Table>
        {receiving.scans.length > 0 && <details><summary>{receiving.scans.length} scans</summary><Table numeric={[2]} headings={['Scanned', 'Item', 'Quantity', 'Bin', '']}>{receiving.scans.slice().reverse().map((scan: any) => <tr key={scan.id}><td><span className="nowrap">{when(scan.at)}</span><small>{scan.code} · {scan.kind}</small></td><td><ItemName state={state} id={scan.itemId} /></td><td>{scan.quantity} {unit(state, scan.itemId)}</td><td>{label(bins, scan.locationId)}</td><td><button className="link" disabled={busy} onClick={() => run('receiving.remove', { receivingId: receiving.id, scanId: scan.id })}>Remove</button></td></tr>)}</Table></details>}
        <Form key={`${receiving.id}-${over}`} title="Post this receipt" submit="Post receipt into bins" busy={busy} disabled={!receiving.scans.length} note="Short lines stay expected on the purchase order. Over-received units post with the reason you give." onSubmit={data => run('receiving.post', { receivingId: receiving.id, version: receiving.version, supplierReference: text(data, 'supplierReference'), overReason: text(data, 'overReason'), ...(state.actor.role === 'owner' ? { landedCost: { freight: text(data, 'freight') || '0', duty: text(data, 'duty') || '0', allocation: text(data, 'allocation') } } : {}) })}><Field label="Supplier delivery reference" name="supplierReference" hint="Packing slip, ASN or bill of lading number." />{over && <Field label="Reason to accept the over-receipt" name="overReason" />}{state.actor.role === 'owner' && <><Field label="Freight on this delivery (USD)" name="freight" defaultValue={po.freight && po.freight !== '0' ? po.freight : '0'} required={false} inputMode="decimal" hint={po.freight && po.freight !== '0' ? `The purchase order estimated USD ${po.freight}. Enter what the carrier billed, or 0.` : 'What the carrier billed for this delivery, or 0.'} /><Field label="Duty on this delivery (USD)" name="duty" defaultValue={po.duty && po.duty !== '0' ? po.duty : '0'} required={false} inputMode="decimal" hint={po.duty && po.duty !== '0' ? `The purchase order estimated USD ${po.duty}.` : 'Import duty paid on this delivery, or 0.'} /><Select label="Spread freight and duty by" name="allocation" defaultValue="value" rows={[{ id: 'value', version: 1, label: 'Value of goods received' }, { id: 'quantity', version: 1, label: 'Units received' }]} /></>}</Form>
      </section> })}
    <section className="panel"><h2>Scanned receipts</h2>{!scanned.length ? <Empty>No scanned receipts yet.</Empty> : <Table headings={['Receipt', 'Purchase order', 'Over / short']}>{scanned.map(receipt => { const po = records(state, 'purchaseOrders').find(row => row.id === receipt.poId); const off = (receipt.variance || []).filter((row: any) => row.over !== '0' || row.short !== '0'); return <tr key={receipt.id}><td><a href={`#purchasing/${receipt.id}`}>{receipt.supplierReference}</a><small>{when(receipt.createdAt)}</small></td><td>{reference(po)}</td><td>{off.length ? off.map((row: any) => <small key={row.poLineId}><ItemName state={state} id={row.itemId} /> · {row.over !== '0' ? `over ${row.over}` : `short ${row.short}`} {unit(state, row.itemId)} (expected {row.expected}, received {row.received})</small>) : 'As expected'}{receipt.overReason && <small>Over-receipt accepted: {receipt.overReason}</small>}</td></tr> })}</Table>}</section>
  </>
}
