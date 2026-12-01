import { expect, test } from '@playwright/test'
// @ts-expect-error The real Worker public command setup is shared with the API test.
import { shortShipScenario } from '../api/purchase-short-ship-fixture.mjs'
import { ownerEntry } from './session'

test('buyers upload an 856, review promises, and open the approved follow-on at 1440 and 390', async ({ browser }) => {
  for (const width of [1440, 390]) {
    await test.step(`${width}px`, async () => {
      const context = await browser.newContext({})
      try {
        const page = await context.newPage()
        await page.setViewportSize({ width, height: 1000 })
        const origin = await ownerEntry(page)
        const command = async (type: string, payload: object) => {
          const response = await page.request.post(origin + '/api/pier/commands', {
            data: { commandId: crypto.randomUUID(), type, payload }, headers: { origin },
          })
          const body = await response.json()
          expect(body.ok, JSON.stringify(body)).toBe(true)
          return body.result
        }
        const { po, upload, covered, risk } = await shortShipScenario({ command }, undefined, `BM-12-${width}`)
        await page.goto(origin + '/app#purchasing/' + po.id)
        await page.getByLabel('X12 856 file').setInputFiles({ name: 'supplier-480.x12', mimeType: 'text/plain', buffer: Buffer.from(upload.x12) })
        await page.getByLabel('Supplier sender ID').fill(upload.senderId)
        await page.getByLabel('Pier receiver ID').fill(upload.receiverId)
        await page.getByLabel('Follow-on delivery date').fill(upload.promiseDate)
        await page.getByRole('button', { name: 'Compare customer promises' }).click()

        const review = page.getByRole('region', { name: 'Supplier short-shipment review' })
        const quantities = review.getByRole('row').filter({ has: page.getByRole('cell', { name: /^(?:Quantity on 856 )?480$/ }) })
        await expect(quantities.getByRole('cell', { name: /^(?:Remaining on PO )?500$/ })).toBeVisible()
        await expect(quantities.getByRole('cell', { name: /^(?:Shortfall )?20$/ })).toBeVisible()
        const stockRow = review.getByRole('row').filter({ hasText: covered.reference })
        const riskRow = review.getByRole('row').filter({ hasText: risk.reference })
        await expect(stockRow.locator('[data-label="Reserved stock"]')).toHaveText('40')
        await expect(stockRow).toContainText('Covered by reserved stock')
        await expect(riskRow).toContainText('0 → 20')
        await expect(riskRow.getByRole('cell', { name: /^(?:Coverage )?At risk$/ })).toBeVisible()

        await review.getByLabel('Approve this exact purchase and reduce the original PO by the shortfall').check()
        await review.getByRole('button', { name: 'Approve and commit follow-on PO' }).click()
        await expect(review).toContainText('Approved follow-on')
        const followOn = review.getByRole('link', { name: /^PO-/ })
        const followOnReference = await followOn.innerText()
        await page.reload()
        await expect(followOn).toHaveText(followOnReference)
        await followOn.click()
        await expect(page.getByRole('heading', { name: 'Purchase order ' + followOnReference, exact: true })).toBeVisible()
        await expect(page.getByRole('link', { name: po.reference, exact: true })).toHaveAttribute('href', '#purchasing/' + po.id)
      } finally {
        await context.close()
      }
    })
  }
})
