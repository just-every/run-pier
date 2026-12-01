import { records, label, type PierState, type RecordData, type RunCommand } from './api'
import { Field, Form, Select, Table, text, Badge } from './controls'
import { ItemName, when } from './display'
import { useState } from 'react'
import { CENT, money, usdText } from '../pier/money'

function BinTask({ state, take, bin, run, busy }: any) {
  const [rows, setRows] = useState([0])
  return <Form title={`Blind count: ${label(records(state, 'locations'), bin.locationId)}`} submit="Save blind count" busy={busy} note={bin.stale ? 'Stock moved. This physical submission captures a fresh frontier; recount every position.' : 'Expected quantities are hidden. Scan the bin and each observed item; quantities are base units.'} onSubmit={data => run('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: bin.locationId, binCode: text(data, 'binCode'), reason: text(data, 'reason'), lines: rows.filter(i => text(data, `code-${i}`)).map(i => ({ itemCode: text(data, `code-${i}`), status: text(data, `status-${i}`), identityCode: text(data, `identity-${i}`), quantity: text(data, `quantity-${i}`) })) })}>
    <Field label="Scanned bin code" name="binCode" />
    {rows.map(i => <fieldset key={i}><legend>Physical position {i + 1}</legend><Field label={`Item code ${i + 1}`} name={`code-${i}`} required={false} /><label className="field"><span>Position status</span><select name={`status-${i}`}><option value="sellable">Sellable</option><option value="quarantine">Quarantine</option></select></label><Field label={`Lot or serial code ${i + 1}`} name={`identity-${i}`} required={false} hint="Required for tracked stock; scan its retained identity code." /><Field label={`Base quantity ${i + 1}`} name={`quantity-${i}`} required={false} inputMode="decimal" /></fieldset>)}
    <button type="button" onClick={() => setRows(previous => [...previous, previous.length])}>Add physical position</button><Field label="Physical count reason" name="reason" />
  </Form>
}

const reviewKey = (line: any) => `${line.locationId}-${line.itemId}-${line.status}-${line.identityId ?? ''}`

function StocktakeReview({ state, take, run, busy }: { state: PierState; take: RecordData; run: RunCommand; busy: boolean }) {
  const [editing, edit] = useState<{ position: string; version: number }>()
  const lines = take.result || take.preview
  const canValue = (line: any) => state.actor.role === 'owner' && take.status === 'open' && line.counted &&
    line.delta !== '0' && !line.delta.startsWith('-') && !take.bins.find((bin: any) => bin.locationId === line.locationId)?.stale
  const selected = editing?.version === take.version && lines.find((line: any) => reviewKey(line) === editing.position && canValue(line))
  const locations = records(state, 'locations')
  return <><details><summary>Review counted and uncounted positions</summary>
    <Table headings={['Bin', 'Item', 'Status', 'Captured', 'Physical or rule', 'Variance', 'USD variance', 'Review']} numeric={[3, 4, 5, 6]}>
      {lines.map((line: any) => <tr key={reviewKey(line)}>
        <td>{label(locations, line.locationId)}</td><td><ItemName state={state} id={line.itemId} /></td>
        <td>{line.status}{line.identityId && <small>{records(state, 'traceIdentities').find(i => i.id === line.identityId)?.code}</small>}</td>
        <td>{line.expected}</td><td>{line.quantity} · {line.counted ? 'counted' : 'uncounted rule'}</td><td>{line.delta}</td>
        <td>{line.valueCents === null ? 'Unknown' : usdText(money(BigInt(line.valueCents) * CENT))}
          {line.gainCost && <small>{usdText(line.gainCost.unitCost)} per base unit · {line.gainCost.reference}</small>}
        </td>
        <td>{line.recountRequired ? 'Recount required' : 'Ready'}
          {canValue(line) && <button type="button" disabled={busy || !!selected} onClick={() => edit({ position: reviewKey(line), version: take.version })}>{line.gainCost ? 'Edit gain cost' : 'Enter gain cost'}</button>}
        </td>
      </tr>)}
    </Table>
    {selected && <Form key={reviewKey(selected)} title="Value stocktake gain" submit="Save gain cost" busy={busy} onSubmit={async data => {
      const { locationId, itemId, status, identityId } = selected
      if (await run('stocktake.valueGain', { stocktakeId: take.id, version: take.version, locationId, itemId, status, identityId, unitCost: text(data, 'unitCost'), reference: text(data, 'reference') })) edit(undefined)
    }}>
      <p><ItemName state={state} id={selected.itemId} /> · {label(locations, selected.locationId)} · {selected.status}
        {selected.identityId && <> · {records(state, 'traceIdentities').find(i => i.id === selected.identityId)?.code}</>}
      </p>
      <Field label="USD cost per base unit" name="unitCost" defaultValue={selected.gainCost?.unitCost} inputMode="decimal" autoFocus />
      <Field label="Cost source" name="reference" defaultValue={selected.gainCost?.reference} hint="Enter the invoice, receipt or other record supporting this cost." />
      <button type="button" disabled={busy} onClick={() => edit(undefined)}>Cancel cost entry</button>
    </Form>}
  </details>
  {state.actor.role === 'owner' && take.status === 'open' && <div className="actions">
    <button disabled={busy || !!selected} onClick={() => run('stocktake.approve', { stocktakeId: take.id, version: take.version })}>Approve stocktake adjustments</button>
    <button disabled={busy} onClick={() => run('stocktake.cancel', { stocktakeId: take.id, version: take.version, reason: 'Owner cancelled stocktake from Counts' })}>Cancel stocktake and lift freeze</button>
  </div>}</>
}

export function Stocktakes({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const owner = state.actor.role === 'owner'
  const warehouses = [...new Set<string>(records(state, 'locations').filter(l => l.kind === 'bin').map(l => l.warehouse))].map(w => ({ id: w, name: w, version: 1 }))
  return <>{owner && <Form title="Start warehouse stocktake" submit="Capture warehouse stocktake" busy={busy} note="Choose all bins or a comma-separated list of zones. A frozen scope refuses stock movements, reservations and picks until approval or cancellation." onSubmit={data => run('stocktake.start', { warehouse: text(data, 'warehouse'), zones: text(data, 'zones').split(',').map(z => z.trim()).filter(Boolean), frozen: text(data, 'mode') === 'frozen', quantityThreshold: text(data, 'quantityThreshold'), valueThreshold: text(data, 'valueThreshold'), reason: text(data, 'reason') })}>
    <Select label="Stocktake warehouse" name="warehouse" rows={warehouses} /><Field label="Zones (blank for all)" name="zones" required={false} /><label className="field"><span>Stocktake mode</span><select name="mode"><option value="frozen">Freeze scoped bins</option><option value="live">Keep live; require current frontiers</option></select></label><Field label="Quantity recount threshold" name="quantityThreshold" inputMode="decimal" /><Field label="USD recount threshold" name="valueThreshold" inputMode="decimal" /><Field label="Stocktake reason" name="reason" />
  </Form>}
  {records(state, 'stocktakes').map(take => <section className="panel" key={take.id}><h2>{take.reference} · {take.warehouse}</h2><Badge>{take.status === 'open' && take.frozen ? 'Frozen stocktake' : take.status}</Badge><p>{take.reason} · Captured {when(take.createdAt)} · Ledger: not posted</p>
    {take.status === 'open' && <>{owner && take.zones.map((zone: any) => <Form key={zone.zone} title={`Zone: ${zone.zone}`} submit="Save zone rule" busy={busy} onSubmit={data => run('stocktake.zone', { stocktakeId: take.id, version: take.version, zone: zone.zone, uncounted: text(data, 'uncounted'), assignedTo: text(data, 'assignedTo') })}><Select label="Count assignee" name="assignedTo" rows={state.people || []} defaultValue={zone.assignedTo} /><label className="field"><span>Uncounted positions</span><select name="uncounted" defaultValue={zone.uncounted || ''} required><option value="">Choose before approval</option><option value="unchanged">Leave unchanged</option><option value="zero">Set to zero</option></select></label></Form>)}
      {take.bins.filter((bin: any) => owner || take.zones.find((z: any) => z.zone === bin.zone)?.assignedTo === state.actor.id).map((bin: any) => <details key={bin.locationId}><summary>{label(records(state, 'locations'), bin.locationId)} · {bin.zone} · {bin.stale ? 'Stale; recount' : bin.observations ? 'Count saved' : 'Uncounted'}</summary><BinTask state={state} take={take} bin={bin} run={run} busy={busy} /></details>)}
    </>}
    {(owner || take.status !== 'open') && <StocktakeReview state={state} take={take} run={run} busy={busy} />}
  </section>)}
  </>
}
