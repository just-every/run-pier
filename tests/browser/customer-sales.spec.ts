import { expect, test } from '@playwright/test'
import { ownerEntry } from './session'

test('owners grant and revoke customer sales history in an active session at 1440 and 390', async ({ page, context, browser }) => {
  const origin = await ownerEntry(page)
  async function command(type: string, payload: object) {
    const response = await context.request.post(origin + '/api/pier/commands', {
      headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload },
    })
    const body = await response.json()
    expect(response.status(), JSON.stringify(body)).toBe(200)
    return body.result
  }
  const item = await command('item.save', { sku: 'DEMO-CUP', name: 'Porcelain cup', unit: 'each', packSize: '1' })
  const supplier = await command('party.save', { kind: 'supplier', name: 'Ceramics Wholesale' })
  const bin = await command('location.save', { name: 'A-01', warehouse: 'North', kind: 'bin' })
  await command('location.save', { name: 'B-01', warehouse: 'South', kind: 'bin' })
  const po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: 'North', promiseDate: '2099-01-01',
    reason: 'Synthetic stock', lines: [{ itemId: item.id, quantity: '4', price: '2' }] })
  await command('po.approve', { poId: po.id, version: po.version })
  await command('po.commit', { poId: po.id, version: po.version })
  await command('receipt.create', { poId: po.id, supplierReference: 'Synthetic delivery',
    lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity: '4', cost: '2' }] })
  const fixtures = [
    { name: 'Alder Coffee', contact: 'Alder purchasing desk', terms: 'net30', shipment: 'BOL-ALDER' },
    { name: 'Birch Bakery', contact: 'Birch operations desk', terms: 'net60', shipment: 'BOL-BIRCH' },
  ]
  const orders = []
  for (const fixture of fixtures) {
    const customer = await command('party.save', { kind: 'customer', name: fixture.name })
    await command('customer.profile', { customerId: customer.id, version: customer.version,
      contacts: [fixture.contact], addresses: [], paymentTerms: fixture.terms, reason: 'Synthetic profile' })
    const order = await command('order.create', { customerId: customer.id, warehouse: 'North', lines: [{ itemId: item.id, quantity: '2', price: '11.25' }] })
    orders.push(order)
    await command('dispatch.create', { orderId: order.id, shipmentReference: fixture.shipment, lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] })
  }

  const staffContext = await browser.newContext()
  try {
    const staff = await staffContext.newPage()
    await staff.goto(process.env.PIER_OPEN!.replace('as=owner', 'as=member'))
    await staff.waitForURL(url => url.pathname === '/app' && !url.hash.includes('rer-dev'))
    const session = await (await staffContext.request.get(origin + '/auth/session')).json()
    await page.goto(origin + '/app#activity')
    await page.reload()
    const form = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Set an invited operator’s role', exact: true }) }).last()
    const operatorRow = page.getByRole('row').filter({ hasText: 'member@dev.localhost' })
    const selection = form.getByRole('checkbox', { name: fixtures[0].name, exact: true })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await staff.setViewportSize({ width, height: 1000 })
      await form.getByLabel('Operator', { exact: true }).selectOption(session.operator.id)
      await form.getByLabel('Role', { exact: true }).selectOption('sales')
      if (width === 1440) await form.getByRole('checkbox', { name: 'Limit sales access to named customers' }).check()
      await selection.check()
      await form.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(operatorRow).toContainText(fixtures[0].name)
      await expect(staff.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible({ timeout: 20000 })
      await staff.getByText(fixtures[0].name, { exact: true }).click()
      const main = staff.locator('main')
      for (const visible of [fixtures[0].contact, 'Net 30', orders[0].reference, fixtures[0].shipment]) {
        await expect(main.getByText(visible, { exact: true }).first()).toBeVisible()
      }
      for (const hidden of [fixtures[1].name, fixtures[1].contact, 'Net 60', orders[1].reference, fixtures[1].shipment, '11.25']) {
        await expect(main).not.toContainText(hidden)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      expect(await staff.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

      await form.getByLabel('Operator', { exact: true }).selectOption(session.operator.id)
      await expect(selection).toBeChecked()
      await selection.uncheck()
      await form.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(operatorRow).toContainText('No customer access')
      await expect(main.getByText('No customers are assigned to you.')).toBeVisible({ timeout: 10000 })
      await expect(main).not.toContainText(fixtures[0].contact)
      await expect(main).not.toContainText(fixtures[0].shipment)
    }

    await form.getByLabel('Operator', { exact: true }).selectOption(session.operator.id)
    await selection.check()
    await form.getByRole('button', { name: 'Save', exact: true }).click()
    await staff.getByText(fixtures[0].name, { exact: true }).click()
    const contact = staff.getByText(fixtures[0].contact, { exact: true })
    await expect(contact).toBeVisible()
    let releaseStateRead!: () => void
    const stalled = new Promise<void>(resolve => { releaseStateRead = resolve })
    await staff.route('**/api/pier/state', async route => {
      await stalled
      await route.abort().catch(() => {})
    }, { times: 1 })
    try {
      await form.getByLabel('Operator', { exact: true }).selectOption(session.operator.id)
      await selection.uncheck()
      await form.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(staff.getByText('Customer access could not be confirmed.', { exact: false })).toBeVisible({ timeout: 10000 })
      await expect(contact).toHaveCount(0)
      await expect(staff.getByText('No customers are assigned to you.')).toBeVisible({ timeout: 10000 })
    } finally {
      releaseStateRead()
    }
    expect((await (await staffContext.request.get(origin + '/auth/session')).json()).operator.id).toBe(session.operator.id)
  } finally {
    await staffContext.close()
  }
})
