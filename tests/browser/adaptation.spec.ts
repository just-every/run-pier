import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { ownerEntry } from './session'
// @ts-expect-error This helper reads the real PDF returned by the Worker.
import { pdfText } from '../api/pdf-text.mjs'

test('a fresh checkout applies setup branding and runs the wholesale bakery example', async ({ page, context }) => {
  const answers = process.env.PIER_SETUP_ANSWERS
  const branding = JSON.parse(await readFile('src/branding.json', 'utf8'))
  const { APP_NAME: name = branding.name, PRIMARY_COLOR: accent = branding.primaryColor } =
    answers ? JSON.parse(await readFile(answers, 'utf8')) : {}
  const rgb = accent.match(/[\da-f]{2}/gi).map((hex: string) => parseInt(hex, 16))
  const origin = await ownerEntry(page)
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(origin + '/api/pier/commands', {
      headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload },
    })
    expect(response.ok(), type).toBe(true)
    return (await response.json()).result
  }
  const state = async () => (await context.request.get(origin + '/api/pier/state')).json()
  const panel = (name: string) => page.locator('section.panel').filter({ has: page.getByRole('heading', { name, exact: true }) })

  expect((await state()).items).toEqual([])
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(origin)
    await expect(page.locator('[data-rer-name]')).toHaveText(name)
    const signIn = page.getByRole('link', { name: 'Sign in', exact: true })
    await expect(signIn).toHaveCSS('--lobby-accent', accent)
    // The private entry has already admitted this browser to local sign-in.
    await signIn.click()
    await expect(page.locator('[data-rer-name]')).toHaveText(name)
    await expect(page.getByRole('link', { name: /^Sign in as / }).first()).toHaveCSS('background-color', `rgb(${rgb.join(', ')})`)
    await page.goto(origin + '/app')
    await expect(page).toHaveTitle(`${name} Dev`)
    await expect(page.locator('.wordmark')).toHaveText(name)
    const newOrder = page.getByRole('link', { name: 'New sales order', exact: true })
    await expect(newOrder).toHaveCSS('background-color', `rgb(${rgb.join(', ')})`, { timeout: 30_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  }

  await page.goto(origin + '/app#stock')
  await page.getByText('Bulk import or edit catalogue CSV', { exact: true }).click()
  await page.getByLabel('Catalogue CSV file', { exact: true }).setInputFiles('examples/kettle-and-crumb/catalogue.csv')
  await page.getByRole('button', { name: 'Preview catalogue changes', exact: true }).click()
  await expect(page.getByText('2 items · 0 errors.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Approve and apply catalogue changes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Catalogue changes applied' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Search product, barcode, SKU or category', exact: true }).fill('same-day')
  await expect(page.locator('.stock-table tbody tr')).toHaveCount(1)
  await expect(page.locator('.stock-table tbody')).toContainText('Same-day bake')
  const item = (await state()).items.find((row: { sku: string }) => row.sku === 'KC-CROISSANT-ALMOND')
  const native = await (await context.request.get(origin + '/api/pier/native-export')).json()
  expect(native.files.find((file: { kind: string }) => file.kind === 'items').csv).toContain('""category"":""Same-day bake""')

  const bakehouse = 'Morningside Bakehouse'
  const cafeBin = await command('location.save', { name: 'Café dispatch', warehouse: bakehouse, kind: 'bin' })
  const retailBin = await command('location.save', { name: 'Retail reserve', warehouse: 'Penrose retail stockroom', kind: 'bin' })
  const customer = await command('party.save', { name: 'Fern & Tui Café', kind: 'customer' })
  const supplier = await command('party.save', { name: 'Bakery production', kind: 'supplier' })
  for (const [bin, quantity] of [[cafeBin, '2'], [retailBin, '6']]) {
    let po = await command('po.draft', {
      supplierId: supplier.id, destinationWarehouse: bin.warehouse, promiseDate: '2026-12-07',
      reason: 'Reconcile the separate wholesale and retail bins',
      lines: [{ itemId: item.id, quantity, price: '1.5' }],
    })
    po = await command('po.approve', { poId: po.id, version: po.version })
    po = await command('po.commit', { poId: po.id, version: po.version })
    await command('receipt.create', {
      poId: po.id, supplierReference: bin.name,
      lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity, cost: '1.5' }],
    })
  }
  await command('business.save', { name: 'Kettle & Crumb', address: '12 Hearth Lane, Morningside, Auckland 1022, New Zealand' })

  await page.goto(origin + '/app#sales')
  await page.reload()
  await page.getByText('Warehouse routing rules', { exact: true }).click()
  const rule = panel('Prepare a warehouse routing rule')
  await rule.getByLabel('Routing order source', { exact: true }).selectOption('manual')
  await rule.getByLabel('Routing mode', { exact: true }).selectOption('fixed')
  await rule.getByLabel('Fixed routing warehouse', { exact: true }).selectOption(bakehouse)
  await rule.getByRole('button', { name: 'Save routing draft' }).click()
  await page.getByRole('button', { name: 'Dry-run last 30 days' }).click()
  await expect(page.getByText(/^Reviewed orders from /)).toBeVisible()
  await page.getByRole('button', { name: 'Activate reviewed rule' }).click()
  await expect(page.getByText('fixed · hold · Activated', { exact: true })).toBeVisible()

  const createOrder = panel('New sales order')
  await expect(createOrder.getByLabel('Order warehouse', { exact: true })).toHaveValue('')
  await createOrder.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  await createOrder.getByLabel('Item 1', { exact: true }).selectOption(item.id)
  await createOrder.getByLabel('Quantity (base units)', { exact: true }).fill('6')
  await createOrder.getByLabel('Ship-to country', { exact: true }).fill('NZ')
  await createOrder.getByRole('button', { name: 'Create and reserve available stock' }).click()
  await expect.poll(async () => (await state()).orders.length).toBe(1)
  const sales = await state()
  const [order] = sales.orders
  expect(order.warehouse).toBe(bakehouse)
  expect(order.lines[0]).toMatchObject({ reserved: '2', backorder: '4' })
  expect(sales.positions.find((row: { locationId: string }) => row.locationId === retailBin.id).available).toBe('6')

  await page.getByText('Business documents and templates', { exact: true }).click()
  await page.getByLabel('Business document kind', { exact: true }).selectOption('order-confirmation')
  await page.getByText('Edit this document and email template', { exact: true }).click()
  const template = panel('Template · Sales order confirmation')
  const wording = {
    title: 'Wholesale order confirmation',
    terms: 'Weekday café deliveries start at 06:00.',
    footer: 'Baked in Morningside.',
  }
  for (const [field, value] of Object.entries(wording)) {
    await template.getByLabel('Business document ' + field, { exact: true }).fill(value)
  }
  await template.getByLabel('Include company logo').uncheck()
  await template.getByRole('button', { name: 'Save new template version' }).click()
  await page.locator('details:not([open])').getByText('Edit this document and email template', { exact: true }).click()
  await expect(template.getByLabel('Business document title', { exact: true })).toHaveValue(wording.title)
  const generate = panel('Generate a retained business PDF')
  await generate.getByLabel('Business document source', { exact: true }).selectOption(order.id)
  const generated = page.waitForResponse(response =>
    response.url().endsWith('/api/pier/commands') && response.request().postDataJSON()?.type === 'print.generate',
  )
  await generate.getByRole('button', { name: 'Generate exact PDF' }).click()
  expect((await generated).ok()).toBe(true)
  const pdfLink = page.getByRole('link', { name: 'Open exact PDF', exact: true })
  await expect(pdfLink).toBeVisible()
  const pdf = await context.request.get(origin + await pdfLink.getAttribute('href'))
  expect(pdf.ok()).toBe(true)
  const extracted = await pdfText(await pdf.body())
  for (const value of ['Kettle & Crumb', ...Object.values(wording)]) expect(extracted).toContain(value)
})
