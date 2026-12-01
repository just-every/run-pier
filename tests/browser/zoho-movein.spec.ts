import { test, expect, type Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { ownerEntry } from './session'

test('owner imports the original Zoho Inventory Items CSV at 1440 and 390', async ({ browser }) => {
  for (const width of [1440, 390]) {
    await test.step(`${width}px`, async () => {
      const context = await browser.newContext({})
      try {
        const page = await context.newPage()
        await page.setViewportSize({ width, height: 1000 })
        const origin = await ownerEntry(page)
        await page.getByRole('link', { name: 'Imports', exact: true }).click()
        const form = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Move from your inventory system', exact: true }) })
        await form.getByLabel('Current inventory system').selectOption('zoho-inventory')
        await expect(form.getByRole('link', { name: 'Download a blank check file' })).toHaveCount(0)
        const original = await readFile(new URL('../fixtures/movein/zoho-inventory/Items.csv', import.meta.url))
        await form.getByLabel('Zoho Items CSV', { exact: true }).setInputFiles({ name: 'Items.csv', mimeType: 'text/csv', buffer: original })
        await expect(form.getByText(/Recognised as the Zoho Inventory Items export/)).toBeVisible()
        await form.getByText('Review column mapping', { exact: true }).click()
        await expect(form.getByLabel('Items.csv Item ID column')).toBeDisabled()
        await expect(form.getByLabel('Items.csv Units per case fixed value')).toBeDisabled()
        await expect(form.getByLabel('Items.csv Opening unit cost column')).toHaveCount(0)

        async function submit(button: Locator) {
          const response = page.waitForResponse(r => r.url() === `${origin}/api/pier/commands` && r.request().method() === 'POST')
          await button.click()
          const reply = await (await response).json()
          expect(reply.ok).toBe(true)
          await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
          return reply.result
        }

        const preview = form.getByRole('button', { name: 'Preview move-in without changing stock' })
        const blocked = await submit(preview)
        const blockedBatch = page.locator(`#document-${blocked.id}`)
        await expect(blockedBatch.getByRole('cell', { name: /Items\.csv, row 15$/ })).toBeVisible()
        await form.getByText('Retain individual unsupported rows without importing them (0)', { exact: true }).click()
        for (const [row, reason] of [
          ['12', 'Missing SKU'],
          ['13', 'Service'],
          ['14', 'Inactive in Zoho'],
          ['15', 'Duplicate of row 3'],
        ]) {
          await form.getByLabel('Items.csv row to retain only').selectOption(row)
          await form.getByLabel('Items.csv row retention reason').fill(reason)
          await form.getByRole('button', { name: 'Retain this row without importing' }).click()
        }
        const classified = await submit(preview)
        const batch = page.locator(`#document-${classified.id}`)
        await expect(batch.getByText('No problems found. Every row passed validation.')).toBeVisible()
        await expect(batch.getByRole('heading', { name: /Independent stock controls/ })).toHaveCount(0)
        await batch.getByText('Inspect mappings, originals and source rows').click()
        const retainedLink = await batch.getByRole('link', { name: 'Download retained original CSV' }).getAttribute('href')
        const retained = await context.request.get(`${origin}${retainedLink}`)
        expect(retained.ok()).toBe(true)
        expect(await retained.body()).toEqual(original)
        for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
          await batch.getByLabel('Review stage').selectOption(stage)
          await batch.getByLabel('Review reason / evidence').fill('Compared the catalogue and retained rows with the Zoho export.')
          await submit(batch.getByRole('button', { name: 'Record review' }))
        }
        await submit(batch.getByRole('button', { name: /^Commit frozen version / }))
        await expect(batch.getByRole('heading', { name: /zoho-inventory Committed/i })).toBeVisible()
        const state = await (await context.request.get(`${origin}/api/pier/state`)).json()
        expect(state.items).toHaveLength(10)
        expect(state.items).toContainEqual(expect.objectContaining({ sku: 'JAR-250', name: 'Bocal « Boréal », 250 mL' }))
        expect(state.movements).toEqual([])

        await batch.getByLabel('Undo reason').fill('Finished verifying catalogue cutover and retained originals.')
        await submit(batch.getByRole('button', { name: 'Check dependencies and undo' }))
        await expect(batch.getByRole('heading', { name: /zoho-inventory Undone/i })).toBeVisible()
        const afterUndo = await (await context.request.get(`${origin}/api/pier/state`)).json()
        expect(afterUndo.items).toEqual([])
      } finally {
        await context.close()
      }
    })
  }
})
