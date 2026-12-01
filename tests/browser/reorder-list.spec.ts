import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { ownerEntry } from './session'

test('BUY-001: buyers see the reorder deadline move after an early PO at 1440 and 390', async ({ page, context }) => {
 const origin = await ownerEntry(page)
 const command = async (type: string, payload: object) => {
  const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
  const body = await response.json(); expect(body.ok, JSON.stringify(body)).toBe(true); return body.result
 }
 const supplier = await command('party.save', { name: 'Deadline supplier', kind: 'supplier' })
 const alternateSupplier = await command('party.save', { name: 'Alternate deadline supplier', kind: 'supplier' })
 const customer = await command('party.save', { name: 'Deadline customer', kind: 'customer' })
 const warehouse = 'Deadline warehouse'
 const bin = await command('location.save', { name: 'Deadline bin', warehouse, kind: 'bin' })
 await command('location.save', { name: 'Secondary deadline bin', warehouse: 'Secondary deadline warehouse', kind: 'bin' })
 const item = await command('item.save', { sku: 'DEADLINE-1', name: 'Desk lamp', unit: 'each', packSize: '1' })
 await command('supplierItem.save', { itemId: item.id, supplierId: supplier.id, code: item.sku, packSize: '1', minimum: '0', price: '2', leadDays: 3 })
 await command('supplierItem.save', { itemId: item.id, supplierId: alternateSupplier.id, code: item.sku, packSize: '1', minimum: '0', price: '2', leadDays: 5 })
 const today = new Date()
 const date = (offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset))
 const purchase = async (quantity: string, offset: number) => {
  const po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: warehouse, promiseDate: date(offset).toISOString().slice(0, 10), reason: 'Review order deadline', lines: [{ itemId: item.id, quantity, price: '2' }] })
  await command('po.approve', { poId: po.id, version: po.version })
  return command('po.commit', { poId: po.id, version: po.version })
 }
 const opening = await purchase('40', 0)
 await command('receipt.create', { poId: opening.id, supplierReference: 'Opening stock', lines: [{ poLineId: opening.lines[0].id, locationId: bin.id, quantity: '40', cost: '2' }] })
 const sale = await command('order.create', { customerId: customer.id, warehouse, lines: [{ itemId: item.id, quantity: '30', price: '5' }] })
 await command('dispatch.create', { orderId: sale.id, shipmentReference: 'Observed demand', lines: [{ orderLineId: sale.lines[0].id, quantity: '30' }] })
 await command('replenishment.save', { itemId: item.id, warehouse, version: 0, supplierId: supplier.id, method: 'fixed', safetyStock: '4', reorderPoint: '20', reorderQuantity: '20' })

 const orderBy = (offset: number) => `Order by ${date(offset).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })}`
 const checkDeadline = async (offset: number, leadDays = 3, safetyStock = 4) => {
  for (const width of [1440, 390]) {
   await page.setViewportSize({ width, height: 1000 })
   await page.goto(`${origin}/app#purchasing`); await page.reload()
   const row = page.getByRole('row').filter({ hasText: item.sku })
    .filter({ has: page.getByText(warehouse, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: 'Review policy', exact: true }) })
   await expect(row.getByText(orderBy(offset), { exact: true })).toBeVisible()
   await row.getByRole('button', { name: 'Review policy', exact: true }).click()
   await expect(page.getByText(`${orderBy(offset)}. This allows for the ${leadDays}-day supplier lead time before projected stock falls below the safety stock of ${safetyStock} each.`, { exact: true })).toBeVisible()
  }
 }
 await checkDeadline(3)
 await purchase('4', 5)
 await checkDeadline(7)

 const policy = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save buyer policy', exact: true }) })
 const safetyStock = policy.getByLabel('Safety stock (each)', { exact: true })
 await safetyStock.fill('5')
 await policy.getByLabel('Replenishment supplier', { exact: true }).selectOption(alternateSupplier.id)
 await expect(policy.getByLabel('Lead time (days)', { exact: true })).toHaveValue('5')
 await expect(safetyStock).toHaveValue('5')
 await policy.getByRole('button', { name: 'Save buyer policy', exact: true }).click()
 await expect(page.getByText(orderBy(4), { exact: true })).toBeVisible()
 await checkDeadline(4, 5, 5)
})

