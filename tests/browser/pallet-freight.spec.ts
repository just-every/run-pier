import { expect, test, type Page } from '@playwright/test'
import { ownerEntry } from './session'
// @ts-expect-error Shared public-command setup with the Worker/D1 suite.
import { packedOrder } from '../api/shipping-fixtures.mjs'
// @ts-expect-error Shared public-command setup with the Worker/D1 suite.
import { basics, buy, receive } from '../api/harness.mjs'

async function assignPallets(page: Page) {
  await page.getByLabel('Number of pallets', { exact: true }).selectOption('2')
  await page.getByLabel('Pallet for carton 2 (2.5 lb)', { exact: true }).selectOption('2')
  for (const number of [1, 2]) {
    for (const [label, value] of [['weight (lb)', '45.5'], ['length (in)', '48'], ['width (in)', '40'], ['height (in)', '20']])
      await page.getByLabel(`Pallet ${number} ${label}`, { exact: true }).fill(value)
  }
}

test('SHIP-002: prepare pallet freight, print, and confirm pickup at 1440 and 390', async ({ page, context, browser }) => {
  const origin = await ownerEntry(page)
  const h = { command: async (type: string, payload: object) => {
    const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  } }
  const b = await basics(h)
  await receive(h, b, await buy(h, b, '4'), '4')
  let route = await h.command('routing.save', { source: 'manual', mode: 'fixed', shortage: 'hold', eligible: ['North'] })
  route = await h.command('routing.preview', { ruleId: route.id, version: route.version })
  await h.command('routing.activate', { ruleId: route.id, version: route.version })
  const desktop = await packedOrder(h, 2, { b })
  const mobile = await packedOrder(h, 2, desktop)
  const warehouse = await browser.newPage({ viewport: { width: 390, height: 960 } })
  try {
    await warehouse.goto(process.env.PIER_OPEN!.replace('as=owner', 'as=member'))
    await warehouse.waitForURL(url => url.pathname === '/app' && !url.hash.includes('rer-dev'))
    const session = await (await warehouse.request.get(`${origin}/auth/session`)).json()
    await h.command('role.set', { operatorId: session.operator.id, role: 'warehouse', permissions: { warehouses: ['North'], locationIds: [] } })
    const state = async () => (await context.request.get(`${origin}/api/pier/state`)).json()
    let shipments = 0
    for (const { width, order, pack } of [{ width: 1440, ...desktop }, { width: 390, ...mobile }]) {
      await page.setViewportSize({ width, height: 960 })
      if (width === 390) {
        await warehouse.goto(`${origin}/app#floor/shipping`)
        await warehouse.reload()
        await warehouse.getByLabel('Packed order', { exact: true }).selectOption(pack.id)
        await warehouse.getByText('Set up pallet freight', { exact: true }).click()
        await assignPallets(warehouse)
        await expect(warehouse.getByLabel('Carrier quote (USD)', { exact: true })).toHaveCount(0)
        await warehouse.getByRole('button', { name: 'Save pallet manifest', exact: true }).click()
        await expect(warehouse.getByText('Awaiting owner quote', { exact: true })).toBeVisible()
        expect(await warehouse.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      }
      await page.goto(`${origin}/app#floor/shipping`)
      if (width === 390) await page.reload()
      await page.getByLabel('Packed order', { exact: true }).selectOption(pack.id)
      if (width === 390) {
        await page.getByText('Record carrier quote', { exact: true }).click()
        await expect(page.getByLabel('Pallet for carton 2 (2.5 lb)', { exact: true })).toHaveValue('2')
      } else {
        await page.getByText('Set up pallet freight', { exact: true }).click()
        await assignPallets(page)
      }
      const pro = `HARB-${width}`
      for (const [label, value] of [
        ['Freight carrier', 'Harbor Freight Lines'], ['Carrier quote (USD)', '320.45'], ['Carrier SCAC', 'HARB'],
        ['PRO number', pro], ['Scheduled pickup date', '2026-12-07'],
        ['Ship from name and address', 'North Warehouse\n10 Dock Road\nOakland, CA 94607'],
        ['Ship to name and address', 'Workshop\n20 Market Street\nSan Francisco, CA 94104'],
        ['Commodity description', 'Brass bolts'], ['NMFC number', '117400'],
      ]) await page.getByLabel(label, { exact: true }).fill(value)
      await page.getByLabel('NMFC freight class', { exact: true }).selectOption('77.5')
      await page.getByRole('checkbox', { name: 'Liftgate', exact: true }).check()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      await page.getByRole('button', { name: 'Save pallet freight', exact: true }).click()
      const freight = page.locator('section.record').filter({ has: page.getByRole('heading', { name: new RegExp(`Pallet freight · ${order.reference}`) }) })
      await expect(freight).toContainText('Awaiting pickup')
      await expect(freight).toContainText(pro)
      await expect(freight).toContainText('$320.45')

      const link = freight.getByRole('link', { name: 'Open VICS bill of lading' })
      await expect(link).toBeVisible()
      const printed = context.waitForEvent('response', { predicate: response => response.url().endsWith(`/packs/${pack.id}/bill-of-lading.pdf`) })
      await link.click()
      expect((await printed).headers()['content-type']).toBe('application/pdf')
      expect((await state()).shipments).toHaveLength(shipments)

      if (width === 390) {
        await warehouse.reload()
        const ready = warehouse.locator('section.record').filter({ has: warehouse.getByRole('heading', { name: new RegExp(`Pallet freight · ${order.reference}`) }) })
        await expect(ready).toContainText(pro)
        await expect(ready).not.toContainText('$320.45')
        await expect(ready.getByRole('link', { name: 'Open VICS bill of lading' })).toHaveCount(0)
        await ready.getByRole('button', { name: 'Confirm carrier pickup', exact: true }).click()
        await expect(warehouse.getByRole('heading', { name: new RegExp(`Pallet freight · ${order.reference} Picked up`) })).toBeVisible()
        await page.reload()
      } else {
        await freight.getByRole('button', { name: 'Confirm carrier pickup', exact: true }).click()
      }
      const history = page.getByRole('heading', { name: 'Previous pallet freight' }).locator('..')
      await expect(history.getByRole('heading', { name: new RegExp(`Pallet freight · ${order.reference} Picked up`) })).toBeVisible()
      expect((await state()).shipments).toHaveLength(++shipments)
      await expect(history.getByText(pro, { exact: true })).toBeVisible()
    }
  } finally { await warehouse.close() }
})
