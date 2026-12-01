import { test, expect } from '@playwright/test'
import { ownerEntry } from './session'
// @ts-expect-error Shared public-command setup.
import { basics, buy, receive } from '../api/harness.mjs'

test('SHIP-001: external carton tracking is copyable after a partial dispatch and reload', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  const post = (data: object) => context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data })
  const command = async (type: string, payload: object) => {
    const body = await (await post({ commandId: crypto.randomUUID(), type, payload })).json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  }
  const h = { command }, b = await basics(h)
  await receive(h, b, await buy(h, b, '2'), '2')
  const order = await command('order.create', { customerId: b.customer.id, warehouse: 'North', lines: [{ itemId: b.item.id, quantity: '3' }] })
  const carrier = await command('carrier.save', { name: 'Parcel pickup', warehouse: 'North', dock: 'A', cutoff: '16:00', timeZone: 'America/Chicago' })
  const wave = await command('wave.release', { carrierId: carrier.id, orderIds: [order.id] })
  await command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: b.source.name, itemCode: b.item.barcode, quantity: '2' })
  const pack = { waveId: wave.id, orderId: order.id }
  for (const carton of [1, 2]) {
    if (carton > 1) await command('pack.carton', pack)
    await command('pack.scan', { ...pack, code: b.item.barcode })
    await command('pack.measure', { ...pack, carton, weight: '1', length: '8', width: '6', height: '4' })
  }
  await command('pack.close', pack)

  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto(`${origin}/app#floor/pack`)
  const tracking = [
    { carton: 1, carrier: 'USPS', code: '00001234' },
    { carton: 2, carrier: 'Local Parcel', code: 'XY-56' },
  ]
  const cartonForm = (carton: number) => page.locator('section').filter({ has: page.getByRole('heading', { name: `External tracking for carton ${carton}`, exact: true }) }).last()
  const replyFor = (type: string) => page.waitForResponse(response => response.url().endsWith('/api/pier/commands') && response.request().postDataJSON()?.type === type)
  for (const entry of tracking) {
    const form = cartonForm(entry.carton)
    await form.getByLabel('Carrier', { exact: true }).fill(entry.carrier)
    await form.getByLabel('Tracking number', { exact: true }).fill(entry.code)
    const reply = replyFor('pack.tracking')
    await form.getByRole('button', { name: 'Save tracking', exact: true }).click()
    expect((await (await reply).json()).ok).toBe(true)
  }
  await expect(cartonForm(2)).toContainText('Clear both fields')
  await expect(page.getByRole('button', { name: 'Copy tracking notice' })).toHaveCount(0)
  await page.reload()
  for (const entry of tracking) {
    await expect(cartonForm(entry.carton).getByLabel('Carrier', { exact: true })).toHaveValue(entry.carrier)
    await expect(cartonForm(entry.carton).getByLabel('Tracking number', { exact: true })).toHaveValue(entry.code)
  }

  await page.getByLabel('Shipment reference', { exact: true }).fill('External handoff')
  const reply = replyFor('pack.dispatch')
  await page.getByRole('button', { name: 'Dispatch packed cartons', exact: true }).click()
  const response = await reply
  const dispatched = await response.json()
  expect(dispatched.ok).toBe(true)
  const retry = await (await post(response.request().postDataJSON())).json()
  expect(retry.result).toEqual(dispatched.result)

  const expectCopiedNotice = async () => {
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await page.getByRole('button', { name: 'Copy tracking notice', exact: true }).click()
    await expect(page.getByText('Tracking notice copied.', { exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(order.reference)
    const notice = await page.evaluate(() => navigator.clipboard.readText())
    expect(notice).toContain(`A shipment for order ${order.reference} has been dispatched.`)
    for (const entry of tracking) expect(notice).toContain(`Carton ${entry.carton} · ${entry.carrier} · ${entry.code}`)
  }
  await page.reload()
  await expectCopiedNotice()

  await page.getByRole('link', { name: 'External handoff', exact: true }).click()
  await page.reload()
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const cartons = page.getByRole('list', { name: 'Carton tracking' })
    await expect(cartons.getByRole('listitem')).toHaveText(tracking.map(row => `Carton ${row.carton} · ${row.carrier} · ${row.code}`))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    await expectCopiedNotice()
  }
  const state = await (await context.request.get(`${origin}/api/pier/state`)).json()
  expect(state.shipments).toHaveLength(1)
  expect(state.orders.find((row: any) => row.id === order.id).lines[0]).toMatchObject({ dispatched: '2', backorder: '1' })
  expect(state.movements.filter((row: any) => row.documentId === dispatched.result.shipmentId).map((row: any) => row.quantity)).toEqual(['-2000000'])
})
