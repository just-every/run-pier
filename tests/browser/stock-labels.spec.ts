import { expect, test, type Locator, type Page } from '@playwright/test'
import { BinaryBitmap, Code128Reader, HybridBinarizer, RGBLuminanceSource } from '@zxing/library'
import { PNG } from 'pngjs'
import { ownerEntry } from './session'

async function printCode(page: Page, link: Locator, width: number, name: string, caption: string) {
  const opened = page.waitForEvent('popup')
  await link.click()
  const label = await opened
  await label.setViewportSize({ width, height: 800 })
  await expect(label.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(label.getByText(caption, { exact: true })).toBeVisible()
  expect(await label.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

  // Exercise the print control, then decode pixels of the barcode as laid out for printing.
  await label.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes' } })
  const print = label.getByRole('button', { name: 'Print label', exact: true })
  await print.click()
  await expect(label.locator('body')).toHaveAttribute('data-printed', 'yes')
  await label.emulateMedia({ media: 'print' })
  await expect(print).toBeHidden()
  const image = PNG.sync.read(await label.getByRole('img', { name: 'Code 128 barcode' }).screenshot())
  const luminance = Uint8ClampedArray.from({ length: image.width * image.height }, (_, pixel) => image.data[pixel * 4])
  const source = new RGBLuminanceSource(luminance, image.width, image.height)
  const code = new Code128Reader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText()
  await expect(label.getByText(code, { exact: true })).toBeVisible()
  await label.close()
  return code
}

test('SCAN-001: print, decode, receive and pick item and bin labels at 1440 and 390', async ({ browser }) => {
  for (const width of [1440, 390]) {
    await test.step(`${width}px`, async () => {
      const context = await browser.newContext({ deviceScaleFactor: 3 })
      try {
        const page = await context.newPage()
        await page.setViewportSize({ width, height: 900 })
        const origin = await ownerEntry(page)
        const command = async (type: string, payload: object) => {
          const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
          const body = await response.json()
          expect(body.ok, JSON.stringify(body)).toBe(true)
          return body.result
        }
        const state = async () => (await context.request.get(`${origin}/api/pier/state`)).json()
        const uiCommand = async (type: string, action: () => Promise<void>) => {
          const response = page.waitForResponse(reply => reply.url() === `${origin}/api/pier/commands` && reply.request().postDataJSON()?.type === type)
          await action()
          const body = await (await response).json()
          expect(body.ok, JSON.stringify(body)).toBe(true)
          await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'false')
          return body.result
        }
        const scan = async (label: string, code: string) => {
          const field = page.getByRole('textbox', { name: label, exact: true })
          await field.fill(code)
          await field.press('Enter')
        }
        const tag = `Labels-${width}`, warehouse = `${tag} North`
        const wedge = (code: string) => width === 390 ? `]C0${code}` : code
        const item = await command('item.save', {
          sku: `${tag}-a`, name: `Bolts <blue> & steel ${width}`, barcode: width === 1440 ? '036000291452' : '',
          caseBarcode: `${tag}-case`, unit: 'each', packSize: '4',
        })
        const bin = await command('location.save', { name: `A-${width}`, warehouse, kind: 'bin', barcode: `LOC-${width}-North` })
        const otherWarehouse = await command('location.save', { name: bin.name, warehouse: `${tag} South`, kind: 'bin', zone: 'Overflow' })
        const staging = await command('location.save', { name: `Staging ${width}`, warehouse, kind: 'bin' })
        const transit = await command('location.save', { name: `Transit ${width}`, warehouse, kind: 'transit' })
        const supplier = await command('party.save', { name: `${tag} supplier`, kind: 'supplier' })
        const customer = await command('party.save', { name: `${tag} customer`, kind: 'customer' })
        const labelUrl = (kind: string, id: string) => `${origin}/api/pier/stock-labels/${kind}/${id}`
        const anonymous = await browser.newContext()
        try {
          expect((await anonymous.request.get(labelUrl('item', item.id))).status()).toBe(401)
        } finally {
          await anonymous.close()
        }
        expect((await context.request.get(labelUrl('bin', transit.id))).status()).toBe(404)
        const ambiguous = await context.request.get(labelUrl('bin', otherWarehouse.id))
        expect(ambiguous.status()).toBe(422)
        expect(await ambiguous.text()).toContain('Set a short, unique barcode')
        expect(await ambiguous.text()).not.toContain('<svg')

        await page.goto(`${origin}/app#stock/${item.id}`)
        await page.reload()
        const binRow = (name: string, warehouseName: string) => page.getByRole('row').filter({
          has: page.getByText(name, { exact: true }),
        }).filter({ has: page.getByText(warehouseName, { exact: true }) })
        const ambiguousRow = binRow(otherWarehouse.name, otherWarehouse.warehouse)
        await ambiguousRow.getByRole('button', { name: 'Edit bin barcode' }).click()
        const replacementCode = `LOC-${width}-South`
        await page.getByRole('textbox', { name: 'Barcode for this bin' }).fill(replacementCode)
        const savedBin = await uiCommand('location.save', () => page.getByRole('button', { name: 'Save bin barcode' }).click())
        expect(savedBin).toMatchObject({ id: otherWarehouse.id, name: otherWarehouse.name, warehouse: otherWarehouse.warehouse, zone: otherWarehouse.zone, barcode: replacementCode })

        const before = await state()
        const itemCode = await printCode(page, page.getByRole('link', { name: 'Print item label', exact: true }), width, item.name, `SKU ${item.sku}`)
        const binLink = (name: string) => binRow(name, warehouse).getByRole('link', { name: 'Print bin label' })
        const binCode = await printCode(page, binLink(bin.name), width, bin.name, warehouse)
        const stagingCode = await printCode(page, binLink(staging.name), width, staging.name, warehouse)
        const otherCode = await printCode(page, ambiguousRow.getByRole('link', { name: 'Print bin label' }), width, otherWarehouse.name, otherWarehouse.warehouse)
        expect(itemCode).toBe(item.barcode || item.sku)
        expect(binCode).toBe(bin.barcode)
        expect(stagingCode).toBe(staging.name.replace(/\s/g, ''))
        expect(otherCode).toBe(replacementCode)
        expect((await state()).version).toBe(before.version)

        const po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: warehouse, promiseDate: '2026-12-07', reason: 'Label receive and pick', lines: [{ itemId: item.id, quantity: '2', price: '3' }] })
        await command('po.approve', { poId: po.id, version: po.version })
        await command('po.commit', { poId: po.id, version: po.version })
        await page.goto(`${origin}/app#floor/receive`)
        await page.reload()
        await page.getByLabel('Purchase order', { exact: true }).selectOption(po.id)
        await page.getByLabel('Put away to bin', { exact: true }).selectOption(staging.id)
        const receiving = await uiCommand('receiving.start', () => page.getByRole('button', { name: 'Start receiving', exact: true }).click())
        expect(receiving.locationId).toBe(staging.id)
        const retargeted = await uiCommand('receiving.scan', () => scan('Scan item or bin', wedge(binCode)))
        expect(retargeted.locationId).toBe(bin.id)
        const tally = await uiCommand('receiving.scan', () => scan('Scan item or bin', wedge(itemCode)))
        expect(tally.scans).toMatchObject([{ itemId: item.id, locationId: bin.id, quantity: '1' }])
        await page.getByLabel('Supplier delivery reference', { exact: true }).fill(`${tag}-receipt`)
        const receipt = await uiCommand('receiving.post', () => page.getByRole('button', { name: 'Post receipt into bins', exact: true }).click())
        expect(receipt.lines).toMatchObject([{ itemId: item.id, locationId: bin.id, quantity: '1' }])
        const position = (await state()).stockPositions.filter((row: any) => row.itemId === item.id && row.quantity !== '0')
        expect(position).toMatchObject([{ locationId: bin.id, quantity: '1', status: 'sellable' }])

        const order = await command('order.create', { customerId: customer.id, warehouse, lines: [{ itemId: item.id, quantity: '1', price: '4' }] })
        const carrier = await command('carrier.save', { name: `${tag} pickup`, warehouse, dock: `Dock ${width}`, cutoff: '23:59', timeZone: 'America/Chicago' })
        await command('order.carrier', { orderId: order.id, carrierId: carrier.id })
        const wave = await command('wave.release', { carrierId: carrier.id, orderIds: [order.id] })
        await page.goto(`${origin}/app#floor/pick`)
        await page.reload()
        await page.getByRole('row').filter({ hasText: `Wave ${wave.number} · Dock ${width}` }).getByRole('button', { name: 'Open pick list' }).click()
        await scan('Scan bin label', wedge(otherCode))
        await expect(page.getByRole('alert')).toContainText('Wrong bin')
        await expect(page.getByRole('textbox', { name: 'Scan item', exact: true })).toHaveCount(0)
        await scan('Scan bin label', wedge(binCode))
        const picked = await uiCommand('pick.scan', () => scan('Scan item', wedge(itemCode)))
        expect(picked.status).toBe('picked')
        expect(picked.lines).toMatchObject([{ itemId: item.id, locationId: bin.id, picked: '1', status: 'picked' }])
        await expect(page.getByRole('status').filter({ hasText: 'Pack them at the pack station' })).toContainText('Picked 1 order')
      } finally {
        await context.close()
      }
    })
  }
})
