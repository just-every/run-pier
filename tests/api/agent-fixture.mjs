import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { canonical as canonicalJson } from '../../src/modules/agent-door/conformance/crypto.mjs';
import { ownerSigninDigest } from '../../src/modules/operator-auth/owner-signin-grant.mjs';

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

/** An invented Business that holds the installation's owner-claim key: it links its owner, decides policy, signs Opens
 * and its agent's tokens. */
export function invented(email) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), kid = 'fixture-business', iss = 'https://business.example.test', installation = randomUUID(), business = 'fixture-company';
  const owner = randomUUID(), agent = randomUUID(), consent = randomUUID(), now = () => Math.floor(Date.now() / 1000);
  const sign = (typ, claims) => {
    const signed = `${encode({ alg: 'ES256', kid, typ })}.${encode(claims)}`;
    return `${signed}.${createSign('SHA256').update(signed).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  };
  return {
    bindings: { OWNER_EMAIL: email, RER_OWNER_CLAIM_ISSUER: iss, RER_OWNER_CLAIM_INSTALLATION_ID: installation, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [kid]: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' } }) },
    /** Links the owner, then holds every agent's call for a person. */
    async link(h) {
      const iat = now(), document = { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: 'all', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }], spend: { none: true } };
      const settings = sign('rer-business-settings+jwt', { v: 1, iss, aud: h.origin, sub: installation, business, email, owner_id: owner, jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: {}, logo: null, team: null });
      const sha = createHash('sha256').update(canonicalJson(document)).digest('hex');
      const policy = sign('rer-agent-policy+jwt', { v: 1, iss, aud: h.origin, sub: installation, business, seq: 1, revision: 1, paused: false, catalogue: document.catalogue, document,
        revision_signature: sign('rer-agent-policy-revision+jwt', { business, revision: 1, document_sha256: sha }), iat, exp: iat + 300 });
      return [(await h.request('/api/rer/business-settings', { method: 'POST', body: { settings } })).status, (await h.request('/api/rer/agent-policy', { method: 'POST', body: { policy } })).status];
    },
    token: origin => sign('at+jwt', { iss, aud: `${origin}/mcp`, sub: owner, email, act: { sub: agent, name: 'Company agent', specialist: 'inventory controller' }, client_id: 'fixture-client', scope: 'pier:read pier:write', business, consent, jti: randomUUID(), iat: now(), exp: now() + 300 }),
    /** The owner's browser opening Pier from the Business: the cookies it holds afterwards. */
    async open(h) {
      const id = `business_open:${randomUUID()}`, token = randomBytes(32).toString('base64url'), at = Date.now(), iat = now();
      await h.db.prepare("INSERT INTO oa_business_opens(id,token_hash,operator_id,operator_version,created_at,expires_at,issuer_origin,tool_origin) SELECT ?,?,id,version,?,?,?,? FROM oa_operators WHERE role='owner'")
        .bind(id, await ownerSigninDigest(token), at, at + 60000, iss, h.origin).run();
      const signed = sign('rer-business-open+jwt', { v: 1, iss, aud: h.origin, installationId: installation, sub: owner, jti: id, iat, exp: iat + 60 });
      const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
      const post = (path, origin, fields, as) => h.request(path, { method: 'POST', as, body: new URLSearchParams({ ...fields, signed }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
      return cookies(await post('/auth/owner-signin', h.origin, { businessOpen: id }, cookies(await post('/auth/business-open', iss, { token }, ''))));
    },
  };
}

/** The agent's own MCP calls, on nothing but its grant: {result} or the refusal's {code, …fields}. */
export function agentClient(origin, token, send = fetch) {
  return async (name, args = {}, { key = randomUUID(), headers = {} } = {}) => {
    const response = await send(`${origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: name.endsWith('.read') || name.endsWith('.ask') ? args : { ...args, idempotency_key: key } } }) });
    const reply = await response.json();
    if (reply.error) return { code: reply.error.data?.code ?? reply.error.message };
    return reply.result.isError ? reply.result._meta['com.runeditrun/error'] : { result: reply.result.structuredContent };
  };
}
