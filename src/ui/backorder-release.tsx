import { useState } from 'react'
import { records, label, itemLabel, unit, type PierState, type RecordData, type RunCommand } from './api'
import { Field, Form, Select, Table, text, Badge } from './controls'
import { fromMillionths } from './quantity'

const fields = ['promiseDate', 'customerPriority', 'orderDate']
const permutations = fields.flatMap(a => fields.filter(b => b !== a).map(b => [a, b, fields.find(c => c !== a && c !== b)!]))
const names: Record<string, string> = { promiseDate: 'Promise date', customerPriority: 'Customer priority', orderDate: 'Order date' }

function AutomaticRelease({ state, run, busy, warehouses }: { state: PierState; run: RunCommand; busy: boolean; warehouses: RecordData[] }) {
  const [preview, setPreview] = useState<RecordData | null>(null)
  const rules = records(state, 'workflowRules').filter(rule => rule.kind === 'receipt-allocation')
  const available = warehouses.filter(warehouse => !rules.some(rule => !rule.killed && rule.warehouses.includes(warehouse.id)))
  return <>
    <h3>Automatic receipt allocation</h3>
    <p>Enable a rule for each warehouse that should fill backorders on the next scheduled check. Each preview uses the receipt’s available untracked stock for individual items. Lot, serial and kit allocations require manual review.</p>
    {!!available.length && <Form title="Create receipt allocation rule" submit="Save receipt allocation rule" busy={busy} onSubmit={data => {
      const warehouse = text(data, 'warehouse')
      return run('workflow.save', { name: `Receipt allocation · ${warehouse}`, kind: 'receipt-allocation', warehouses: [warehouse], supplierIds: [], perRunBudget: '0', dailyBudget: '0', cadenceMinutes: 15, automaticApproval: false })
    }}><Select label="Automatic allocation warehouse" name="warehouse" rows={available} /></Form>}
    {rules.map(rule => {
      const current = preview?.id === rule.id && preview.version === rule.version ? preview : null
      const payload = { ruleId: rule.id, version: rule.version }
      const priorityChanged = rule.enabled && rule.priorityVersion !== (records(state, 'backorderPolicies')[0]?.version ?? 0)
      return <section className="record" key={rule.id}>
        <h4>{rule.name}</h4><Badge>{rule.killed ? 'Stopped' : priorityChanged ? 'Priority review required' : rule.enabled ? 'Enabled' : 'Paused'}</Badge>
        {!rule.killed && <div className="actions">
          <button disabled={busy} onClick={() => run('workflow.preview', payload, { onResult: setPreview })}>Preview rule</button>
          {rule.enabled && <button disabled={busy} onClick={() => run('workflow.pause', payload)}>Pause rule</button>}
          <button disabled={busy} onClick={() => run('workflow.kill', payload)}>Stop rule permanently</button>
        </div>}
        {current && !rule.killed && <>
          <p>{current.warehouse} · {current.priority.map((field: string) => names[field]).join(' → ')}</p>
          {current.problems.map((problem: string) => <p key={problem}>{problem}</p>)}
          <button disabled={busy || !!current.problems.length} onClick={() => run('workflow.enable', { ...payload, previewHash: current.previewHash })}>Enable reviewed rule</button>
        </>}
      </section>
    })}
  </>
}

