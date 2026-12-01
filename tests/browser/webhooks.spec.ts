import { test, expect, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ownerEntry } from './session'
// @ts-expect-error Real Worker and D1 public doors; only the outgoing receiver is a fixture.
import { installation, basics, buy, receive } from '../api/harness.mjs'
// @ts-expect-error Shared receiver fixture at the outbound network edge.
import { receiver, signingSecret, rotatedSecret, orderPayload } from '../api/webhook-fixture.mjs'

async function connectWorker(page: Page, h: Awaited<ReturnType<typeof installation>>) {
  // Only the origin changes. All commands and reads use the real Worker and D1.
  await page.route('**/api/pier/**', async route => {
    const request = route.request(), url = new URL(request.url())
    const response = await h.request(url.pathname + url.search, { method: request.method(), ...(request.postData() ? { body: JSON.parse(request.postData()!) } : {}) })
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() })
  })
}

async function save(page: Page, type: string, action: () => Promise<unknown>) {
  const pending = page.waitForResponse(response => response.url().endsWith('/api/pier/commands') && response.request().postDataJSON()?.type === type)
  await action(); const response = await pending; expect((await response.json()).ok).toBe(true)
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
}

test('owners preview, rotate, reconcile and revoke signed order webhooks', async ({ page }) => {
  const origin = await ownerEntry(page), edge = receiver(), h = await installation(edge)
  try {
    await connectWorker(page, h)
    const b = await basics(h); await receive(h, b, await buy(h, b, '10'), '10')
    await h.command('order.create', orderPayload(b))
    await h.command('sales.taxTable', { state: 'CA', rate: '8', reason: 'Owner reviewed the native quote jurisdiction estimate' })
    let first = await h.command('quote.create', { ...orderPayload(b), shipTo: { state: 'CA', country: 'US' } })
    first = await h.command('quote.approve', { orderId: first.id, version: first.version, reason: 'Owner reviewed the quote before accepting its demand' })
    first = await h.command('quote.accept', { orderId: first.id, version: first.version })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(`${origin}/app#activity/webhooks`)
    await expect(page.getByRole('heading', { name: 'Outbound webhooks', exact: true })).toBeVisible()
    const shots = process.env.PIER_SCREENSHOTS
    async function proof(name: string) {
      if (!shots) return
      await mkdir(shots, { recursive: true })
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 })
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.screenshot({ path: join(shots, `${width}-webhooks-${name}.png`), fullPage: true })
      }
      await page.setViewportSize({ width: 1440, height: 1000 })
    }
    await page.getByLabel('Subscription name', { exact: true }).fill('Warehouse order receiver')
    await page.getByLabel('HTTPS destination', { exact: true }).fill('https://receiver.example.com/orders')
    await page.getByLabel('Signing secret', { exact: true }).fill(signingSecret)
    await save(page, 'webhook.save', () => page.getByRole('button', { name: 'Save draft subscription', exact: true }).click())
    await page.getByLabel('Preview order', { exact: true }).selectOption(first.id)
    await save(page, 'webhook.preview', () => page.getByRole('button', { name: 'Preview order payload', exact: true }).click())
    const preview = page.getByRole('region', { name: 'Payload preview', exact: true })
    await expect(preview).toContainText(first.id); await expect(preview).toContainText('orderVersion'); await expect(preview).toContainText(b.item.id)
    await expect(preview).not.toContainText(b.customer.id)
    await proof('preview')
    await preview.getByRole('checkbox').check()
    await save(page, 'webhook.approve', () => page.getByRole('button', { name: 'Approve exact destination', exact: true }).click())
    const second = await h.command('order.create', orderPayload(b)); edge.outcome = 'failed'
    await save(page, 'webhook.process', () => page.getByRole('button', { name: 'Process approved deliveries', exact: true }).click())
    const delivery = page.locator('.webhook-delivery').first()
    await expect(delivery.getByRole('heading', { name: 'failed', exact: true })).toBeVisible()
    await expect(delivery).toContainText('HTTP 422')
    await expect(delivery.getByRole('link', { name: 'Source order' })).toHaveAttribute('href', `#sales/${second.id}`)
    await proof('failure')
    await page.getByLabel('New signing secret', { exact: true }).fill(rotatedSecret)
    await page.getByLabel('My receiver is ready for the new secret immediately.', { exact: true }).check()
    await save(page, 'webhook.rotate', () => page.getByRole('button', { name: 'Rotate signing secret', exact: true }).click())
    await expect(page.getByRole('region', { name: 'Current subscription' })).toContainText('2')
    await proof('rotation')
    await delivery.getByLabel('Receiver outcome', { exact: true }).selectOption('receiver-confirmed-not-accepted')
    await delivery.getByLabel('Receiver reconciliation evidence', { exact: true }).fill('Receiver event search confirms rejection without acceptance')
    await delivery.getByRole('checkbox').check()
    await save(page, 'webhook.recover', () => delivery.getByRole('button', { name: 'Record receiver review', exact: true }).click())
    edge.outcome = 'lost'
    await save(page, 'webhook.process', () => page.getByRole('button', { name: 'Process approved deliveries', exact: true }).click())
    await expect(delivery.getByRole('heading', { name: 'uncertain', exact: true })).toBeVisible()
    await expect(delivery).toContainText('Response lost')
    await proof('uncertain-recovery')
    await delivery.getByLabel('Receiver outcome', { exact: true }).selectOption('receiver-confirmed-accepted')
    await delivery.getByLabel('Receiver reconciliation evidence', { exact: true }).fill('Receiver confirms event was accepted before response loss')
    await delivery.getByRole('checkbox').check()
    await save(page, 'webhook.recover', () => delivery.getByRole('button', { name: 'Record receiver review', exact: true }).click())
    await expect(delivery.getByRole('heading', { name: 'reviewed-accepted', exact: true })).toBeVisible()
    await proof('reviewed')
    await save(page, 'webhook.revoke', () => page.getByRole('button', { name: 'Revoke subscription', exact: true }).click())
    await expect(page.getByRole('region', { name: 'Current subscription' })).toContainText('Revoked')
    await expect(page.getByRole('button', { name: 'Process approved deliveries', exact: true })).toBeDisabled()
    await proof('revoked')
    expect(edge.requests).toHaveLength(2)
  } finally { await page.unroute('**/api/pier/**'); await h.close() }
})

