import { agentErasureStatements, type AgentArtifactMap } from '../../modules/agent-door/index.ts'

// ?1 holds the erased customer's or supplier's record ids and personal values. Like Pier's own command redaction
// (privacy.ts), a stored text is about them when it equals one of those exactly, wherever it sits in the JSON.
const names = (column: string) => `EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(${column}) THEN ${column} ELSE json_quote(${column}) END) said
  JOIN json_each(?1) subject ON said.value=subject.value WHERE said.type='text')`
const calls = `${names('outcome')}`, audits = `${names('row')} OR ${names('evidence')}`, reviews = names('saved')
const approvals = `${names('saved')} OR ${names('result')}`
const decision = "json_extract(saved,'$.decision_id')"
/** Every decision one mention belongs to, so its request, answer, approval, review and events go together. */
const decisions = `SELECT decision_id FROM agent_door_calls WHERE ${calls} UNION SELECT ${decision} FROM agent_door_approvals WHERE ${approvals}
  UNION SELECT ${decision} FROM agent_door_reviews WHERE ${reviews} UNION SELECT id FROM agent_door_audit WHERE ${audits}`
const match = (sql: string) => ({ sql, params: ['values'] })

const partyArtifacts: AgentArtifactMap = { artifacts: [
  { table: 'agent_door_retired_refs', columns: ['digest', 'marker'], unrelated: 'Value-free digests of retired people.' },
  { table: 'agent_door_relay', columns: ['sequence', 'decision_id', 'business'], unrelated: 'Decision and Business ids only.' },
  { table: 'agent_door_access_revocations', columns: ['issuer', 'origin', 'business', 'installation_id', 'token_id', 'token_exp'], unrelated: 'Signed token ids only.' },
  { table: 'agent_door_state', columns: ['id', 'envelope', 'local_document', 'local_revision', 'local_paused', 'decision_lock', 'decision_until'], unrelated: 'The agent policy; customers and suppliers are never named in it.' },
  { table: 'agent_door_agents', columns: ['id', 'name', 'specialist', 'sponsor', 'sponsor_name', 'revoked', 'window', 'requests', 'tombstone'], unrelated: 'Agents and the operators they act for.' },
  { table: 'agent_door_calls', columns: ['agent', 'key', 'digest', 'decision_id', 'created_at', 'state', 'outcome', 'expires_at'], match: match(`decision_id IN (${decisions})`) },
  { table: 'agent_door_audit', columns: ['sequence', 'id', 'at', 'agent', 'classes', 'row', 'evidence'], match: match(`rowid IN (WITH selected(decision_id) AS MATERIALIZED (${decisions})
    SELECT rowid FROM agent_door_audit WHERE id IN (SELECT decision_id FROM selected) OR json_extract(row,'$.decision_id') IN (SELECT decision_id FROM selected) OR json_extract(row,'$.replay_of') IN (SELECT decision_id FROM selected))`) },
  { table: 'agent_door_approvals', columns: ['id', 'state', 'saved', 'approvals', 'result', 'version'], match: match(`${decision} IN (${decisions})`) },
  { table: 'agent_door_reviews', columns: ['id', 'state', 'saved', 'marked_by', 'marked_at'], match: match(`${decision} IN (${decisions})`) },
  { table: 'agent_door_events', columns: ['sequence', 'id', 'uri', 'event'], match: match(`${names('event')} OR json_extract(event,'$.decision_id') IN (${decisions})`) },
  { table: 'agent_door_usage', columns: ['decision_id', 'at', 'seed', 'specialist', 'agent', 'classes'], match: match(`decision_id IN (${decisions})`) },
  { table: 'agent_door_replay_aliases', columns: ['agent', 'alias', 'call_id', 'tombstone'], unrelated: 'Value-free replay aliases.' },
  { table: 'agent_door_installer_grants', columns: ['id', 'token_hash', 'request_jti', 'kid', 'agent', 'agent_name', 'job', 'scopes', 'sponsor', 'issued_at', 'expires_at', 'revoked_at', 'revoked_by', 'revoked_person'], unrelated: 'Agent grants and the operators they act for.' },
] }

/** Redacts what agents' calls retained about an erased customer or supplier, inside the native erasure's own batch.
 * The caller already adds the portability checkpoints. */
export const erasePartyFromDoor = (db: D1Database, secret: string, values: Iterable<string>, erasure: { id: string; at: string }) =>
  agentErasureStatements({ db, secret, map: partyArtifacts, subject: { values: JSON.stringify([...values]) }, tombstone: { erasure_id: erasure.id, at: erasure.at }, checkpoint: async () => [] })
