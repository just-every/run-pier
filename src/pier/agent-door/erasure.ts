import { agentErasureStatements, operatorPolicyRefs, type AgentArtifactMap } from '../../modules/agent-door/index.ts'
import type { NativeSubject } from '../privacy-plan'
import { packed, recording } from './packed-statements'

/** The native erasure these statements join: its database, the door's replay secret, and its receipt. */
type Erasure = { db: D1Database; secret: string; id: string; at: string }

const retired = { table: 'agent_door_retired_refs', columns: ['digest', 'marker'], unrelated: 'Value-free digests of retired people.' }
const relay = { table: 'agent_door_relay', columns: ['sequence', 'decision_id', 'business'], unrelated: 'Decision and Business ids only.' }
const revocations = { table: 'agent_door_access_revocations', columns: ['issuer', 'origin', 'business', 'installation_id', 'token_id', 'token_exp'], unrelated: 'Signed token ids only.' }
const aliases = { table: 'agent_door_replay_aliases', columns: ['agent', 'alias', 'call_id', 'tombstone'], unrelated: 'Value-free replay aliases.' }
const grants = { table: 'agent_door_installer_grants', columns: ['id', 'token_hash', 'request_jti', 'kid', 'agent', 'agent_name', 'job', 'scopes', 'sponsor', 'issued_at', 'expires_at', 'revoked_at', 'revoked_by', 'revoked_person'], unrelated: 'Agent grants and the opaque ids of the operators they act for.' }
const standing = { table: 'agent_door_standing_approvals', columns: ['id', 'business', 'installation', 'owner', 'native_owner', 'surface', 'rule', 'classes', 'granted_at', 'granted_by_approval', 'revoked_at', 'revoked_by'], unrelated: 'The owner\'s lasting choices, under opaque ids; a retired person\'s own rows go with them.' }
const state = { table: 'agent_door_state', columns: ['id', 'envelope', 'local_document', 'local_revision', 'local_paused', 'decision_lock', 'decision_until'] }
const agents = { table: 'agent_door_agents', columns: ['id', 'name', 'specialist', 'sponsor', 'sponsor_name', 'revoked', 'window', 'requests', 'tombstone'] }

// What can hold a customer's or supplier's records: where their texts are, the decisions a row belongs to, and which
// rows can still be given an answer while an erasure is prepared. The audit's evidence is left out: it holds the policy
// and the day's sums, and is cleared with its row.
const custody = {
  agent_door_calls: { columns: ['agent', 'key', 'digest', 'decision_id', 'created_at', 'state', 'outcome', 'expires_at'], text: "key||coalesce(outcome,'')", links: ['decision_id'], open: "state<>'done'", page: 200 },
  agent_door_audit: { columns: ['sequence', 'id', 'at', 'agent', 'classes', 'row', 'evidence'], text: 'row', links: ['id', "json_extract(row,'$.decision_id')", "json_extract(row,'$.replay_of')"], open: `instr(row,'"outcome":"running"')>0`, page: 2000 },
  agent_door_approvals: { columns: ['id', 'state', 'saved', 'approvals', 'result', 'version'], text: "saved||coalesce(result,'')", links: ["json_extract(saved,'$.decision_id')"], open: 'result IS NULL', page: 200 },
  agent_door_reviews: { columns: ['id', 'state', 'saved', 'marked_by', 'marked_at', 'version'], text: 'saved', links: ["json_extract(saved,'$.decision_id')"], open: '0', page: 500 },
  agent_door_events: { columns: ['sequence', 'id', 'uri', 'event'], text: 'uri||event', links: ["json_extract(event,'$.decision_id')"], open: '0', page: 2000 },
  agent_door_usage: { columns: ['decision_id', 'at', 'seed', 'specialist', 'agent', 'classes'], text: null, links: ['decision_id'], open: '0', page: 0 },
}
type Table = keyof typeof custody
const tables = Object.keys(custody) as Table[]
const linked = (table: Table) => custody[table].links.map(link => `${link} IN (SELECT value FROM json_each(?))`).join(' OR ')

