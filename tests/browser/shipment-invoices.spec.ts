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
    await command('customer.profile', { customerId: buyer.id, version: buyer.version, contacts: [], addresses: [], paymentTerms: 'net60', reason: 'Reviewed customer payment terms' });
    const order = await command('order.create', {
      customerId: buyer.id, warehouse: 'North', shipTo: { state, country: 'US' },
      lines: [{ itemId: b.item.id, quantity: '3' }],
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

    // A part-shipped order is a measure, not a page still loading: the local start waits while any progress bar shows.
    await expect(page.getByRole('meter', { name: 'Lines shipped', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('progressbar')).toHaveCount(0);

    const review = workbench.getByRole('heading', { name: `Shipment ${shipment}`, exact: true }).locator('..');
    await expect(workbench.getByRole('heading', { name: 'Shipments awaiting invoice review' })).toBeVisible();
    await expect(review.getByText(/Price every source line/)).toBeVisible();
    const pricing = page.getByRole('heading', { name: 'Price this order', exact: true }).locator('..');
    await pricing.getByLabel(/unit price/).fill('10');
    await press(pricing.getByRole('button', { name: 'Save prices', exact: true }), 'order.price');
    await press(review.getByRole('button', { name: 'Retry invoice draft' }), 'invoice.retryShipment');
    await expect(review.getByText(/No owner tax table for this destination/)).toBeVisible();
    await expect(workbench.getByRole('row').filter({ hasText: shipment })).toHaveCount(0);

    await review.getByRole('link', { name: 'Open tax settings' }).click();
    const taxForm = page.getByRole('heading', { name: 'Owner tax estimate table', exact: true }).locator('..');
    await taxForm.getByLabel('Tax state (two letters)', { exact: true }).fill(state);
    await taxForm.getByLabel('Estimated tax percent', { exact: true }).fill('8');
    await taxForm.getByLabel('Tax table review reason', { exact: true }).fill('Owner-reviewed estimate for this destination');
    await press(taxForm.getByRole('button', { name: 'Save jurisdiction estimate', exact: true }), 'sales.taxTable');
    await page.goBack();
    await workbench.locator('summary').first().click();
    await press(review.getByRole('button', { name: 'Retry invoice draft' }), 'invoice.retryShipment');
    await expect(review).toHaveCount(0);
    const invoice = workbench.getByRole('row').filter({ hasText: shipment });
    const due = new Date();
    due.setUTCDate(due.getUTCDate() + 60);
    await expect(invoice).toContainText(`Due ${due.toISOString().slice(0, 10)}`);
    await invoice.getByText(/Inspect lines for INV-/).click();
    await expect(invoice.getByRole('listitem')).toContainText('1.5 each');
    await press(invoice.getByRole('button', { name: 'Review exact invoice' }), 'invoice.review');
    await press(invoice.getByRole('button', { name: 'Authorize immutable invoice' }), 'invoice.authorize');
    await expect(invoice).toContainText('authorized');
    await invoice.getByText('Record a payment received', { exact: true }).click();
    await expect(invoice.getByLabel(/^Amount received for/)).toHaveValue('16.20');
    await invoice.getByLabel(/^Date received for/).fill(new Date().toISOString().slice(0, 10));
    await invoice.getByLabel(/^Payment reference for/).fill(`Transfer ${width}`);
    await press(invoice.getByRole('button', { name: 'Record payment received' }), 'payment.received');
    await expect(invoice).toContainText(`Bank transfer Transfer ${width}`);
    await expect(invoice.getByText('Record a payment received', { exact: true })).toHaveCount(0);
  }
});
