import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { ownerEntry } from './session'

test('owners filter and download net invoiced sales by rep at 1440 and 390', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(origin + '/api/pier/commands', {
      headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload },
    })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  }
  const rep = await command('salesRep.save', { name: 'Original outside rep', kind: 'outside' })
  const nextRep = await command('salesRep.save', { name: 'New outside rep', kind: 'outside' })
  const customer = await command('party.save', { kind: 'customer', name: 'Report customer' })
  const item = await command('item.save', { sku: 'REPORT-SALE', name: 'Report item', unit: 'each', packSize: '1' })
  await command('sales.taxTable', { state: 'CA', rate: '8', reason: 'Reviewed local tax' })
  let order = await command('order.create', {
    customerId: customer.id, shipTo: { state: 'CA', country: 'US' },
    lines: [{ itemId: item.id, quantity: '1', price: '20' }],
  })
  order = await command('order.salesRep', { orderId: order.id, version: order.version, salesRepId: rep.id, reason: 'Original assignment' })
  await command('invoice.policy', { orderId: order.id, mode: 'prepay', reason: 'Payment before shipment' })
  const today = new Date().toISOString().slice(0, 10), previous = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)
  let invoice = await command('invoice.draft', { orderId: order.id, invoiceDate: previous })
  invoice = await command('invoice.review', { invoiceId: invoice.id, version: invoice.version })
  invoice = await command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version })
  await command('order.salesRep', { orderId: order.id, version: order.version, salesRepId: nextRep.id, reason: 'Audited reassignment' })
  let credit = await command('invoice.credit.draft', {
    invoiceId: invoice.id, kind: 'price', reason: 'Partial price adjustment',
    lines: [{ invoiceLineId: invoice.lines[0].id, amount: '2.25' }],
  })
  credit = await command('invoice.credit.review', { creditId: credit.id, version: credit.version })
  await command('invoice.credit.authorize', { creditId: credit.id, version: credit.version })

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(origin + '/app#reports')
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Net invoiced sales by rep', exact: true }) })
    const row = panel.getByRole('row').filter({ hasText: rep.name })
    await page.locator('input[name="from"]').fill(previous)
    await page.getByRole('button', { name: 'Run reports', exact: true }).click()
    await expect(row.getByRole('cell')).toHaveText([rep.name, 'USD', '20.00', '2.25', '17.75'])
    await expect(panel).toHaveJSProperty('clientWidth', await panel.evaluate(el => el.scrollWidth))

    await page.locator('input[name="from"]').fill(today)
    await page.getByRole('button', { name: 'Run reports', exact: true }).click()
    await expect(row.getByRole('cell')).toHaveText([rep.name, 'USD', '0.00', '2.25', '-2.25'])

    const downloaded = page.waitForEvent('download')
    await panel.getByRole('button', { name: 'Download net invoiced sales CSV' }).click()
    const file = await downloaded
    expect(file.suggestedFilename()).toBe(`pier-net-invoiced-sales-by-rep-${today}.csv`)
    const csv = await readFile((await file.path())!, 'utf8')
    expect(csv).toContain(`"${rep.id}","${rep.name}","USD","0.000000000000","2.250000000000","-2.250000000000"`)
    expect(csv).not.toContain(nextRep.name)
  }
})
