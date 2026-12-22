import assert from 'node:assert/strict';
import { authenticatorCode } from './strong-auth-fixture.mjs';
import { installation } from './harness.mjs';

/** ADMIN-002: an authenticator proof lasts seven days, however long the session lives. */
export async function proofAge(t) {
  const h = await installation(); t.after(() => h.close());
  const security = (action, body = {}) => h.request(`/auth/strong-auth/${action}`, { method: 'POST', body });
  const { secret } = await (await security('enroll')).json();
  assert.equal((await security('verify', { code: authenticatorCode(secret) })).status, 200);
  assert.equal((await security('require')).status, 200);
  const verifiedDaysAgo = days => h.db.prepare('UPDATE pier_strong_proofs SET verified_at=?').bind(Math.round(Date.now() - days * 86400000)).run();
  const party = { kind: 'customer', name: 'Workshop' };

  await verifiedDaysAgo(6.9);
  await h.command('party.save', party);
  const { version } = await h.state();

  await verifiedDaysAgo(7.1);
  const read = await h.request('/api/pier/state');
  assert.deepEqual([read.status, (await read.json()).error.code], [403, 'FACTOR_REQUIRED']);
  await h.command('party.save', party, { error: 'FACTOR_REQUIRED' });
  // An approval link sends the owner to renew it, not to sign in again.
  assert.equal((await h.request('/agents/approvals/any')).headers.get('location'), '/security');
  // Neither may it authorize a change on the Security page.
  assert.equal((await security('require')).status, 409);

  // A fresh code in the same session is enough; nobody signs in again.
  assert.equal((await security('verify', { code: authenticatorCode(secret, Date.now() + 30000) })).status, 200);
  assert.equal((await h.state()).version, version);
}
