import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { installation } from './harness.mjs';

test('company setup initializes the wholesale page once and preserves the owner’s changes', async t => {
  const h = await installation();
  t.after(() => h.close());
  const { outputFiles: [bundle] } = await build({
    entryPoints: ['src/pier/wholesale-profile.ts'], bundle: true, write: false, format: 'esm',
  });
  const { applyWholesaleProfile } = await import('data:text/javascript;base64,' + Buffer.from(bundle.text).toString('base64'));
  const content = {
    name: 'Parcel Supply', about: 'Shipping supplies <for retailers>', email: 'trade@example.test',
    offers: [{ name: 'Cartons', price: 42 }], people: [{ name: 'Private operator' }],
  };
  const seed = company => applyWholesaleProfile({ DB: h.db }, company, 'Pier');
  await Promise.all([seed(content), seed(content)]);

  const customer = await h.request('/', { as: '' });
  assert.equal(customer.status, 200);
  const html = await customer.text();
  assert.match(html, /Shipping supplies &lt;for retailers&gt;/);
  assert.match(html, /mailto:trade@example.test/);
  assert.match(html, /<li>Cartons<\/li>/);
  assert.doesNotMatch(html, /Private operator|owner@example\.test|>42</);
  assert.equal((await h.request('/api/pier/state', { as: '' })).status, 401);
  const initial = await h.state();
  for (const key of ['items', 'locations', 'orders', 'movements', 'reservations']) assert.deepEqual(initial[key], []);
  assert.equal(initial.wholesaleProfiles[0].version, 1);
  assert.equal(initial.auditEvents.filter(event => event.actorId === 'installer' && event.type === 'wholesaleProfile.initialize').length, 1);
  assert.equal(initial.version, 1);

  const edited = { version: 1, name: 'Owner’s updated page', published: false };
  await h.command('wholesaleProfile.save', { ...edited, website: 'javascript:alert(1)' }, { error: 'INPUT' });
  await h.command('wholesaleProfile.save', edited);
  await h.command('wholesaleProfile.save', { ...edited, published: true }, { error: 'STALE' });
  await seed({ ...content, name: 'New company answers' });
  const state = await h.state();
  assert.equal(state.wholesaleProfiles[0].name, edited.name);
  assert.equal(state.wholesaleProfiles[0].published, false);
  assert.equal(state.version, 2);
  assert.equal(state.auditEvents.filter(event => event.type.startsWith('wholesaleProfile.')).length, 2);
  assert.equal((await h.request('/', { as: '' })).status, 404);
});