export function BackorderRelease({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  const policies = records(state, 'backorderPolicies'), policy = policies[0]
  const warehouses = [...new Set<string>(records(state, 'locations').filter(l => l.kind === 'bin').map(l => l.warehouse))].map(w => ({ id: w, name: w, version: 1 }))
  return <section className="panel backorder-fill"><h2>Fill backorders</h2><p>Review waiting orders in the owner’s priority order. Release allocates free sellable stock from the selected receipt bins once; existing allocations stay with their orders. It sends no customer message and changes no promise.</p>
    {state.actor.role === 'owner' && <><Form title="Backorder priority rule" submit="Save backorder priority" busy={busy} onSubmit={data => run('backorder.priority', { version: policy?.version ?? 0, priority: text(data, 'priority').split(','), reason: text(data, 'reason') })}><label className="field"><span>Priority order</span><select name="priority" defaultValue={(policy?.priority || fields).join(',')}>{permutations.map(p => <option key={p.join(',')} value={p.join(',')}>{p.map(f => names[f]).join(' → ')}</option>)}</select></label><Field label="Priority rule reason" name="reason" /></Form>
    <Form title="Customer backorder priority" submit="Save customer priority" busy={busy} onSubmit={data => { const customer = records(state, 'parties').find(c => c.id === text(data, 'customerId'))!; return run('backorder.customerPriority', { customerId: customer.id, version: customer.version, priority: Number(text(data, 'priority')), reason: text(data, 'reason') }) }}><Select label="Priority customer" name="customerId" rows={records(state, 'parties').filter(c => c.kind === 'customer')} /><Field label="Customer priority (0 to 100)" name="priority" type="number" min="0" max="100" /><Field label="Customer priority reason" name="reason" /></Form>
    <AutomaticRelease state={state} run={run} busy={busy} warehouses={warehouses} /></>}
    <Form title="Prepare receipt fill list" submit="Review receipt allocations" busy={busy} onSubmit={data => run('backorder.prepare', { receiptId: text(data, 'receiptId'), warehouse: text(data, 'warehouse'), reason: text(data, 'reason') })}><Select label="Received supply" name="receiptId" rows={records(state, 'receipts').map(r => ({ ...r, label: r.supplierReference || r.id }))} /><Select label="Fill warehouse" name="warehouse" rows={warehouses} /><Field label="Allocation review reason" name="reason" /></Form>
    {records(state, 'backorderReleases').filter(release => release.status !== 'superseded').map(release => <section key={release.id} className="record">
      <h3>Receipt allocation review · {label(records(state, 'receipts').map(r => ({ ...r, name: r.supplierReference })), release.receiptId)}</h3>
      <Badge>{release.status !== 'prepared' ? release.status : release.reviewProblem || release.previewProblem ? 'Needs review' : release.workflow ? 'Scheduled' : 'prepared'}</Badge>
      <p>{release.warehouse} · {release.priority.map((field: string) => names[field]).join(' → ')}</p>
      {release.status === 'prepared' && release.reviewProblem && <p>{release.reviewProblem}</p>}
      {release.status === 'prepared' && release.previewProblem && release.previewProblem !== release.reviewProblem && <p>{release.previewProblem}</p>}
      {release.status === 'prepared' && !release.orders.length && <p>No backorders can be filled from these bins.</p>}
      {release.receiptBound ? <Table headings={['Rank', 'Order', 'Item', 'Bin', 'Quantity']} numeric={[0, 4]}>
        {release.orders.flatMap((order: any, index: number) => order.allocations.map((allocation: any) => <tr key={`${allocation.orderLineId}:${allocation.locationId}`}>
          <td>{index + 1}</td><td>{order.reference}</td><td>{itemLabel(state, allocation.itemId)}</td><td>{label(records(state, 'locations'), allocation.locationId)}</td>
          <td>{fromMillionths(allocation.quantity)} {unit(state, allocation.itemId)}</td>
        </tr>))}
      </Table> : <Table headings={['Rank', 'Order', 'New base units']} numeric={[0, 2]}>
        {release.orders.map((order: any, index: number) => <tr key={order.orderId}><td>{index + 1}</td><td>{order.reference}</td><td>{order.added}</td></tr>)}
      </Table>}
      {release.status === 'prepared' && (release.canRefresh
        ? <button disabled={busy} onClick={() => run('backorder.prepare', { releaseId: release.id, version: release.version, receiptId: release.receiptId, warehouse: release.warehouse, reason: 'Refresh receipt allocation review' })}>Refresh fill list</button>
        : <button disabled={busy || !!release.previewProblem || !release.orders.length} onClick={() => run('backorder.release', { releaseId: release.id, version: release.version })}>Release reviewed backorders</button>)}
    </section>)}
  </section>
}
