import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { ownerEntry } from './session'

test('owners upload an untouched Cin7 Core stock workbook and preview its on-hand values', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await ownerEntry(page)
  await page.getByRole('link', { name: 'Imports', exact: true }).click()
  const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/movein/cin7-core/${name}`, import.meta.url))
  const name = 'Product Availability.xlsx'
  await page.getByLabel('Exports and check file').setInputFiles([
    fixture(name), fixture('Inventory List.csv'), fixture('workbook-stock-check.csv'),
  ])
  const report = page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) }).last()
  await expect(report.getByText('Recognised as the Cin7 Core Product Availability export.', { exact: false })).toBeVisible()
  await expect(page.getByText('Recognised as the Cin7 Core Products export.', { exact: false })).toBeVisible()
  await report.getByLabel('Bin name for blank source sublocations').fill('Main stock')
  await report.getByText('Retain individual unsupported rows without importing them', { exact: false }).click()
  for (const [row, reason] of [['15', 'Duplicate of worksheet row 2'], ['16', 'Tracked lot reconciled separately']]) {
    await report.getByLabel(`${name} row to retain only`).selectOption(row)
    await report.getByLabel(`${name} row retention reason`).fill(reason)
    await report.getByRole('button', { name: 'Retain this row without importing' }).click()
  }
  const response = page.waitForResponse(res => res.url().endsWith('/api/pier/commands') && res.request().method() === 'POST')
  await page.getByRole('button', { name: 'Preview move-in without changing stock' }).click()
  const body = await (await response).json()
  expect(body.ok).toBe(true)
  expect(body.result.errors).toEqual([])
  expect(body.result.moveIn.controls).toHaveLength(8)
  await page.getByText('Inspect mappings, originals and source rows', { exact: true }).click()
  await expect(page.getByRole('link', { name: 'Download retained original XLSX', exact: true })).toBeVisible()
})