test('owners approve selected stock quantities and inspect delivery outcomes in Settings at 1440 and 390', async ({ browser }) => {
  for (const width of [1440, 390]) {
    await test.step(`${width}px`, async () => {
      const context = await browser.newContext({})
      try {
        const page = await context.newPage()
        const origin = await ownerEntry(page), edge = receiver('/stock'), h = await installation(edge)
        try {
          await connectWorker(page, h)
          const b = await basics(h)
          const po = await buy(h, b, '15')
          await receive(h, b, po, '10.5')
          await receive(h, { ...b, source: b.destination }, po, '1')
          await page.setViewportSize({ width, height: 850 })
          await page.goto(`${origin}/app#activity`)
          await page.getByRole('region', { name: 'Settings', exact: true }).getByRole('link', { name: 'Outbound webhooks' }).click()
          await page.getByLabel('Event type', { exact: true }).selectOption('stock.changed')
          await page.getByLabel('Subscription name', { exact: true }).fill('Stock receiver')
          await page.getByLabel('HTTPS destination', { exact: true }).fill('https://receiver.example.com/stock')
          await page.getByLabel('Signing secret', { exact: true }).fill(signingSecret)
          for (const label of ['On-hand quantity', 'Reserved quantity', 'Held quantity']) await page.getByLabel(label, { exact: true }).uncheck()
          await save(page, 'webhook.save', () => page.getByRole('button', { name: 'Save draft subscription', exact: true }).click())
          await page.getByLabel('Preview SKU', { exact: true }).selectOption(b.item.id)
          await page.getByLabel('Preview bin', { exact: true }).selectOption(b.source.id)
          await save(page, 'webhook.preview', () => page.getByRole('button', { name: 'Preview stock payload', exact: true }).click())
          const preview = page.getByRole('region', { name: 'Payload preview', exact: true })
          await expect(preview).toContainText('https://receiver.example.com/stock')
          await expect(preview).toContainText('BOLT')
          await expect(preview).toContainText('"available": "10.5"')
          await expect(preview).not.toContainText('"quantity"')
          await preview.getByRole('checkbox').check()
          await save(page, 'webhook.approve', () => page.getByRole('button', { name: 'Approve exact destination', exact: true }).click())
          await receive(h, { ...b, source: b.destination }, po, '2')
          await save(page, 'webhook.process', () => page.getByRole('button', { name: 'Process approved deliveries', exact: true }).click())
          const delivered = page.locator('.webhook-delivery').first()
          await expect(delivered.getByRole('heading', { name: 'delivered', exact: true })).toBeVisible()
          await expect(delivered.getByRole('link', { name: 'BOLT' })).toHaveAttribute('href', `#stock/${b.item.id}`)
          await delivered.getByText('Retained payload and attempts').click()
          await expect(delivered.getByText(/HTTP 204/)).toBeVisible()
          expect(JSON.parse(edge.requests[0].body).data).toEqual({ sku: 'BOLT', bin: 'B1', warehouse: 'South', unit: 'each', available: '3' })
          await h.command('order.create', orderPayload(b))
          await save(page, 'webhook.revoke', () => page.getByRole('button', { name: 'Revoke subscription', exact: true }).click())
          await expect(page.locator('.webhook-delivery').getByRole('heading', { name: 'revoked', exact: true })).toBeVisible()
          expect(edge.requests).toHaveLength(1)
        } finally { await page.unroute('**/api/pier/**'); await h.close() }
      } finally {
        await context.close()
      }
    })
  }
})
