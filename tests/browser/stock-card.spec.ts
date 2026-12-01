import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { ownerEntry } from './session'
// @ts-expect-error Worker/D1 fixture uses only authenticated public commands.
import { matchingStocktake, valuedStockJourney } from '../api/stock-fixtures.mjs'

test('PIER-012: the valued stock card opens sources and filters at 1440 and 390', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  const h = { command: async (type: string, payload: object) => {
    const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  } }
  const b = await valuedStockJourney(h)
  const stocktake = await matchingStocktake(h, b)
  const card = page.getByRole('region', { name: 'Valued stock card' })
  const warehouse = card.getByLabel('Stock card warehouse')
  const sources = [
    [`Receipt ${b.receipt.supplierReference}`, `#purchasing/${b.receipt.id}`, b.receipt.id, '10 each', '10 each', '$40.00'],
    [`Shipment ${b.shipment.reference}`, `#sales/${b.shipment.id}`, b.shipment.id, '-2 each', '8 each', '$32.00'],
    [`Count ${b.source.name}`, `#counts/${b.count.id}`, b.count.id, '0 each', '8 each', '$32.00'],
    [`Landed-cost bill ${b.bill.reference}`, `#purchasing/${b.bill.id}`, b.bill.id, '0 each', '8 each', '$40.00'],
    [`Stocktake ${stocktake.reference}`, `#counts/${stocktake.id}`, stocktake.id, '0 each', '8 each', '$40.00'],
  ]
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`${origin}/app#stock/${b.item.id}`)
    await page.reload()
    await warehouse.selectOption(b.source.warehouse)
    const rows = card.getByRole('rowgroup').last().getByRole('row')
    await expect(rows).toHaveCount(sources.length)
    for (const [index, [name, href, , change, quantity, value]] of sources.entries()) {
      const row = rows.nth(index)
      await expect(row.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
      await expect(row.getByRole('cell').nth(2)).toHaveText(change)
      await expect(row.getByRole('cell').nth(3)).toHaveText(quantity)
      await expect(row.getByRole('cell').nth(4)).toHaveText(value)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    if (process.env.PIER_SCREENSHOTS) await card.screenshot({ path: join(process.env.PIER_SCREENSHOTS, `${width}-valued-stock-card.png`) })
    await warehouse.selectOption(b.destination.warehouse)
    await expect(rows).toHaveCount(1)
    await expect(rows.first().getByRole('link', { name: `Receipt ${b.destinationReceipt.supplierReference}` })).toBeVisible()
    await expect(rows.first().getByRole('cell').nth(4)).toHaveText('$14.00')
    for (const [name, href, id] of sources) {
      await warehouse.selectOption(b.source.warehouse)
      await card.getByRole('link', { name, exact: true }).click()
      await expect(page).toHaveURL(origin + '/app' + href)
      await expect(page.locator(`[id="document-${id}"]`)).toBeVisible()
      await page.goBack()
      await expect(card).toBeVisible()
    }
  }
})