const partyArtifacts: AgentArtifactMap = { artifacts: [
  ...tables.map(table => {
    const { columns, text, links } = custody[table], named = text ? `EXISTS(SELECT 1 FROM json_each(?) subject WHERE instr(${text},subject.value)>0)` : '0', ids = text ? ['ids'] : []
    // The rows chosen when the erasure was prepared, and any written or answered since that concern it. Each part starts
    // from row ids, so checking again as it commits never reads a whole table.
    return { table, columns, match: { sql: `(rowid IN (SELECT value FROM json_each(?)) OR (rowid>? AND (${named} OR ${linked(table)})) OR (rowid IN (SELECT value FROM json_each(?)) AND ${named}))`,
      params: [table, `${table}:after`, ...ids, ...links.map(() => 'decisions'), `${table}:open`, ...ids] } }
  }),
  { ...state, unrelated: 'The agent policy; customers and suppliers are never named in it.' },
  { ...agents, unrelated: 'Agents and the operators they act for.' },
  retired, relay, revocations, aliases, grants, standing,
] }

const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
/** Like Pier's own command redaction (privacy.ts), a stored text is about them when it holds one of their record ids or
 * equals one of their personal values; an email address counts anywhere. */
function mentions(ids: Set<string>, values: Set<string>) {
  const whole = [...values, ...[...ids].filter(id => id.replace(uuid, ''))].map(value => JSON.stringify(value)), emails = [...values].filter(value => /^\S+@\S+$/.test(value))
  return (text: string) => (text.match(uuid) ?? []).some(id => ids.has(id)) || whole.some(value => text.includes(value)) || emails.some(email => text.includes(email))
}

/** Reads one table a page at a time, keeping only row numbers. */
async function scan(db: D1Database, table: Table, about: (text: string) => boolean) {
  const { text, open, page } = custody[table], chosen: number[] = [], unfinished: number[] = []
  let after = 0
  if (!text) return { table, chosen, unfinished, after: (await db.prepare(`SELECT max(rowid) AS last FROM ${table}`).first<{ last: number | null }>())?.last ?? 0 }
  const read = db.prepare(`SELECT rowid AS id,${text} AS body,${open} AS open FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT ${page}`)
  for (let more = true; more;) {
    const rows = (await read.bind(after).all<{ id: number; body: string; open: number }>()).results
    for (const row of rows) { if (about(row.body)) chosen.push(row.id); if (row.open) unfinished.push(row.id) }
    after = rows.at(-1)?.id ?? after
    more = rows.length === page
  }
  return { table, chosen, unfinished, after }
}

/** Redacts what agents' calls retained about an erased customer or supplier, inside the native erasure's own batch.
 * The caller already adds the portability checkpoints. */
export async function erasePartyFromDoor({ db, secret, id, at }: Erasure, ids: Set<string>, values: Set<string>) {
  const scans = await Promise.all(tables.map(table => scan(db, table, mentions(ids, values))))
  const rows = Object.fromEntries(scans.map(({ table, chosen }) => [table, new Set(chosen)])) as Record<Table, Set<number>>, decisions = new Set<string>()
  // A request, its approval, its execution, its answer and its usage share decisions, not always the person's own ids.
  for (let known = -1; known < decisions.size;) {
    known = decisions.size
    const all = JSON.stringify([...decisions])
    const found = await db.batch<{ id: number; links: string }>(tables.map(table => db.prepare(`SELECT rowid AS id,json_array(${custody[table].links.join()}) AS links FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?)) OR ${linked(table)}`)
      .bind(JSON.stringify([...rows[table]]), ...custody[table].links.map(() => all))))
    for (const [index, { results }] of found.entries()) for (const row of results) {
      rows[tables[index]].add(row.id)
      for (const link of JSON.parse(row.links)) if (link) decisions.add(link)
    }
  }
  const named = [...new Set([...ids, ...[...values].filter(value => value.includes('@'))])]
  const subject = { ids: JSON.stringify(named), decisions: JSON.stringify([...decisions]), ...Object.fromEntries(scans.flatMap(({ table, unfinished, after }) => [[table, JSON.stringify([...rows[table]])], [`${table}:after`, after], [`${table}:open`, JSON.stringify(unfinished)]])) }
  return packed(db, await agentErasureStatements({ db: recording(db), secret, map: partyArtifacts, subject, tombstone: { erasure_id: id, at }, checkpoint: async () => [] }))
}

