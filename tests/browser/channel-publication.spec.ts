import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ownerEntry } from './session'
// @ts-expect-error Shopify protocol fixture runs only at the external network edge.
import { locationEdge } from '../api/channel-edge.mjs'

test('owners set Stall shipment fulfillment and confirm reported dispatches on desktop and phone', async ({ page, context }) => {
  const origin = await ownerEntry(page);
  const edge = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ products: [], orders: [] }));
  });
  await new Promise<void>(resolve => edge.listen(0, '127.0.0.1', resolve));
  const command = async (type: string, payload: object, as?: string) => {
    const response = await context.request.post(origin + '/api/pier/commands', {
      headers: { origin, ...(as ? { cookie: as } : {}) },
      data: { commandId: crypto.randomUUID(), type, payload },
    });
    const body = await response.json();
    expect(body.ok, body.error?.message).toBe(true);
    return body.result;
  };
  const state = async () => (await context.request.get(origin + '/api/pier/state')).json();
  async function submit(name: string) {
    const reply = page.waitForResponse(response => response.url() === origin + '/api/pier/commands' && response.request().method() === 'POST');
    await page.getByRole('button', { name, exact: true }).click();
    expect((await (await reply).json()).ok).toBe(true);
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
  }
  try {
    const item = await command('item.save', { sku: 'STALL-SHIP', name: 'Brass washer', unit: 'each', packSize: '1' });
    const bin = await command('location.save', { name: 'Pick bin', warehouse: 'North', kind: 'bin' });
    const customer = await command('party.save', { name: 'Shop customer', kind: 'customer' });
    const supplier = await command('party.save', { name: 'Parts supplier', kind: 'supplier' });
    const po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: 'North', promiseDate: '2099-01-01', reason: 'Stock shipment fixture', lines: [{ itemId: item.id, quantity: '4', price: '1' }] });
    await command('po.approve', { poId: po.id, version: po.version });
    await command('po.commit', { poId: po.id, version: po.version });
    await command('receipt.create', { poId: po.id, supplierReference: 'SHOP-DELIVERY', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity: '4', cost: '1' }] });

    const port = (edge.address() as { port: number }).port;
    const connection = await command('channel.save', { name: 'Parts shop', provider: 'stall', baseUrl: `http://127.0.0.1:${port}`, warehouse: 'North', credentials: { accessToken: 'synthetic-channel-fixture' } });
    const issued = await command('channel.stallKey', { channelId: connection.id, version: connection.version, customerId: customer.id });
    const shop = `pier_channel=${issued.key}`;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(origin + '/app#channels');
      const manage = page.getByRole('button', { name: 'Manage Parts shop' });
      const mode = page.getByLabel('Shipment fulfillment');
      await manage.click();
      await expect(mode).toHaveValue('manual');
      await mode.selectOption('automatic');
      await submit('Save connection');
      await manage.click();
      await expect(mode).toHaveValue('automatic');
      await mode.selectOption('manual');
      await submit('Save connection');

      const order = await command('order.create', { customerId: customer.id, lines: [{ itemId: item.id, quantity: '2', price: '3' }] }, shop);
      const report = await command('dispatch.create', { orderId: order.id, shipmentReference: `STALL-REPORT-${width}`, lines: [{ orderLineId: order.lines[0].id, quantity: '1.25' }] }, shop);
      expect(report.status).toBe('awaiting-review');
      await page.goto(origin + '/app#sales/' + order.id);
      await page.reload();
      const review = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Stall shipments awaiting warehouse review' }) });
      await expect(review.getByRole('heading', { name: report.shipmentReference })).toBeVisible();
      await expect(review.getByText(/Brass washer.*1.25 each/)).toBeVisible();
      expect((await state()).shipments.some((row: { orderId: string }) => row.orderId === order.id)).toBe(false);
      await submit('Confirm reported dispatch');
      await expect(review).toHaveCount(0);
      expect((await state()).shipments.find((row: { orderId: string }) => row.orderId === order.id).lines[0].quantity).toBe('1.25');
    }
  } finally {
    edge.closeAllConnections();
    await new Promise<void>(resolve => edge.close(() => resolve()));
  }
});