test('BUY-005: buyer selects suppliers and quantities, saves SKU defaults, changes planning scope and reads matching reports at 1440 and 390', async ({ page, context }) => {
 test.setTimeout(360_000)
 const origin = process.env.PIER_BOOTSTRAP ? process.env.PIER_BASE_URL! : await ownerEntry(page)
 if (process.env.PIER_BOOTSTRAP) {
  expect((await context.request.post(`${origin}/auth/bootstrap`, { headers: { origin }, data: { token: process.env.PIER_BOOTSTRAP, displayName: 'Owner' }, maxRedirects: 0 })).status()).toBe(303)
  await page.goto(`${origin}/app`)
  if (new URL(page.url()).pathname === '/setup') { await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Finish setup', exact: true }).click(); await page.waitForURL(url => url.pathname === '/app') }
 }
 const command = async (type: string, payload: object) => {
  const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } }); const body = await response.json(); expect(body.ok, JSON.stringify(body)).toBe(true); return body.result
 }
 let channelSku = '', channelNumber = 0
 const edge = createServer(async (request, response) => {
  response.setHeader('content-type', ['application', 'json'].join('/'))
  if (request.method === 'PUT') { let body = ''; for await (const chunk of request) body += chunk; response.end(JSON.stringify({ id: 1, ...JSON.parse(body) })); return }
  const path = new URL(request.url!, 'http://localhost').pathname
  response.end(JSON.stringify(path.endsWith('/products') ? [{ id: 1, name: 'Native channel demand', type: 'simple', sku: channelSku }] : [{ id: channelNumber, number: `synthetic-pier-${channelNumber}`, status: 'processing', currency: 'USD', billing: { first_name: 'Buyer', last_name: '' }, refunds: [], line_items: [{ id: 1, sku: channelSku, quantity: 3, price: 1 }] }]))
 })
 await new Promise<void>(resolve => edge.listen(0, '127.0.0.1', resolve))
 const edgePort = (edge.address() as { port: number }).port
 try {
 const shots = process.env.PIER_SCREENSHOTS
 if (shots) await mkdir(shots, { recursive: true })
 for (const width of [1440, 390]) {
  const supplier = await command('party.save', { name: `Harbor supply ${width}`, kind: 'supplier' }), alternate = await command('party.save', { name: `Alternate supply ${width}`, kind: 'supplier' })
  const eastName = `East ${width}`, westName = `West ${width}`
  const east = await command('location.save', { name: `East rack ${width}`, warehouse: eastName, kind: 'bin' }), west = await command('location.save', { name: `West rack ${width}`, warehouse: westName, kind: 'bin' })
  const a = await command('item.save', { sku: `PLAN-A-${width}`, name: `Blue mugs ${width}`, unit: 'each', packSize: '1' }), e = await command('item.save', { sku: `PLAN-E-${width}`, name: `Tea cups ${width}`, unit: 'each', packSize: '1' })
  const b = await command('item.save', { sku: `PLAN-B-${width}`, name: `West mugs ${width}`, unit: 'each', packSize: '1' }), c = await command('item.save', { sku: `PLAN-C-${width}`, name: `East cups ${width}`, unit: 'each', packSize: '1' })
  const westSupplier = await command('party.save', { name: `S2 supply ${width}`, kind: 'supplier' })
  const purchase = async (item: any, quantity: string, location: any, received = quantity) => {
   let po = await command('po.draft', { supplierId: supplier.id, destinationWarehouse: location.warehouse, promiseDate: '2026-11-01', reason: 'Browser planning fixture', lines: [{ itemId: item.id, quantity, price: '1' }] }); await command('po.approve', { poId: po.id, version: po.version }); po = await command('po.commit', { poId: po.id, version: po.version })
   if (received !== '0') await command('receipt.create', { poId: po.id, supplierReference: `DEL-${item.sku}-${location.name}`, lines: [{ poLineId: po.lines[0].id, locationId: location.id, quantity: received, cost: '1' }] })
   return po
  }
  await purchase(a, '8', east); await purchase(a, '6', east, '0'); await purchase(e, '2', east); await purchase(e, '40', west)
  const bp = await purchase(b, '30', west, '25')
  const customer = await command('party.save', { name: `West buyer ${width}`, kind: 'customer' })
  await command('order.create', { customerId: customer.id, warehouse: westName, lines: [{ itemId: b.id, quantity: '32', price: '2' }] })
  await command('receipt.create', { poId: bp.id, supplierReference: `B later five ${width}`, lines: [{ poLineId: bp.lines[0].id, locationId: west.id, quantity: '5', cost: '1' }] })
  await purchase(c, '4', east)
  await command('supplierItem.save', { itemId: b.id, supplierId: westSupplier.id, code: b.sku, packSize: '6', minimum: '0', price: '1', leadDays: 7 })
  await command('supplierItem.save', { itemId: c.id, supplierId: supplier.id, code: c.sku, packSize: '1', minimum: '10', price: '1', leadDays: 7, reorderQuantity: '3' })
  await command('replenishment.save', { itemId: b.id, warehouse: westName, version: 0, supplierId: westSupplier.id, method: 'upTo', safetyStock: '0', reorderPoint: '10', maximum: '60' })
  await command('replenishment.save', { itemId: c.id, warehouse: eastName, version: 0, supplierId: supplier.id, method: 'fixed', safetyStock: '0', reorderPoint: '5', reorderQuantity: '8' })
  for (const [item, source, pack, minimum] of [[a, supplier, '12', '24'], [a, alternate, '10', '0'], [e, supplier, '1', '0']] as const) await command('supplierItem.save', { itemId: item.id, supplierId: source.id, code: `${item.sku}-${pack}`, packSize: pack, minimum, price: '1', leadDays: 7, ...(source.id === alternate.id ? { minimumValue: '900' } : {}) })
  for (const [item, point, quantity] of [[a, '20', '40'], [e, '5', '10']] as const) await command('replenishment.save', { itemId: item.id, warehouse: eastName, version: 0, supplierId: supplier.id, method: 'fixed', safetyStock: '0', reorderPoint: point, reorderQuantity: quantity })
  const state = await (await context.request.get(`${origin}/api/pier/state`)).json()
  await command('replenishment.configure', { version: state.replenishmentSettings[0]?.version ?? 0, mode: 'location', warehouses: [eastName, westName], destinationWarehouse: eastName })
  await page.setViewportSize({ width, height: 1000 }); await page.goto(`${origin}/app#purchasing`); await page.reload(); await page.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByRole('row').filter({ hasText: `Alternate supply ${width}` }).filter({ hasText: `Blue mugs ${width}` }).getByRole('button', { name: 'Edit terms', exact: true }).click()
  const termsEditor = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Revise supplier-item terms', exact: true }) }).last()
  await termsEditor.getByLabel('Supplier minimum order value (USD, optional)', { exact: true }).fill('1000')
  if (shots) await termsEditor.screenshot({ path: join(shots, `${width}-reorder-supplier-terms.png`) })
  const termsSaved = page.waitForResponse(response => response.url() === `${origin}/api/pier/commands` && response.request().postDataJSON()?.type === 'supplierItem.save')
  await termsEditor.getByRole('button', { name: 'Save', exact: true }).click()
  await termsSaved
  await page.locator('main[aria-busy="false"]').waitFor()
  const batch = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Reorder list and purchase batch', exact: true }) }).last()
  const aLabel = `Blue mugs ${width} · PLAN-A-${width}`, eLabel = `Tea cups ${width} · PLAN-E-${width}`
  const bLabel = `West mugs ${width} · PLAN-B-${width}`, cLabel = `East cups ${width} · PLAN-C-${width}`
  await expect(batch.getByLabel(`Purchase quantity for ${aLabel} at ${eastName}`, { exact: true })).toHaveValue('48')
  await batch.getByLabel(`Select ${aLabel} at ${eastName}`, { exact: true }).check()
  await batch.getByLabel(`Supplier for ${aLabel} at ${eastName}`, { exact: true }).selectOption(alternate.id)
  await expect(batch.getByLabel(`Purchase quantity for ${aLabel} at ${eastName}`, { exact: true })).toHaveValue('50')
  await batch.getByText(`Calculation for ${aLabel}`, { exact: true }).click()
  await batch.getByLabel(`Purchase quantity for ${aLabel} at ${eastName}`, { exact: true }).fill('60')
  await batch.getByLabel(`Select ${eLabel} at ${eastName}`, { exact: true }).check()
  await expect(batch.getByLabel(`Purchase quantity for ${bLabel} at ${westName}`, { exact: true })).toHaveValue('66')
  await batch.getByLabel(`Select ${bLabel} at ${westName}`, { exact: true }).check()
  await batch.getByLabel(`Select ${cLabel} at ${eastName}`, { exact: true }).check()
  if (shots) await batch.screenshot({ path: join(shots, `${width}-reorder-batch.png`) })
  await batch.getByRole('button', { name: 'Create selected purchase drafts', exact: true }).click()
  await expect(batch.getByLabel(`Purchase quantity for ${aLabel} at ${eastName}`, { exact: true })).toHaveValue('0')
  const after = await (await context.request.get(`${origin}/api/pier/state`)).json(), draft = after.purchaseOrders.find((p: any) => p.status === 'draft' && p.supplierId === alternate.id)
  expect(draft.lines[0].quantity).toBe('60'); expect(draft.minimumOrderValueUnmet).toBe(true)
  await page.getByRole('row').filter({ hasText: draft.reference }).getByRole('button', { name: 'Review', exact: true }).click()
  const review = page.locator(`#document-${draft.id}`)
  await expect(review).toContainText('Supplier minimum order value of 1000 USD is unmet')
  if (shots) await review.screenshot({ path: join(shots, `${width}-reorder-draft.png`) })
  const westDraft = after.purchaseOrders.find((p: any) => p.status === 'draft' && p.supplierId === westSupplier.id)
  expect(westDraft.destinationWarehouse).toBe(westName); expect(westDraft.lines[0].quantity).toBe('66')
  await page.getByRole('row').filter({ hasText: westDraft.reference }).getByRole('button', { name: 'Review', exact: true }).click()
  const preserved = [[aLabel, supplier.id, draft.reference, '60'], [cLabel, supplier.id, after.purchaseOrders.find((p: any) => p.status === 'draft' && p.supplierId === supplier.id).reference, '10'], [eLabel, supplier.id, after.purchaseOrders.find((p: any) => p.status === 'draft' && p.supplierId === supplier.id).reference, '13']]
  for (const [name, supplierId, reference, quantity] of preserved) {
   await expect(batch.getByLabel(`Supplier for ${name} at ${eastName}`, { exact: true })).toHaveValue(supplierId)
   await expect(batch.getByLabel(`Purchase quantity for ${name} at ${eastName}`, { exact: true })).toHaveValue('0')
   const details = batch.getByRole('row').filter({ hasText: name }).locator('details')
   if (!await details.evaluate(element => (element as HTMLDetailsElement).open)) await details.locator('summary').click()
   await expect(details).toContainText(`${reference}: ${quantity} covered.`)
  }
  await batch.getByText(`Calculation for ${bLabel}`, { exact: true }).click()
  await expect(batch.getByRole('row').filter({ hasText: bLabel })).toContainText(`${westDraft.reference}: 66 covered.`)
  const rowSnapshot = async () => Promise.all(preserved.map(async ([name]) => {
   const row = batch.getByRole('row').filter({ hasText: name })
   return { name, supplier: await row.locator('select').inputValue(), suggestion: await row.locator('input[inputmode="decimal"]').inputValue(), calculation: await row.locator('details').innerText() }
  }))
  const beforeRows = await rowSnapshot()
  const beforeDelete = await (await context.request.get(`${origin}/api/pier/export`)).json()
  if (shots) await batch.screenshot({ path: join(shots, `${width}-reorder-before-delete.png`) })
  const deletion = page.waitForResponse(response => response.url() === `${origin}/api/pier/commands` && response.request().postDataJSON()?.type === 'po.delete')
  await page.locator(`#document-${westDraft.id}`).getByRole('button', { name: 'Delete uncommitted draft', exact: true }).click()
  expect((await (await deletion).json()).ok).toBe(true)
  await page.reload()
  await expect(batch.getByLabel(`Purchase quantity for ${bLabel} at ${westName}`, { exact: true })).toHaveValue('66')
  await expect(page.locator(`#document-${westDraft.id}`)).toHaveCount(0)
  for (const [name] of preserved) await batch.getByText(`Calculation for ${name}`, { exact: true }).click()
  expect(await rowSnapshot()).toEqual(beforeRows)
  await batch.getByText(`Calculation for ${bLabel}`, { exact: true }).click()
  await expect(batch.getByRole('row').filter({ hasText: bLabel })).not.toContainText(`${westDraft.reference}:`)
  const afterDelete = await (await context.request.get(`${origin}/api/pier/export`)).json()
  expect(afterDelete.purchaseOrders).toEqual(beforeDelete.purchaseOrders.filter((p: any) => p.id !== westDraft.id))
  expect(afterDelete.movements).toEqual(beforeDelete.movements)
  if (shots) await batch.screenshot({ path: join(shots, `${width}-reorder-after-delete.png`) })
  channelSku = e.sku; channelNumber = width
  const channel = await command('channel.save', { name: `Demand ${width}`, provider: 'woocommerce', baseUrl: `http://127.0.0.1:${edgePort}`, warehouse: eastName, credentials: { consumerKey: 'synthetic-pier-1', consumerSecret: 'synthetic-pier-2' } })
  await page.reload()
  // Save a reusable default from the existing policy editor.
  const demand = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Demand and replenishment', exact: true }) }).last()
  await demand.getByRole('row').filter({ hasText: eLabel }).filter({ hasText: eastName }).getByRole('button', { name: 'Review policy', exact: true }).click()
  const history = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Observed demand', exact: true }) })
  await expect(history).toContainText('Native shipped: 0; channel ordered: 3')
  await expect(history.getByRole('link', { name: `Channel order synthetic-pier-${width}`, exact: true }).first()).toBeVisible()
  if (shots) await history.screenshot({ path: join(shots, `${width}-native-demand.png`) })
  const policy = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Replenishment policy', exact: true }) }).last()
  await policy.getByLabel('Save as SKU default for locations without overrides', { exact: true }).check()
  if (shots) await policy.screenshot({ path: join(shots, `${width}-reorder-default.png`) })
  await policy.getByRole('button', { name: 'Save buyer policy', exact: true }).click()
  await expect.poll(async () => (await (await context.request.get(`${origin}/api/pier/state`)).json()).replenishmentPolicies.filter((p: any) => p.itemId === e.id && p.scope === 'sku').length).toBe(1)
  const scope = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Reorder planning scope', exact: true }) }).last()
  await scope.getByLabel('Replenishment scope', { exact: true }).selectOption('company')
  await scope.getByRole('button', { name: 'Save planning scope', exact: true }).click()
  await expect(batch.getByLabel(`Select ${eLabel} at ${eastName}`, { exact: true })).toHaveCount(0)
  if (shots) await scope.screenshot({ path: join(shots, `${width}-reorder-scope.png`) })
  await page.goto(`${origin}/app#reports`); await page.reload()
  const report = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Current low-stock report', exact: true }) }).last()
  await expect(report).toContainText(a.sku); await expect(report).not.toContainText(e.sku)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  if (shots) await report.screenshot({ path: join(shots, `${width}-reorder-report.png`) })
  await command('channel.save', { ...channel, enabled: false })
  await command('item.save', { ...a, archived: true }); await command('item.save', { ...e, archived: true })
  await command('item.save', { ...b, archived: true }); await command('item.save', { ...c, archived: true })
 }
 } finally { await new Promise<void>((resolve, reject) => edge.close(error => error ? reject(error) : resolve())) }
})