const operatorArtifacts: AgentArtifactMap = { artifacts: [
  ...tables.map(table => ({ table, columns: custody[table].columns, unrelated: 'The company\'s record of agent work stays; the operator\'s name leaves it (operatorNames).' })),
  { ...state, retire: { refs: 'policyRefs' } },
  { ...agents, match: { sql: 'sponsor=?', params: ['operator'] } },
  retired, relay, revocations, aliases, grants, standing,
] }
const anonymous = 'Anonymous operator'
const acting = (at: string) => ({ who: `$.${at}for.id`, set: { [`$.${at}for.name`]: '?2', [`$.${at}label`]: `coalesce(json_extract(@,'$.${at}agent.name'),'Agent')||' for '||?2` } })
/** Everywhere an agent's work names the person it acted for, or who decided, beside their operator id. */
const operatorNames: Array<{ table: Table; column: string; who: string; set: Record<string, string> }> = [
  { table: 'agent_door_audit', column: 'row', who: '$.sponsor.id', set: { '$.sponsor.name': '?2', '$.label': "coalesce(json_extract(@,'$.agent.name'),'Agent')||' for '||?2" } },
  { table: 'agent_door_calls', column: 'outcome', ...acting('receipt.prepared_by.') },
  { table: 'agent_door_approvals', column: 'result', ...acting('receipt.prepared_by.') },
  { table: 'agent_door_events', column: 'event', ...acting('actor.') },
  { table: 'agent_door_events', column: 'event', who: '$.actor.person.id', set: { '$.actor.person.name': '?2' } },
  { table: 'agent_door_approvals', column: 'saved', who: '$.principal.person.id', set: { '$.principal.person.name': '?2', '$.principal.person.email': "''" } },
  { table: 'agent_door_reviews', column: 'saved', who: '$.principal.person.id', set: { '$.principal.person.name': '?2', '$.principal.person.email': "''" } },
]

/** Takes an erased operator's name and address out of what agents did for them, ends those agents and the keys they made,
 * and retires them from the agent policy and the Business roster. The company's record of the work itself stays. */
export async function eraseOperatorFromDoor({ db, secret, id, at }: Erasure, operator: NativeSubject) {
  return [
    ...await agentErasureStatements({ db, secret, map: operatorArtifacts, subject: { operator: operator.id, policyRefs: JSON.stringify(await operatorPolicyRefs(db, operator.id)) }, tombstone: { erasure_id: id, at }, checkpoint: async () => [] }),
    ...operatorNames.map(({ table, column, who, set }) => db.prepare(`UPDATE ${table} SET ${column}=json_replace(${column},${Object.entries(set).map(([path, value]) => `'${path}',${value.replace('@', column)}`).join()}) WHERE json_extract(${column},'${who}')=?1`).bind(operator.id, anonymous)),
    db.prepare(`UPDATE agent_door_approvals SET approvals=(SELECT json_group_array(CASE WHEN json_extract(value,'$.person')=?1 THEN json_replace(value,'$.name',?2) ELSE json(value) END) FROM json_each(approvals)) WHERE instr(approvals,?1)>0`).bind(operator.id, anonymous),
    // A key carries the words its maker named it with.
    db.prepare("UPDATE agent_door_installer_grants SET agent_name='Erased key',revoked_at=coalesce(revoked_at,?2),revoked_by=CASE WHEN revoked_at IS NULL THEN 'erased' ELSE revoked_by END WHERE sponsor=?1 AND agent GLOB 'own:*'").bind(operator.id, Date.parse(at)),
  ]
}
