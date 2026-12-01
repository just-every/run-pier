import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { ownerEntry } from './session'

test('owners preview, approve and replay an original Cin7 Core workbook on mobile and desktop', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  const origin = await ownerEntry(page)
  await page.getByRole('link', { name: 'Imports', exact: true }).click()
  const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/movein/cin7-core/${name}`, import.meta.url))
  const name = 'Product Availability.xlsx'
  const commandResponse = () => page.waitForResponse(res => res.url().endsWith('/api/pier/commands') && res.request().method() === 'POST')

  for (const width of [390, 1440]) {
    if (width === 1440) {
      await page.setViewportSize({ width, height: 900 })
      await page.reload()
    }
    await page.getByLabel('Exports and check file').setInputFiles([
      fixture(name), fixture('Inventory List.csv'), fixture('workbook-stock-check.csv'),
    ])
    const report = page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) }).last()
    await expect(report.getByText('Recognised as the Cin7 Core Product Availability export.', { exact: false })).toBeVisible()
    await expect(page.getByText('Recognised as the Cin7 Core Products export.', { exact: false })).toBeVisible()
    await report.getByText('Review column mapping', { exact: true }).click()
    await expect(report.getByRole('row').filter({ hasText: 'Uses the report’s on-hand column' })).toContainText('On Hand')
    await report.getByLabel('Bin name for blank source sublocations').fill('Main stock')
    await report.getByText('Retain individual unsupported rows without importing them', { exact: false }).click()
    for (const [row, reason] of [['15', 'Duplicate of worksheet row 2'], ['16', 'Tracked lot reconciled separately']]) {
      await report.getByLabel(`${name} row to retain only`).selectOption(row)
      await report.getByLabel(`${name} row retention reason`).fill(reason)
      await report.getByRole('button', { name: 'Retain this row without importing' }).click()
    }

    const response = commandResponse()
    await page.getByRole('button', { name: 'Preview move-in without changing stock' }).click()
    const body = await (await response).json()
    expect(body.ok).toBe(true)
    expect(body.result.errors).toEqual([])
    expect(body.result.moveIn.controls).toHaveLength(8)
    const batch = page.locator(`[id="document-${body.result.id}"]`)
    await expect(batch.getByText('USD 13.125', { exact: true })).toBeVisible()
    await expect(batch.getByText('At Pier’s layer precision USD 13.13 (rounding USD 0.005)')).toBeVisible()
    await batch.getByText('Inspect mappings, originals and source rows', { exact: true }).click()
    await expect(batch.getByRole('link', { name: 'Download retained original XLSX', exact: true })).toBeVisible()
    for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
      await batch.getByLabel('Review stage').selectOption(stage)
      await batch.getByLabel('Review reason / evidence').fill('Checked the stock workbook, archive rows and independent controls.')
      const review = commandResponse()
      await batch.getByRole('button', { name: 'Record review' }).click()
      const outcome = await (await review).json()
      expect(outcome.ok, outcome.error?.message).toBe(true)
      expect(outcome.result.status).toBe(stage)
      await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
    }
    await batch.getByRole('button', { name: /Commit frozen version/ }).click()
    await expect(batch.getByRole('heading', { name: 'cin7-core Committed' })).toBeVisible()
    const state = await (await page.request.get(`${origin}/api/pier/state`)).json()
    expect(state.positions).toHaveLength(12)
    expect(state.movements).toHaveLength(12)
  }
})
