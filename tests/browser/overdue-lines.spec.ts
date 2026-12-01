import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { ownerEntry } from './session'

test('REPORT-001: Reports shows, downloads and opens overdue sales and purchase lines on desktop and mobile', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  await expect(page.getByRole('heading', { name: 'Sales orders', exact: true })).toBeVisible({ timeout: 30_000 })
  const command = async (type: string, payload: object) => {
    const result = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await result.json(); expect(body.ok, JSON.stringify(body)).toBe(true); return body.result
  }
  const item = await command('item.save', { sku: 'LATE-1', name: 'Late bolt', unit: 'each', packSize: '1' })
  const customer = await command('party.save', { name: 'Workshop', kind: 'customer' })
  const supplier = await command('party.save', { name: 'Foundry', kind: 'supplier' })
  const bin = await command('location.save', { name: 'A1', warehouse: 'East', kind: 'bin' })
  await command('carrier.save', { name: 'East pickup', warehouse: 'East', timeZone: 'Asia/Tokyo', cutoff: '16:00', dock: 'Dock A' })
  let routing = await command('routing.save', { source: 'manual', mode: 'fixed', shortage: 'hold', eligible: ['East'] })
  routing = await command('routing.preview', { ruleId: routing.id, version: routing.version })
  await command('routing.activate', { ruleId: routing.id, version: routing.version })
  const dueDate = '2020-01-02'
  const order = await command('order.create', { customerId: customer.id, warehouse: 'East', requestedDate: dueDate, channel: 'wholesale', lines: [{ itemId: item.id, quantity: '2.25', price: '4' }] })
  let po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: 'East', promiseDate: '2020-01-01', reason: 'Restock', lines: [{ itemId: item.id, quantity: '3.5', price: '2' }] })
  await command('po.approve', { poId: po.id, version: po.version })
  po = await command('po.commit', { poId: po.id, version: po.version })
  await command('receipt.create', { poId: po.id, supplierReference: 'Partial delivery', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity: '1.125', cost: '2' }] })
  await command('order.reserve', { orderId: order.id })
  await command('dispatch.create', { orderId: order.id, shipmentReference: 'Partial shipment', lines: [{ orderLineId: order.lines[0].id, quantity: '0.5' }] })

  const report = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Overdue sales and purchase lines', exact: true }) })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`${origin}/app#reports`)
    const sales = report.getByRole('row').filter({ hasText: order.reference })
    const purchases = report.getByRole('row').filter({ hasText: po.reference })
    await expect(sales).toContainText('1.75 each')
    await expect(sales).toContainText('Customer request')
    await expect(purchases).toContainText('2.375 each')
    await expect(purchases).toContainText('Expected delivery')
    await expect(purchases).toContainText('Asia/Tokyo')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)

    const pending = page.waitForEvent('download')
    await report.getByRole('button', { name: 'Download overdue lines CSV', exact: true }).click()
    const csv = await readFile((await (await pending).path())!, 'utf8')
    const [header, firstRow, salesRow] = csv.split('\r\n')
    expect(header).toContain('"outstandingQuantity"')
    expect(header).toContain('"customerId","channel"')
    expect(firstRow).toContain(`"${origin}/app#purchasing/${po.id}"`)
    expect(salesRow).toContain(`"${customer.id}","wholesale"`)
    for (const [source, quantity] of [[`/app#sales/${order.id}`, '1.75'], [`/app#purchasing/${po.id}`, '2.375']]) {
      expect(csv.split('\r\n').find(line => line.includes(`"${origin}${source}"`))).toContain(`"${quantity}"`)
    }

    await sales.getByRole('link', { name: order.reference }).click()
    await expect(page).toHaveURL(`${origin}/app#sales/${order.id}`)
    await expect(page.getByRole('heading', { name: order.reference, exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: `Order ${order.reference}`, exact: true })).toContainText('Customer requested')
    await page.goto(`${origin}/app#reports`)
    await purchases.getByRole('link', { name: po.reference }).click()
    await expect(page).toHaveURL(`${origin}/app#purchasing/${po.id}`)
    await expect(page.getByRole('heading', { name: `Purchase order ${po.reference}`, exact: true })).toBeVisible()
  }
})
