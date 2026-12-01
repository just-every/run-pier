import { expect, test, type Locator } from '@playwright/test';
import { ownerEntry } from './session';
// @ts-expect-error Shared setup through authenticated public commands.
import { basics, buy, receive } from '../api/harness.mjs';

test('SALES-006: owners enable shipment drafting, resolve a tax blocker and authorize at 1440 and 390', async ({ page, context }) => {
  const origin = await ownerEntry(page);
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(`${origin}/api/pier/commands`, {
      headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload },
    });
    const body = await response.json();
    expect(body.ok, JSON.stringify(body)).toBe(true);
    return body.result;
  };
  const h = { command }, b = await basics(h);
  await receive(h, b, await buy(h, b, '8'), '8');

  const workbench = page.getByText('Customer invoices and credits', { exact: true }).locator('..');
  const press = async (button: Locator, type: string) => {
    const saved = page.waitForResponse(response => response.url().endsWith('/api/pier/commands') && response.request().postDataJSON()?.type === type);
    await button.click();
    expect((await (await saved).json()).ok).toBe(true);
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false');
  };

  for (const [width, state] of [[1440, 'NV'], [390, 'OR']] as const) {
    const buyer = await command('party.save', { kind: 'customer', name: `Shipment buyer ${width}` });
    const order = await command('order.create', {
      customerId: buyer.id, warehouse: 'North', shipTo: { state, country: 'US' },
      lines: [{ itemId: b.item.id, quantity: '3', price: '10' }],
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`${origin}/app#sales/${order.id}`);
    await page.reload();
    await workbench.locator('summary').first().click();
    await workbench.getByLabel('Invoicing policy customer', { exact: true }).selectOption(buyer.id);
    await workbench.getByLabel('Invoicing policy reason', { exact: true }).fill('Review an invoice for each dispatch');
    await press(workbench.getByRole('button', { name: 'Save invoicing policy', exact: true }), 'invoice.policy');

    const shipment = `Partial dispatch ${width}`;
    const dispatch = page.getByRole('heading', { name: 'Pick and dispatch reserved lines', exact: true }).locator('..');
    await dispatch.getByLabel('Shipment reference', { exact: true }).fill(shipment);
    await dispatch.getByLabel(/dispatch \(each\)$/).fill('1.5');
    await press(dispatch.getByRole('button', { name: 'Confirm partial dispatch', exact: true }), 'dispatch.create');

    const review = workbench.getByRole('heading', { name: `Shipment ${shipment}`, exact: true }).locator('..');
    await expect(workbench.getByRole('heading', { name: 'Shipments awaiting invoice review' })).toBeVisible();
    await expect(review.getByText(/No owner tax table for this destination/)).toBeVisible();
    await expect(review.getByRole('link', { name: 'Open tax settings' })).toHaveAttribute('href', '#settings');
    await expect(workbench.getByRole('row').filter({ hasText: shipment })).toHaveCount(0);

    await command('sales.taxTable', { state, rate: '8', reason: 'Owner-reviewed estimate for this destination' });
    await press(review.getByRole('button', { name: 'Retry invoice draft' }), 'invoice.retryShipment');
    await expect(review).toHaveCount(0);
    const invoice = workbench.getByRole('row').filter({ hasText: shipment });
    await invoice.getByText(/Inspect lines for INV-/).click();
    await expect(invoice.getByRole('listitem')).toContainText('1.5 each');
    await press(invoice.getByRole('button', { name: 'Review exact invoice' }), 'invoice.review');
    await press(invoice.getByRole('button', { name: 'Authorize immutable invoice' }), 'invoice.authorize');
    await expect(invoice.getByText('authorized', { exact: true })).toBeVisible();
  }
});
