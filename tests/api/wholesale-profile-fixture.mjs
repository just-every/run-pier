import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { installation } from './harness.mjs';

async function setupAndOwnerEdits(onClose) {
  const h = await installation();
  onClose(() => h.close());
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

  const entered = await h.request('/auth/dev/enter?as=member', { as: '', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const member = entered.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
  const memberState = async () => (await h.request('/api/pier/state', { as: member })).json();
  assert.equal((await memberState()).wholesaleProfiles[0].id, initial.wholesaleProfiles[0].id);
  const edited = { version: 1, name: 'Owner’s updated page', published: false };
  await h.command('wholesaleProfile.save', edited, { as: member, error: 'FORBIDDEN' });
  await h.command('wholesaleProfile.save', { ...edited, website: 'javascript:alert(1)' }, { error: 'INPUT' });
  await h.command('wholesaleProfile.save', edited);
  await h.command('wholesaleProfile.save', { ...edited, published: true }, { error: 'STALE' });
  await seed({ ...content, name: 'New company answers' });
  const state = await h.state();
  assert.equal(state.wholesaleProfiles[0].name, edited.name);
  assert.equal(state.wholesaleProfiles[0].published, false);
  assert.equal(state.version, 2);
  assert.equal(state.auditEvents.filter(event => event.type.startsWith('wholesaleProfile.')).length, 2);
  assert.deepEqual((await memberState()).wholesaleProfiles, []);
  assert.equal((await h.request('/', { as: '' })).status, 404);
}

async function concurrentFirstRequests(onClose) {
  const h = await installation({
    firstRun: { name: 'Parcel Supply', offers: [{ name: 'Cartons' }] },
    async beforeBootstrap(request) {
      const pages = await Promise.all(Array.from({ length: 16 }, () => request('/', { as: '' })));
      assert.deepEqual(pages.map(page => page.status), Array(16).fill(200));
      await Promise.all(pages.map(page => page.arrayBuffer()));
    },
  });
  onClose(() => h.close());
  const state = await h.state();
  assert.deepEqual(state.wholesaleProfiles[0]?.offers, ['Cartons']);
  assert.equal(state.auditEvents.filter(event => event.type === 'wholesaleProfile.initialize').length, 1);
}

async function internationalWebsite(onClose) {
  const website = new URL('https://example.test/' + 'é'.repeat(60)).href;
  const h = await installation({ firstRun: { name: 'Parcel Supply', website } });
  onClose(() => h.close());
  const [saved] = (await h.state()).wholesaleProfiles;
  assert.equal(saved.website, website);
  await h.command('wholesaleProfile.save', { version: saved.version, name: saved.name, website, published: true });
  const page = await h.request('/', { as: '' });
  assert.ok((await page.text()).includes(`href="${website}"`));
}

async function repeatedOfferingNames(onClose) {
  const h = await installation({
    firstRun: { name: 'Parcel Supply', offers: [{ name: 'Cartons', price: 42 }, { name: 'Cartons', price: 80 }] },
  });
  onClose(() => h.close());
  const [saved] = (await h.state()).wholesaleProfiles;
  assert.deepEqual(saved.offers, ['Cartons', 'Cartons']);
  const page = await h.request('/', { as: '' });
  assert.equal((await page.text()).match(/<li>Cartons<\/li>/g)?.length, 2);
}

export async function checkWholesaleSetup() {
  for (const check of [setupAndOwnerEdits, concurrentFirstRequests, internationalWebsite, repeatedOfferingNames]) {
    let close = async () => {};
    try {
      await check(callback => { close = callback; });
    } finally {
      await close();
    }
  }
}