test('owners map Shopify locations, preview affected orders and recover distinct publication outcomes', async ({ page, context }) => {
  const origin = await ownerEntry(page), edge = locationEdge('synthetic-pier-location');
  const server = createServer(async (request, response) => {
    try {
      let body = ''; for await (const chunk of request) body += chunk;
      const result = await edge.outbound(new Request('http://localhost' + request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(await result.text());
    } catch { response.destroy(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const command = async (type: string, payload: object) => {
    const result = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } });
    const body = await result.json(); expect(body.ok, JSON.stringify(body)).toBe(true); return body.result;
  };
  const state = async () => (await context.request.get(`${origin}/api/pier/state`)).json();
  const submit = async (scope: ReturnType<typeof page.locator>, name: string, ok = true) => {
    const response = page.waitForResponse(r => r.url() === `${origin}/api/pier/commands` && r.request().method() === 'POST');
    await scope.getByRole('button', { name, exact: true }).click();
    expect((await (await response).json()).ok).toBe(ok);
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
  };
  const shots = process.env.PIER_SCREENSHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const capture = async (name: string) => {
    if (!shots) return;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.screenshot({ path: join(shots, `${width}-${name}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  };
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const item = await command('item.save', { sku: 'synthetic-pier-location', name: 'Mapped brass bolts', unit: 'each', packSize: '1' });
    const supplier = await command('party.save', { name: 'Synthetic Pier supplier', kind: 'supplier' });
    const bins = [];
    for (const [warehouse, quantity] of [['East', '20'], ['West', '12'], ['FBA', '50']]) {
      const bin = await command('location.save', { name: `synthetic-pier-${warehouse}`, warehouse, kind: 'bin' }); bins.push(bin);
      let po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: warehouse, promiseDate: '2026-11-01', reason: 'Synthetic publication fixture', lines: [{ itemId: item.id, quantity, price: '1' }] });
      await command('po.approve', { poId: po.id, version: po.version }); po = await command('po.commit', { poId: po.id, version: po.version });
      await command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-1', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity, cost: '1' }] });
    }
    await command('channel.hold', { itemId: item.id, warehouse: 'West', quantity: '2', reason: 'Protected channel allocation' });
    const loc1 = 'gid://shopify/Location/1', loc2 = 'gid://shopify/Location/2';
    const pageOf = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
    edge.orders.push({ id: 'gid://shopify/Order/101', name: 'synthetic-pier-101', closed: false, cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', currencyCode: 'USD', customer: { displayName: 'Synthetic Pier buyer' }, shippingAddress: null, fulfillmentOrders: pageOf([{ assignedLocation: { location: { id: loc2 } } }]), lineItems: pageOf([{ id: 'gid://shopify/LineItem/101', sku: item.sku, requiresShipping: true, unfulfilledQuantity: 2, originalUnitPriceSet: { shopMoney: { amount: '2', currencyCode: 'USD' } } }]) });
    const port = (server.address() as { port: number }).port;
    const channel = await command('channel.save', { name: 'Mapped Shopify', provider: 'shopify', baseUrl: `http://127.0.0.1:${port}`, warehouse: 'East', buffer: '1', credentials: { accessToken: 'synthetic-pier-1', locationId: loc1 } });
    await expect.poll(async () => (await state()).orders.find((o: any) => o.channelId === channel.id)?.warehouse, { timeout: 15000 }).toBe('East');
    const before = await state(), order = before.orders.find((o: any) => o.channelId === channel.id);
    expect(order.warehouse).toBe('East'); expect(order.lines[0].reserved).toBe('2');
    await page.goto(`${origin}/app#sales`); await page.reload();
    const settings = page.getByRole('region', { name: 'Routing settings', exact: true });
    await settings.getByText('Warehouse routing rules', { exact: true }).click();
    const form = settings.locator('section').filter({ has: page.getByRole('heading', { name: 'Prepare a warehouse routing rule', exact: true }) }).last();
    await form.getByLabel('Routing order source', { exact: true }).selectOption(`channel:${channel.id}`);
    await form.getByLabel('Routing mode', { exact: true }).selectOption('channel-location');
    await form.getByLabel('Channel location identifier 1', { exact: true }).fill(loc1);
    await form.getByLabel('Mapped warehouse 1', { exact: true }).selectOption('East');
    await form.getByRole('button', { name: 'Add channel location mapping', exact: true }).click();
    await form.getByLabel('Channel location identifier 2', { exact: true }).fill('ambiguous');
    await form.getByLabel('Mapped warehouse 2', { exact: true }).selectOption('West');
    await submit(form, 'Save routing draft', false);
    await expect(page.getByRole('alert')).toContainText('exact Shopify location identity');
    expect((await state()).routingRules.filter((r: any) => r.source === `channel:${channel.id}`)).toHaveLength(0);
    await form.getByLabel('Channel location identifier 2', { exact: true }).fill(loc2);
    await capture('shopify-location-mapping');
    await submit(form, 'Save routing draft');
    const review = settings.locator('section').filter({ has: page.getByRole('heading', { name: 'Channel · Mapped Shopify · routing revision 1', exact: true }) }).last();
    await submit(review, 'Dry-run last 30 days');
    const affected = review.getByRole('row').filter({ hasText: order.reference });
    await expect(affected).toContainText('East'); await expect(affected).toContainText('West'); await expect(affected).toContainText('Warehouse changes');
    await capture('shopify-location-preview');
    edge.reject.add(loc2);
    await submit(review, 'Activate reviewed rule');
    await expect.poll(async () => (await state()).channelListings.find((l: any) => l.channelId === channel.id)?.publicationLocations?.find((p: any) => p.locationId === loc2)?.publication?.status, { timeout: 15000 }).toBe('uncertain');
    const afterActivation = await state();
    for (const kind of ['orders', 'movements', 'reservations', 'receipts', 'purchaseOrders', 'shipments']) expect(afterActivation[kind]).toEqual(before[kind]);
    await page.goto(`${origin}/app#channels`); await page.reload();
    const rows = page.locator('.channel-inventory').getByRole('row');
    const east = rows.filter({ hasText: loc1 }), west = rows.filter({ hasText: loc2 });
    await expect(east.getByRole('cell').nth(2)).toHaveText('17');
    await expect(east.getByRole('cell').nth(5)).toContainText('17');
    await expect(west.getByRole('cell').nth(2)).toHaveText('9');
    await expect(west).toContainText('not confirmed');
    const card = page.locator('article.channel-card').filter({ has: page.getByRole('heading', { name: 'Mapped Shopify', exact: true }) });
    await expect(card).toContainText('East · 17 base units accepted');
    await expect(card).toContainText('West · not confirmed');
    await west.getByText('Location outcomes', { exact: true }).click();
    await expect(west).toContainText('uncertain');
    await capture('shopify-location-failure');
    edge.reject.delete(loc2);
    await submit(page.locator('main'), 'Sync now');
    await expect(west.getByRole('cell').nth(5)).toContainText('9'); await expect(west).toContainText('In step');
    await expect(west).toContainText('accepted');
    await expect(card).toContainText('West · 9 base units accepted');
    const current = await state();
    expect(current.channelListings.filter((l: any) => l.channelId === channel.id && !l.orderOnly)).toHaveLength(1);
    expect(current.positions.find((p: any) => p.locationId === bins[2].id).quantity).toBe('50');
    expect(edge.writes.map((w: any) => [w.locationId, w.quantity])).toEqual([[loc1, 17], [loc2, 9]]);
    await capture('shopify-location-reconciled');
    // Removing a destination must not hide a write whose provider outcome is unknown.
    edge.reject.add(loc2);
    await command('channel.hold', { itemId: item.id, warehouse: 'West', quantity: '1', reason: 'Retained publication review' });
    await submit(page.locator('main'), 'Sync now');
    const pending = (await state()).channelListings.find((l: any) => l.channelId === channel.id).publications.findLast((p: any) => p.locationId === loc2);
    expect(pending.status).toBe('uncertain');
    let removed = await command('routing.save', { source: `channel:${channel.id}`, mode: 'channel-location', shortage: 'hold', locations: { [loc1]: ['East'] } });
    removed = await command('routing.preview', { ruleId: removed.id, version: removed.version });
    await command('routing.activate', { ruleId: removed.id, version: removed.version });
    await page.reload();
    const retained = rows.filter({ hasText: loc2 });
    await expect(retained).toBeVisible();
    await retained.getByText('Location outcomes', { exact: true }).click();
    await expect(retained).toContainText('uncertain');
    await expect(retained).toContainText('Earlier mapping');
    await expect(retained.getByRole('cell').nth(2)).toHaveText('Not targeted');
    const healthResponse = await context.request.get(`${origin}/api/pier/integrations`);
    const health = await healthResponse.json();
    const connector = health.connectors.find((c: any) => c.id === channel.id);
    expect(connector.effects).toContainEqual(expect.objectContaining({ id: pending.id, state: 'uncertain', mapping: expect.arrayContaining([loc2, 'West']) }));
    expect(connector.uncertain).toBeGreaterThan(0);
    const healthCard = page.getByRole('region', { name: 'Integration health' }).locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Mapped Shopify ·' }) });
    await healthCard.locator('summary').first().click();
    const healthRow = healthCard.getByRole('row').filter({ hasText: pending.id });
    await expect(healthRow).toContainText(loc2);
    await expect(healthRow).toContainText('uncertain');

    await capture('shopify-removed-location-uncertain');

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
