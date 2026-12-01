import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { ownerEntry } from './session'

test('an owner uploads the original inFlow Sales Orders CSV and opens a reviewed order in Pier', async ({ page }) => {
  const origin = await ownerEntry(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`${origin}/app#imports`)
  const form = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Move from your inventory system', exact: true }),
  }).last()
  await form.getByLabel('Current inventory system').selectOption('inflow')
  const fixtures = ['inflow-sales/sales-orders.csv', 'inflow-sales/product-details.csv', 'inflow-sales/customers.csv', 'inflow/stock-levels.csv', 'inflow-sales/stock-check.csv']
  await form.getByLabel('Exports and check file').setInputFiles(fixtures.map(name => fileURLToPath(new URL(`../fixtures/movein/${name}`, import.meta.url))))
  await expect(form.getByText(/Recognised as the inFlow Inventory Sales orders export/)).toBeVisible()
  await form.getByRole('button', { name: 'Preview move-in without changing stock' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'sales-orders.csv, row 10' })).toContainText('repeats CSV row 2')

  await page.setViewportSize({ width: 390, height: 1000 })
  const sales = form.locator('section').filter({ has: page.getByRole('heading', { name: 'sales-orders.csv', exact: true }) }).last()
  await sales.getByText(/Retain individual unsupported rows without importing them/).click()
  for (const [row, reason] of [
    [10, 'Confirmed duplicate'], [11, 'Fulfilled'], [12, 'Partly fulfilled'], [13, 'Quote'],
    [14, 'Cancelled'], [15, 'No agreed date'], [16, 'Unresolved sales unit'], [17, 'Unreviewed case conversion'],
    [18, 'Unknown customer'], [19, 'Invalid timestamp'], [20, 'Serial-tracked'],
  ] as const) {
    await sales.getByLabel('sales-orders.csv row to retain only').selectOption(String(row))
    await sales.getByLabel('sales-orders.csv row retention reason').fill(reason)
    await sales.getByRole('button', { name: 'Retain this row without importing' }).click()
  }
  await form.getByRole('button', { name: 'Preview move-in without changing stock' }).click()
  const batch = page.locator('section.panel').filter({
    has: page.getByRole('heading', { name: 'Open sales lines from inFlow' }),
  })
  const firstLine = batch.getByRole('row').filter({ hasText: 'sales-orders.csv, row 2' })
  await expect(firstLine).toContainText('Atelier "Éclat", Québec')
  await expect(firstLine).toContainText('2026-12-07')
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
    await batch.getByLabel('Review stage').selectOption(stage)
    await batch.getByLabel('Review reason / evidence').fill(`Checked inFlow and stock evidence for ${stage}.`)
    const reply = page.waitForResponse(response => response.url() === `${origin}/api/pier/commands` && response.request().postDataJSON()?.type === 'import.review')
    await batch.getByRole('button', { name: 'Record review' }).click()
    expect((await (await reply).json()).ok).toBe(true)
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  }
  await batch.getByRole('button', { name: /^Commit frozen version/ }).click()
  await firstLine.getByRole('link', { name: /^Open SO-.* in Pier$/ }).click()
  await expect(page).toHaveURL(/#sales\/[0-9a-f-]+$/)
  await expect(page.getByRole('heading', { name: 'Sales orders', exact: true })).toBeVisible()
})
