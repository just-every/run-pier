import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { ownerEntry } from './session'

test('owners record external EDI sends and see deadline and retailer evidence at 390 and 1440', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  async function command(type: string, payload: object) {
    const response = await context.request.post(`${origin}/api/pier/commands`, {
      headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload },
    })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  }
  async function documents() {
    const response = await context.request.get(`${origin}/api/pier/state`)
    expect(response.ok()).toBe(true)
    return (await response.json()).ediDocuments
  }
  async function submit(type: string, button: string) {
    const pending = page.waitForResponse(response => response.url().endsWith('/api/pier/commands') && response.request().postDataJSON()?.type === type)
    await page.getByRole('button', { name: button, exact: true }).click()
    const body = await (await pending).json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false')
  }

  const item = await command('item.save', { sku: 'MUG-BLUE', name: 'Blue mug', unit: 'each', barcode: '036000291452', packSize: '1' })
  const bin = await command('location.save', { name: 'A14', warehouse: 'West', kind: 'bin', barcode: 'BIN-A14' })
  const customer = await command('party.save', { name: 'EDI retailer', kind: 'customer' })
  const supplier = await command('party.save', { name: 'EDI supplier', kind: 'supplier' })
  let po = await command('po.draft', { supplierId: supplier.id, promiseDate: new Date().toISOString().slice(0, 10), reason: 'Stock for EDI browser test', lines: [{ itemId: item.id, quantity: '4', price: '1' }] })
  await command('po.approve', { poId: po.id, version: po.version })
  po = await command('po.commit', { poId: po.id, version: po.version })
  await command('receipt.create', { poId: po.id, supplierReference: 'EDI-STOCK', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity: '4', cost: '1' }] })
  const partner = await command('edi.partner.save', { name: customer.name, customerId: customer.id, warehouse: 'West', senderId: 'PIER', receiverId: 'RETAILER', gs1Prefix: '0614141', ackMinutes: 60, asnBeforeArrivalMinutes: 1, invoiceMinutes: 60, transport: 'pending' })
  await command('edi.mapping.save', { partnerId: partner.id, buyerCode: 'MUG-BLUE', itemId: item.id, unit: 'EA', packQuantity: '1' })
  const x12 = await readFile('tests/fixtures/edi/850-synthetic.x12', 'utf8')
  const incoming = await command('edi.receive', { partnerId: partner.id, x12 })
  const ack = await command('edi.acknowledge', { ediOrderId: incoming.id, version: incoming.version, lines: incoming.lines.map((line: { id: string; quantity: string }, i: number) => ({ lineId: line.id, decision: i ? 'reject' : 'accept', quantity: i ? '0' : line.quantity, reason: 'Item unavailable' })) })
  const orderId = ack.orderId
  const carrier = await command('carrier.save', { name: 'EDI carrier', warehouse: 'West', dock: 'Dock A', cutoff: '23:59', timeZone: 'America/Chicago' })
  await command('order.carrier', { orderId, carrierId: carrier.id })
  const wave = await command('wave.release', { carrierId: carrier.id, orderIds: [orderId] })
  const line = wave.lines[0]
  await command('pick.scan', { waveId: wave.id, lineId: line.id, binCode: 'BIN-A14', itemCode: item.barcode, quantity: line.quantity })
  for (let i = 0; i < Number(line.quantity); i++) await command('pack.scan', { waveId: wave.id, orderId, code: item.barcode })
  await command('pack.measure', { waveId: wave.id, orderId, carton: 1, weight: '3', length: '12', width: '10', height: '8' })
  const pack = await command('pack.close', { waveId: wave.id, orderId })
  const asn = await command('edi.asn.prepare', { ediOrderId: incoming.id, packId: pack.id, pickupAt: new Date(Date.now() - 60_000).toISOString(), arrivalAt: new Date(Date.now() + 3_600_000).toISOString(), shipmentReference: 'EDI-SHIP' })

  await page.goto(`${origin}/app#edi`)
  for (const [doc, width, deadline] of [[ack, 390, 'On time'], [asn, 1440, 'Sent late']] as const) {
    await page.setViewportSize({ width, height: 1000 })
    const open = page.getByRole('button', { name: `Open ${doc.kind}`, exact: true })
    const row = page.getByRole('row').filter({ has: open })
    await open.click()
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download X12' }).click()])
    expect(await readFile(await download.path(), 'utf8')).toBe(doc.x12)
    expect((await documents()).find((entry: { id: string }) => entry.id === doc.id)).toMatchObject({ status: 'prepared', sentAt: null })
    const receipt = `PORTAL-${doc.kind}-UI`
    await page.getByLabel('Actual transmission time').fill(doc.createdAt)
    await page.getByLabel('Transmission receipt reference').fill(receipt)
    await submit('edi.send.record', 'Record external send')
    await expect(row).toContainText(deadline)
    await expect(row).toContainText('Sent outside Pier')
    await expect(row).toContainText('Awaiting 997')
    await expect(page.getByText(receipt, { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Record external send', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  }

  const original = await readFile('tests/fixtures/edi/997-rejected.x12', 'utf8')
  const response = original.replace('AK1*PR*103', `AK1*SH*${asn.groupControl}`).replace('AK2*855*000000103', `AK2*856*${asn.transactionControl}`)
  await page.getByText('Receive retailer 997 response', { exact: true }).click()
  for (let i = 0; i < 2; i++) {
    await page.getByLabel('Acknowledging retailer').selectOption(partner.id)
    await page.getByLabel('X12 997 interchange').fill(response)
    await submit('edi.997.receive', 'Match retailer 997')
  }
  const asnRow = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Open 856', exact: true }) })
  await expect(asnRow).toContainText('Rejected (R)')
  await expect(asnRow).toContainText('Sent late')
  expect((await documents()).filter((entry: { sourceDocumentId?: string }) => entry.sourceDocumentId === asn.id)).toHaveLength(1)
})
