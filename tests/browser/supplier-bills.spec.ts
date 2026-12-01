import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ownerEntry } from './session'

test('BUY-004: buyers reconcile supplier bill units and release receipt-backed payables at 1440 and 390', async ({ browser }) => {
  for (const [label, review] of [
    ['release the payable with a retained supplier credit', releaseWithCredit],
    ['correct source packs and approve against originals', correctSourcePacks],
  ] as const) {
    await test.step(label, async () => {
      const context = await browser.newContext()
      try {
        await review(await context.newPage(), context, browser)
      } finally {
        await context.close()
      }
    })
  }
})

async function releaseWithCredit(owner: Page, context: BrowserContext, browser: Browser) {
  const origin = await ownerEntry(owner)
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await response.json(); expect(body.ok, JSON.stringify(body)).toBe(true); return body.result
  }
  const supplier = await command('party.save', { name: 'Harbor Fasteners', kind: 'supplier' })
  const receiving = await command('location.save', { name: 'Receiving F-12', warehouse: 'Oakland', kind: 'bin' })
  await command('location.save', { name: 'Receiving B-22', warehouse: 'Fresno', kind: 'bin' })
  const page = await browser.newPage()
  try {
    await page.clock.install()
    try {
      await page.goto(process.env.PIER_OPEN!.replace('as=owner', 'as=member'))
      await page.waitForURL(url => url.pathname === '/app' && !url.hash.includes('rer-dev'))
    } catch { throw new Error('The local buyer could not sign in.') }
    const session = await (await page.request.get(origin + '/auth/session')).json()
    await command('role.set', { operatorId: session.operator.id, role: 'buyer' })
    for (const width of [1440, 390]) {
      const reference = `HF-7731-${width}`, memo = `CM-311-${width}`
      const item = await command('item.save', { sku: `BOLT-${width}`, name: 'Stainless bolt', unit: 'each', packSize: '1' })
      let po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: 'Oakland', promiseDate: '2026-11-01', reason: 'Fastener replenishment', lines: [{ itemId: item.id, quantity: '500', price: '4.20' }] })
      await command('po.approve', { poId: po.id, version: po.version })
      po = await command('po.commit', { poId: po.id, version: po.version })
      const poLineId = po.lines[0].id
      const receiptLines = [{ poLineId, locationId: receiving.id, quantity: '480', cost: '4.20' }]
      const receipt = await command('receipt.create', { poId: po.id, supplierReference: `DELIVERY-HF-${width}`, lines: receiptLines })
      const bill = await command('supplierBill.save', { poId: po.id, reference, date: '2026-10-27', quantityTolerancePercent: '0', priceTolerancePercent: '0', lines: [{ poLineId, quantity: '500', unitPrice: '4.20' }] })

      await page.setViewportSize({ width, height: 1000 })
      await page.goto(`${origin}/app#books`); await page.reload()
      await expect(page.getByRole('heading', { name: 'Supplier invoices', exact: true })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Books settings' })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Download CSV' })).toHaveCount(0)
      const row = page.getByRole('row').filter({ hasText: reference })
      await row.getByRole('button', { name: 'Review invoice' }).click()
      const review = page.locator(`#document-${bill.id}`)
      await expect(review.getByRole('button', { name: 'Approve exact invoice and differences' })).toBeDisabled()
      await expect(review).toContainText('20 billed units have no unused posted receipt')
      const release = page.locator('section').filter({ has: page.getByRole('heading', { name: `Release matched payable for ${reference}` }) })
      await expect(release).toContainText('20 unreceived')
      await expect(release).toContainText('84.00')
      await expect(release).toContainText('2,016.00')
      await expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
      await release.getByLabel('Supplier credit memo reference').fill(memo)
      await release.getByLabel('Credit memo amount (USD)').fill('84.00')
      await release.getByLabel('Credit memo evidence').fill('Draft based on the original receipt.')
      await command('receipt.reverse', { receiptId: receipt.id, reason: 'Correct the delivery reference' })
      await command('receipt.create', { poId: po.id, supplierReference: `CORRECTED-HF-${width}`, lines: receiptLines })
      await page.clock.fastForward(15_001)
      await expect(release.getByLabel('Supplier credit memo reference')).toHaveValue('')
      await expect(release.getByLabel('Credit memo amount (USD)')).toHaveValue('')
      await expect(release.getByLabel('Credit memo evidence')).toHaveValue('')
      await expect(release).toContainText('2,016.00')
      await release.getByLabel('Supplier credit memo reference').fill(memo)
      await release.getByLabel('Credit memo amount (USD)').fill('84.00')
      await release.getByLabel('Credit memo evidence').fill('Supplier issued a credit for the 20 undelivered bolts.')
      await release.getByRole('button', { name: 'Record credit and release payable' }).click()
      await expect(release).toHaveCount(0)
      await expect(row).toContainText('Matched · awaiting Pantry')
      await expect(row).toContainText('2,100.00')
      await expect(row).toContainText('2,016.00 payable')
      await expect(review).toContainText('20 credited · 480 payable')
      await review.getByText(`Credit memo ${memo}`, { exact: false }).click()
      await expect(review).toContainText('Supplier issued a credit for the 20 undelivered bolts.')
      await expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    }
  } finally { await page.close() }
}

