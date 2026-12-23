import { expect, test, type Locator } from '@playwright/test'
import { ownerEntry } from './session'

test('owners configure and override wholesale credit holds at 1440 and 390', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  const state = async () => (await context.request.get(origin + '/api/pier/state')).json()
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(origin + '/api/pier/commands', { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  }
  const form = (title: string) => page.getByRole('heading', { name: title, exact: true }).locator('..')
  const submit = async (panel: Locator, button: string, commandType: string) => {
    const pending = page.waitForResponse(response => response.url() === origin + '/api/pier/commands' && response.request().postDataJSON()?.type === commandType)
    await panel.getByRole('button', { name: button, exact: true }).click()
    const body = await (await pending).json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    return body.result
  }

  await command('sales.taxTable', { state: 'CA', rate: '0', reason: 'Synthetic no-tax sales' })
  const supplier = await command('party.save', { name: 'Wholesale supplier', kind: 'supplier' })
  const bins = []
  for (const warehouse of ['North', 'South']) {
    bins.push(await command('location.save', { name: warehouse + ' A1', warehouse, kind: 'bin' }))
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    const customer = await command('party.save', { name: 'Wholesale customer ' + width, kind: 'customer' })
    const item = await command('item.save', { sku: 'CREDIT-' + width, name: 'Wholesale case ' + width, unit: 'each', packSize: '1' })
    const prior = await command('order.create', { customerId: customer.id, warehouse: 'North', shipTo: { state: 'CA', country: 'US' }, lines: [{ itemId: item.id, quantity: '1', price: '90' }] })
    await command('invoice.policy', { orderId: prior.id, mode: 'prepay', reason: 'Reviewed terms' })
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
    let invoice = await command('invoice.draft', { orderId: prior.id, invoiceDate: yesterday })
    invoice = await command('invoice.review', { invoiceId: invoice.id, version: invoice.version })
    await command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version })

    const po = await command('po.draft', { supplierId: supplier.id, promiseDate: yesterday, reason: 'Stock for checkout', lines: [{ itemId: item.id, quantity: '10', price: '1' }] })
    await command('po.approve', { poId: po.id, version: po.version })
    await command('po.commit', { poId: po.id, version: po.version })
    await command('receipt.create', {
      poId: po.id, supplierReference: 'CREDIT-RECEIPT-' + width,
      lines: bins.map(bin => ({ poLineId: po.lines[0].id, locationId: bin.id, quantity: '5', cost: '1' })),
    })

    await page.goto(origin + '/app#sales')
    await page.reload()
    const policy = form('Customer credit policy')
    await policy.getByLabel('Credit policy customer').selectOption(customer.id)
    await policy.getByLabel('Credit limit (USD)').fill('100')
    await policy.getByLabel('Hold orders with overdue invoices').check()
    await policy.getByLabel('Credit policy reason').fill('Reviewed account terms')
    await submit(policy, 'Save credit policy', 'customer.creditPolicy')
    await expect(policy.getByLabel('Credit limit (USD)')).toHaveValue('100')
    await expect(policy.getByLabel('Hold orders with overdue invoices')).toBeChecked()
    // Starting Pier waits while the owner's first page shows a progress bar, so an open order must not carry one.
    await expect(page.getByRole('meter', { name: 'Lines shipped' })).toBeVisible()
    await expect(page.getByRole('progressbar')).toHaveCount(0)

    const orderForm = form('New sales order')
    await orderForm.getByLabel('Customer', { exact: true }).selectOption(customer.id)
    await orderForm.getByLabel('Order warehouse').selectOption('North')
    await orderForm.getByLabel('Item 1').selectOption(item.id)
    await orderForm.getByLabel('Quantity (base units)').fill('2')
    await orderForm.getByLabel('Unit price (USD)').fill('10')
    const order = await submit(orderForm, 'Create and reserve available stock', 'order.create')

    await page.getByRole('button', { name: 'Open order ' + order.reference, exact: true }).click()
    const card = page.getByRole('region', { name: 'Order ' + order.reference, exact: true })
    await expect(card.getByText('Credit hold', { exact: true })).toBeVisible()
    const review = card.getByRole('region', { name: 'Order credit review' })
    await expect(review).toContainText('Open invoice balance at hold $90.00 USD')
    await expect(review).toContainText('Credit limit exceeded. Customer has overdue invoices.')
    await expect(card.locator('.line-reserved')).toHaveText('0')
    const before = await state()
    expect(before.positions.find((p: any) => p.itemId === item.id && p.locationId === bins[0].id).available).toBe('5')
    expect(before.reservations.filter((r: any) => r.orderId === order.id)).toHaveLength(0)

    const reason = 'Approved one wholesale shipment at ' + width
    const override = form('Override this credit hold')
    await override.getByLabel('Credit override reason').fill(reason)
    await submit(override, 'Override and reserve stock', 'order.overrideCreditHold')
    await expect(card.getByText('Reserved', { exact: true }).first()).toBeVisible()
    await expect(card.locator('.line-reserved')).toHaveText('2')
    await expect(review).toContainText(reason)
    await expect(override).toHaveCount(0)
    await page.reload()
    await expect(review).toContainText(reason)
    const after = await state()
    expect(after.reservations.filter((r: any) => r.orderId === order.id).map((r: any) => r.quantity)).toEqual(['2000000'])
    expect(after.positions.find((p: any) => p.itemId === item.id && p.locationId === bins[0].id).available).toBe('3')
    expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(width)
  }
})
