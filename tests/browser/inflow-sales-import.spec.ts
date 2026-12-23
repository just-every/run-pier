import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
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
  const uploads = await Promise.all(fixtures.map(async path => {
    const content = await readFile(fileURLToPath(new URL(`../fixtures/movein/${path}`, import.meta.url)))
    const buffer = path.endsWith('sales-orders.csv') ? Buffer.concat([Buffer.from('\uFEFF'), content]) : content
    return { name: path.split('/').at(-1)!, mimeType: 'text/csv', buffer }
  }))
  await form.getByLabel('Exports and check file').setInputFiles(uploads)
  await expect(form.getByText(/Recognised as the inFlow Inventory Sales orders export/)).toBeVisible()
  await form.getByRole('button', { name: 'Preview move-in without changing stock' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'sales-orders.csv, row 10' })).toContainText('repeats CSV row 2')

  await page.setViewportSize({ width: 390, height: 1000 })
  const sales = form.locator('section').filter({ has: page.getByRole('heading', { name: 'sales-orders.csv', exact: true }) }).last()
  await sales.getByText('Review missing inFlow promise dates (1)').click()
  await sales.getByLabel('SO-62011 promise date').fill('2026-12-16')
  await sales.getByText(/Retain individual unsupported rows without importing them/).click()
  await sales.getByRole('button', { name: 'Retain all 3 fulfilled, cancelled and quoted lines without importing' }).click()
  for (const [row, reason] of [[11, 'Fulfilled in inFlow before the move.'], [13, 'Quote in inFlow.'], [14, 'Cancelled in inFlow.']] as const)
    await expect(sales.getByText(`Row ${row}: ${reason}`)).toBeVisible()
  for (const [row, reason] of [
    [10, 'Confirmed duplicate'], [12, 'Partly fulfilled'], [16, 'Unresolved sales unit'], [17, 'Unreviewed case conversion'],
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
  await expect(batch.getByRole('row').filter({ hasText: 'sales-orders.csv, row 15' })).toContainText('2026-12-16')
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
    await batch.getByLabel('Review stage').selectOption(stage)
    await batch.getByLabel('Review reason / evidence').fill(`Checked inFlow and stock evidence for ${stage}.`)
    const reply = page.waitForResponse(response => response.url() === `${origin}/api/pier/commands` && response.request().postDataJSON()?.type === 'import.review')
    await batch.getByRole('button', { name: 'Record review' }).click()
    expect((await (await reply).json()).ok).toBe(true)
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  }
  await batch.getByRole('button', { name: /^Commit frozen version/ }).click()
  await batch.getByText('Inspect mappings, originals and source rows').click()
  const original = batch.locator('.custody-records .record').filter({ hasText: 'sales-orders.csv' }).getByRole('link', { name: 'Download retained original CSV' })
  const originalResponse = await page.request.get(new URL((await original.getAttribute('href'))!, origin).href)
  expect(originalResponse.ok()).toBe(true)
  expect(await originalResponse.body()).toEqual(uploads[0].buffer)
  await firstLine.getByRole('link', { name: /^Open SO-.* in Pier$/ }).click()
  await expect(page).toHaveURL(/#sales\/[0-9a-f-]+$/)
  await expect(page.getByRole('heading', { name: 'Sales orders', exact: true })).toBeVisible()
  // An agent may stage without describing the export filters; the Imports page must still open.
  const staged = await page.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type: 'import.stage', payload: {
    namespace: 'no-filters', sourceVersion: '1', exportedAt: '2026-12-01T00:00:00Z', filters: {}, cutoffTimezone: 'UTC', currency: 'USD', mappingRevision: '1',
    files: [{ name: 'parties.csv', kind: 'parties', csv: 'key,name,kind\nshop,Corner shop,customer\n' }],
  } } })
  expect((await staged.json()).ok).toBe(true)
  await page.goto(`${origin}/app#imports`)
  await page.reload()
  const unfiltered = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: /^no-filters/ }) })
  await expect(unfiltered.locator('dt', { hasText: 'Filters' }).locator('xpath=following-sibling::dd')).toHaveText('Not recorded')
})