async function correctSourcePacks(page: Page, context: BrowserContext) {
  const origin = await ownerEntry(page)
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await response.json(); expect(body.ok, JSON.stringify(body)).toBe(true); return body.result
  }
  const supplier = await command('party.save', { name: 'Lakeview Ceramics', kind: 'supplier' })
  const location = await command('location.save', { name: 'Receiving A-14', warehouse: 'Dallas', kind: 'bin' })
  const shots = process.env.PIER_SCREENSHOTS
  if (shots) await mkdir(shots, { recursive: true })
  for (const width of [1440, 390]) {
    const item = await command('item.save', { sku: `MUG-${width}`, name: 'Blue stoneware mug', unit: 'each', packSize: '12' })
    let po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: 'Dallas', promiseDate: '2026-11-01', reason: 'Autumn replenishment', freight: '12', lines: [{ itemId: item.id, quantity: '48', price: '4.2' }] })
    await command('po.approve', { poId: po.id, version: po.version })
    po = await command('po.commit', { poId: po.id, version: po.version })
    await command('receipt.create', { poId: po.id, supplierReference: `DELIVERY-${width}`, lines: [{ poLineId: po.lines[0].id, locationId: location.id, quantity: '24', cost: '4.2' }] })
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`${origin}/app#books`); await page.reload()
    await page.getByRole('button', { name: 'Record supplier invoice', exact: true }).click()
    const editor = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Record supplier invoice', exact: true }) })
    await editor.getByLabel('Committed purchase order', { exact: true }).selectOption(po.id)
    await editor.getByLabel('Supplier invoice reference', { exact: true }).fill(`LC-${width}`)
    await editor.getByLabel('Supplier invoice date', { exact: true }).fill('2026-10-21')
    await editor.getByLabel('Billed quantity · Blue stoneware mug', { exact: false }).fill('24')
    await editor.getByLabel('Supplier invoice freight (USD)', { exact: true }).fill('15')
    await editor.getByLabel('Retain Invoice source', { exact: true }).check()
    await editor.getByLabel('Invoice source reference', { exact: true }).fill(`LC-${width}`)
    await editor.getByLabel('Invoice original text', { exact: true }).fill('Invoice: two cases of twelve blue mugs, USD 4.20 each.')
    await editor.getByLabel('Invoice freight (USD)', { exact: true }).fill('15')
    await editor.getByLabel('Invoice document quantity · Blue stoneware mug', { exact: false }).fill('2')
    await editor.getByLabel('Invoice base units per pack · Blue stoneware mug', { exact: false }).fill('6')
    await editor.getByLabel('Retain BOL source', { exact: true }).check()
    await editor.getByLabel('BOL source reference', { exact: true }).fill(`BOL-${width}`)
    await editor.getByLabel('BOL original text', { exact: true }).fill('Delivery: two cases, twelve mugs per case, 24 each.')
    await editor.getByLabel('BOL freight (USD)', { exact: true }).fill('12')
    await editor.getByLabel('BOL document quantity · Blue stoneware mug', { exact: false }).fill('2')
    await editor.getByLabel('BOL base units per pack · Blue stoneware mug', { exact: false }).fill('12')
    if (shots) await page.screenshot({ path: join(shots, `${width}-supplier-invoice-entry.png`), fullPage: true })
    await editor.getByRole('button', { name: 'Save for matching review', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await page.getByRole('row').filter({ hasText: `LC-${width}` }).getByRole('button', { name: 'Review invoice', exact: true }).click()
    const review = page.locator('section').filter({ has: page.getByRole('heading', { name: `Match supplier invoice LC-${width}`, exact: true }) })
    await expect(review.getByRole('button', { name: 'Approve exact invoice and differences', exact: true })).toBeDisabled()
    await expect(review.getByRole('alert').first()).toBeVisible()
    await expect(review).toContainText("Cumulative approved invoice freight exceeds the PO's 12 USD by 3 USD.")
    await expect(review).toContainText('BOL ' + `BOL-${width}` + ': freight 12 USD differs')
    if (shots) await page.screenshot({ path: join(shots, `${width}-supplier-invoice-blocked.png`), fullPage: true })
    await review.getByRole('button', { name: 'Revise invoice or tolerances', exact: true }).click()
    const revise = page.locator('section').filter({ has: page.getByRole('heading', { name: `Revise supplier invoice LC-${width}`, exact: true }) })
    await revise.getByLabel('Invoice base units per pack · Blue stoneware mug', { exact: false }).fill('12')
    await revise.getByLabel('Supplier invoice freight (USD)', { exact: true }).fill('12')
    await revise.getByLabel('Invoice freight (USD)', { exact: true }).fill('12')
    await revise.getByRole('button', { name: 'Save for matching review', exact: true }).click()
    await expect(revise).toHaveCount(0)
    await review.getByText(`Invoice · LC-${width}`, { exact: true }).click()
    await review.getByText(`BOL · BOL-${width}`, { exact: true }).click()
    await expect(review).toContainText('two cases of twelve')
    await expect(review.getByRole('button', { name: 'Approve exact invoice and differences', exact: true })).toBeEnabled()
    if (shots) await page.screenshot({ path: join(shots, `${width}-supplier-invoice-corrected.png`), fullPage: true })
    await review.getByRole('button', { name: 'Approve exact invoice and differences', exact: true }).click()
    await expect(review.getByRole('button', { name: 'Revise invoice or tolerances', exact: true })).toHaveCount(0)
    const state = await (await context.request.get(`${origin}/api/pier/state`)).json()
    const saved = state.supplierBills.find((bill: any) => bill.reference === `LC-${width}`)
    expect(saved.status).toBe('approved'); expect(saved.documentHistory[0].documents.invoice.lines[0].packSize).toBe('6')
    expect(saved.total).toBe('112.800000000000'); expect(saved.freight).toBe('12')
    expect(state.purchaseOrders.find((row: any) => row.id === po.id).lines[0].received).toBe('24')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    if (shots) await page.screenshot({ path: join(shots, `${width}-supplier-invoice-approved.png`), fullPage: true })
    // The same receipt carries a supplier inspection that feeds the scorecard.
    const receipt = state.receipts.find((row: any) => row.supplierReference === `DELIVERY-${width}`)
    await page.goto(`${origin}/app#purchasing`); await page.reload()
    await page.getByRole('button', { name: 'All', exact: true }).click()
    const record = page.locator(`#document-${receipt.id}`)
    const inspection = record.locator('section').filter({ has: page.getByRole('heading', { name: 'Record a supplier inspection', exact: true }) })
    await inspection.getByLabel('Received line', { exact: true }).selectOption({ index: 1 })
    await inspection.getByLabel('Inspected quantity', { exact: true }).fill('24')
    await inspection.getByLabel('Defective quantity', { exact: true }).fill('3')
    await inspection.getByLabel('Defect description (required when any are defective)', { exact: true }).fill('Glaze crazing')
    await inspection.getByRole('button', { name: 'Record inspection', exact: true }).click()
    await expect(record).toContainText('Glaze crazing')
    if (shots) await page.screenshot({ path: join(shots, `${width}-supplier-inspection.png`), fullPage: true })
    const card = await (await context.request.get(`${origin}/api/pier/supplier-performance`)).json()
    const scored = card.suppliers.find((row: any) => row.supplierId === supplier.id).items.find((row: any) => row.itemId === item.id)
    expect(scored.defectPercent).toBe('12.5')
  }
}
