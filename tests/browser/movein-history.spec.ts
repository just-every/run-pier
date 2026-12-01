import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ownerEntry } from './session'

const directory = new URL('../fixtures/movein/cin7-core/', import.meta.url)
const csv = (name: string) => readFile(new URL(name, directory), 'utf8')

test('owners preview and approve Cin7 sales history and see net demand at 1440 and 390', async ({ page, context }) => {
  const origin = await ownerEntry(page)
  const command = async (type: string, payload: object) => {
    const response = await context.request.post(`${origin}/api/pier/commands`, { headers: { origin }, data: { commandId: crypto.randomUUID(), type, payload } })
    const body = await response.json()
    expect(body.ok, JSON.stringify(body)).toBe(true)
    return body.result
  }
  const state = async () => (await context.request.get(`${origin}/api/pier/state`)).json()
  const namespace = 'cin7-core'
  const mapping = JSON.parse(await csv('mapping.json'))
  const files = await Promise.all(mapping.map(async (file: { name: string }) => ({ ...file, csv: await csv(file.name) })))
  let opening = await command('import.stage', { provider: 'cin7-core', namespace, sourceVersion: 'Synthetic opening', exportedAt: new Date().toISOString(), cutoffTimezone: 'UTC', mappingRevision: '1', currency: 'USD', files })
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) opening = await command('import.review', { batchId: opening.id, version: opening.version, stage, reason: 'Reviewed synthetic opening mappings and controls.' })
  await command('import.commit', { batchId: opening.id, version: opening.version })
  const before = await state()
  const sales = (await csv('shipped-sales.csv')).trim().split('\n')
  const credits = (await csv('sales-credits.csv')).trim().split('\n')
  const recent = new Date(Date.now() - 172_800_000).toISOString().slice(0, 10)
  let total = 0

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${origin}/app#imports`)
    const form = page.getByRole('heading', { name: 'Move from your inventory system' }).locator('..')
    await form.getByLabel('Exports and check file').setInputFiles([
      { name: 'shipped-sales.csv', mimeType: 'text/csv', buffer: Buffer.from([sales[0], sales[1].replace('S1,', `S-${width},`).replace('2026-10-02', recent), sales[9].replace('S-unknown,', `S-unknown-${width},`).replace('2026-10-05', recent)].join('\n')) },
      { name: 'sales-credits.csv', mimeType: 'text/csv', buffer: Buffer.from([credits[0], credits[1].replace('C1,S1,', `C-${width},S-${width},`).replace('2026-10-08', recent)].join('\n')) },
    ])
    await expect(form.getByLabel('shipped-sales.csv export content')).toHaveValue('shippedSales')
    await expect(form.getByLabel('sales-credits.csv export content')).toHaveValue('salesCredits')
    await form.getByRole('button', { name: 'Preview move-in without changing stock' }).click()
    const batch = page.locator('section.panel[id^="document-"]').filter({ hasText: `S-unknown-${width}` })
    const preview = batch.getByRole('region', { name: 'Cin7 Core sales history review' })
    await expect(preview).toContainText('2 ready for approval')
    const retained = preview.getByRole('row').filter({ hasText: `S-unknown-${width}` })
    await expect(retained).toContainText('has no matching move-in mapping')
    await retained.getByText('Inspect source row', { exact: true }).click()
    await expect(retained.getByText('UNKNOWN', { exact: true })).toBeVisible()
    await expect(preview.getByRole('row').filter({ hasText: `Credit C-${width}` })).toContainText('-6 ea')
    const shots = process.env.PIER_SCREENSHOTS
    if (shots) await preview.screenshot({ path: join(shots, `${width}-cin7-history-preview.png`) })
    for (const [stage, label] of [['mapped', 'Mapped'], ['reconciled', 'Reconciled'], ['shadow', 'Shadow'], ['frozen', 'Frozen']]) {
      await batch.getByLabel('Review stage').selectOption(stage)
      await batch.getByLabel('Review reason / evidence').fill(`Checked ${stage} history evidence and retained rows.`)
      await batch.getByRole('button', { name: 'Record review' }).click()
      await expect(batch.locator(':scope > h2')).toContainText(label)
    }
    await batch.getByRole('button', { name: /Approve history version/ }).click()
    await expect(preview).toContainText('2 approved')
    total += 24 - 6
    await page.getByRole('link', { name: 'Purchasing', exact: true }).click()
    const forecast = page.getByRole('heading', { name: 'Demand and replenishment' }).locator('..')
    const east = forecast.getByRole('row').filter({ hasText: 'CAP-B' }).filter({ hasText: 'East' })
    await expect(east).toContainText(`${total} observed / 30 days`)
    await east.getByRole('button', { name: 'Review policy', exact: true }).click()
    const demand = page.getByRole('heading', { name: 'Observed demand', exact: true }).locator('..').getByRole('table').first()
    const thirtyDays = demand.getByRole('row').filter({ has: page.locator('td[data-label="Window (days)"]').filter({ hasText: /^30$/ }) })
    await expect(thirtyDays).toContainText(`Imported Cin7 net demand ${total} ea`)
    if (shots) await demand.screenshot({ path: join(shots, `${width}-cin7-history-demand.png`) })
    const after = await state()
    for (const key of ['positions', 'movements', 'reservations', 'invoices']) expect(after[key]).toEqual(before[key])
  }
})
