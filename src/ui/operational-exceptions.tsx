import { records, unit, type PierState, type RecordData, type RunCommand } from './api'
import { Badge, Empty, Evidence, Facts, Field, Form, Select, Table, text } from './controls'
import { ItemName, person, when, words } from './display'
import './style/operational-exceptions.css'

function CountCaseEvidence({ state, record }: { state: PierState; record: RecordData }) {
  const { recountId, recount } = record.evidence
  return <>
    <div className="actions">
      <a href={`#counts/${record.sourceId}`}>Open original count</a>
      {recountId && <a href={`#counts/${recountId}`}>Open recount</a>}
    </div>
    <Table headings={['Item', 'Status', 'Expected', 'Counted']} numeric={[2, 3]}>
      {record.count.lines.map((line: RecordData) => <tr key={`${line.itemId}-${line.status}`}>
        <td><ItemName state={state} id={line.itemId} /></td><td>{words(line.status)}</td>
        <td>{line.expected} {unit(state, line.itemId)}</td><td>{line.quantity} {unit(state, line.itemId)}</td>
      </tr>)}
    </Table>
    {recount && <p>Recount approved by {person(state, recount.approval.actorId)} on {when(recount.approval.at)}.</p>}
  </>
}

function CountCaseHistory({ record }: { record: RecordData }) {
  const recount = record.closure?.recount
  return <>
    <Facts values={[
      { label: 'Original count reason', value: record.count.reason },
      ...(recount ? [{ label: 'Recount reason', value: recount.reason }] : []),
    ]} />
    {recount && (recount.movementIds.length
      ? <ul>{recount.movementIds.map((id: string, index: number) => <li key={id}><a href={`#activity/${id}`}>Open adjustment movement {index + 1}</a></li>)}</ul>
      : <p>The approved recount matched stock. No adjustment was posted.</p>)}
    <Evidence value={{ cancellation: record.cancellation, history: record.history.map(({ evidence, ...entry }: RecordData) => entry) }} />
  </>
}

export function OperationalExceptions({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  if (state.actor.role !== 'owner') return null
  const policy = records(state, 'operationalExceptionPolicies')[0], cases = records(state, 'operationalExceptions')
  const owners = records(state, 'operators').filter(o => o.status === 'active' && (records(state, 'roles').find(r => r.id === o.id)?.role ?? (o.role === 'owner' ? 'owner' : 'viewer')) === 'owner')
  return <section className="panel operational-cases" aria-label="Operational cases"><h2>Operational cases</h2>
    <button disabled={busy || !policy?.enabled} onClick={() => run('exception.check', {})}>Check for cases</button>
    {!cases.length && <Empty>No operational cases recorded.</Empty>}
    {cases.map(record => {
      const countCase = record.kind === 'count-discrepancy'
      return <details key={record.id} data-case-id={record.id}><summary>{record.reference} · {words(record.kind)} · <Badge>{words(record.status)}</Badge></summary>
        <Facts values={[{ label: 'Assigned owner', value: record.assigneeId ? person(state, record.assigneeId) : 'Unassigned' }, { label: 'Due', value: when(record.dueAt) }, { label: 'Next action', value: record.nextAction }, { label: 'Escalation', value: record.escalatedAt ? `${record.escalationReason} ${record.escalatedTo ? person(state, record.escalatedTo) : ''}` : 'Not escalated' }]} />
        {record.assigneeProblem && <p>{record.assigneeProblem}</p>}
        {countCase ? <CountCaseEvidence state={state} record={record} /> : <a href={record.kind === 'overdue-po-confirmation' ? `#purchasing/${record.sourceId}` : `#sales/${record.sourceId}`}>Open source document</a>}
        {record.reopenReason && <p>Reopened: {record.reopenReason}</p>}
        {record.status === 'open' && <><p>{record.evidence?.reason}</p><Form title="Assign next action" submit="Save next action" busy={busy} onSubmit={data => run('exception.assign', { exceptionId: record.id, version: record.version, assigneeId: text(data, 'assigneeId'), dueAt: new Date(text(data, 'dueAt')).toISOString(), nextAction: text(data, 'nextAction') })}>
          <Select key={record.assigneeId ?? 'unassigned'} label="Assigned owner" name="assigneeId" rows={owners} defaultValue={record.assigneeId ?? ''} /><Field label="Due date and time" name="dueAt" type="datetime-local" defaultValue={new Date(Date.parse(record.dueAt) - new Date(record.dueAt).getTimezoneOffset() * 60000).toISOString().slice(0, 16)} /><Field label="Next action" name="nextAction" defaultValue={record.nextAction} />
        </Form><button disabled={busy} onClick={() => run('exception.resolve', { exceptionId: record.id, version: record.version })}>Check closure evidence</button>
        <details><summary>Cancel this case</summary><Form title="Document case cancellation" submit="Cancel case" secondary busy={busy} note={countCase ? 'The count remains available for warehouse review.' : 'This closes only the case. The purchase or customer order keeps its existing obligations.'} onSubmit={data => run('exception.cancel', { exceptionId: record.id, version: record.version, reason: text(data, 'reason'), confirm: data.get('confirm') === 'on' })}><Field label="Cancellation reason" name="reason" /><label><input name="confirm" type="checkbox" required /> I authorize this documented case cancellation</label></Form></details></>}
        <details><summary>Closure and case history</summary>{countCase ? <CountCaseHistory record={record} /> : <Evidence value={{ closure: record.closure, cancellation: record.cancellation, history: record.history }} />}</details>
      </details>
    })}
  </section>
}
