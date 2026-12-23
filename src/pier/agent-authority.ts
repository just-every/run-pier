/** The agent a door call is made by; the actor itself stays the person it acts for. */
export type ActorAgent = {
  id: string;
  name: string;
  /** The Business's signed policy governs the door, so its pause and revocations apply. */
  paired: boolean;
  /** Set for a call admitted by a Business token. */
  consent?: string;
  /** Set for a call admitted by an installer-issued grant or by a key the owner made. */
  grantId?: string;
  /** That grant is a key the owner made (/agents/keys): it ends with the access its maker had then. */
  ownKey?: boolean;
  /** People who approved this exact call on the Agents page. */
  approvedBy: string[];
  /** The agent says this is a separate one, not a repeat of the same call (agent-door/repeats.ts). */
  again?: boolean;
};

/** The version of a person's access: it changes with their operator role or status, and with their Pier role. */
export const accessVersionSql = `SELECT o.version||'.'||COALESCE((SELECT version FROM pier_records WHERE kind='roles' AND id=o.id),0) AS version FROM oa_operators o WHERE o.id=?`;

/** A call a person approved outlives the grant or key that asked for it: only an owner's revocation ends it, not a renewal or its own end. */
function grantAuthority(operatorId: string, agent: ActorAgent): [string, ...(string | number)[]] {
  const approved = agent.approvedBy.length > 0;
  const life = approved ? "(revoked_at IS NULL OR revoked_by='superseded')" : 'revoked_at IS NULL AND expires_at>?';
  return [`EXISTS(SELECT 1 FROM agent_door_installer_grants WHERE id=? AND agent=? AND sponsor=? AND ${life}${agent.ownKey ? ` AND kid=(${accessVersionSql})` : ''})`,
    agent.grantId!, agent.id, operatorId, ...(approved ? [] : [Date.now()]), ...(agent.ownKey ? [operatorId] : [])];
}

const unrevoked = (list: 'agents' | 'consents') => `NOT EXISTS(SELECT 1 FROM agent_door_state d,json_each(d.envelope,'$.revoked.${list}') WHERE d.id=1 AND value=?)`;

/** An agent has no session. This stands in its place inside the same atomic write: the person's own confirmed
 * second factor where one is required, and an agent, credential and door that are all still allowed to act. */
export function agentAuthority(operatorId: string, agent: ActorAgent) {
  const rules: [string, ...(string | number)[]][] = [
    ['(NOT EXISTS(SELECT 1 FROM pier_strong_policy WHERE id=1 AND required=1) OR EXISTS(SELECT 1 FROM pier_strong_users u JOIN pier_strong_factors f ON f.operator_id=u.operator_id AND f.generation=u.generation WHERE u.operator_id=? AND f.confirmed=1 AND u.restore_paused=0))', operatorId],
    ['NOT EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=1)'],
    ['EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0)', agent.id, operatorId],
    agent.grantId ? grantAuthority(operatorId, agent) : ['EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)'],
  ];
  if (agent.paired) rules.push(
    ["EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND json_extract(envelope,'$.paused')=0)"],
    [unrevoked('agents'), agent.id], [unrevoked('consents'), agent.consent ?? '']);
  return { sql: rules.map(([sql]) => sql).join(' AND '), params: rules.flatMap(([, ...params]) => params) };
}
