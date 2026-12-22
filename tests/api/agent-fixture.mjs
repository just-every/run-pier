import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A disposable installer: its public ring for the installation, and its signature on grant requests. */
export function installerKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), kid = 'fixture-installer';
  return {
    ring: JSON.stringify({ [kid]: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' } }),
    async issue(origin, { id = 'shop', name = 'Shop agent', scope = 'pier:read pier:write', job = 'run-stock' } = {}) {
      const iat = Math.floor(Date.now() / 1000);
      const signed = `${encode({ alg: 'ES256', kid, typ: 'rer-agent-installer-grant+jwt' })}.${encode({ v: 1, aud: `${origin}/api/rer/agent-grants`, jti: randomUUID(), iat, exp: iat + 60, agent: { id, name }, job, scope, expires_in: 86400 })}`;
      const signature = createSign('SHA256').update(signed).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      const response = await fetch(`${origin}/api/rer/agent-grants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request: `${signed}.${signature}` }) });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
  };
}

/** The agent's own MCP calls, on nothing but its grant: {result} or the refusal's {code, …fields}. */
export function agentClient(origin, token) {
  return async (name, args = {}, { key = randomUUID(), headers = {} } = {}) => {
    const response = await fetch(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: name.endsWith('.read') || name.endsWith('.ask') ? args : { ...args, idempotency_key: key } } }) });
    const reply = await response.json();
    if (reply.error) return { code: reply.error.data?.code ?? reply.error.message };
    return reply.result.isError ? reply.result._meta['com.runeditrun/error'] : { result: reply.result.structuredContent };
  };
}
