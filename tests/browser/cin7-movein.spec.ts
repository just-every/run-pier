import { expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error Reuse the local runner's private-output handling.
import { command } from './runtime.mjs'
import { ownerEntry } from './session'

test('owner rehearses the Cin7 API move-in from saved files in a real local installation', async ({ page, context }) => {
  test.setTimeout(120_000)
  const origin = await ownerEntry(page)
  const privateDir = await mkdtemp(join(tmpdir(), 'pier-cin7-agent-'))
  const cookieFile = join(privateDir, 'session')
  const fixture = 'tests/fixtures/movein/cin7-core-v2/manifest.json'
  const reason = 'Owner reviewed the frozen source, differences, and independent stock totals for Ternline.'
  // The agent uses an existing owner session. Keep it out of arguments and logs.
  try {
    const cookies = await context.cookies(origin)
    await writeFile(cookieFile, cookies.map(({ name, value }) => `${name}=${value}`).join('; '), { mode: 0o600 })
    const run = async (...args: string[]) => {
      const output: string = await command(process.execPath, ['scripts/move-in-cin7.mjs', args[0], origin, cookieFile, ...args.slice(1)], process.cwd())
      return JSON.parse(output.slice(output.indexOf('{')))
    }
    const preview = await run('preview', fixture)
    expect(preview.errors).toEqual([])
    expect(preview.status).toBe('captured')
    const dry = await (await page.request.get(origin + '/api/pier/state')).json()
    expect(dry.items).toHaveLength(0)
    expect(dry.parties).toHaveLength(0)
    const committed = await run('apply', preview.batchId, String(preview.version), reason)
    expect(committed.status).toBe('committed')
    const version = (await (await page.request.get(origin + '/api/pier/state')).json()).version
    const replayStart = performance.now()
    const replay = await run('preview', fixture)
    expect(replay.batchId).toBe(preview.batchId)
    expect((await run('apply', replay.batchId, String(replay.version), reason)).batchId).toBe(committed.batchId)
    const replaySeconds = ((performance.now() - replayStart) / 1000).toFixed(3)
    expect((await (await page.request.get(origin + '/api/pier/state')).json()).version).toBe(version)
    await page.reload()

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto(origin + '/app#imports')
      await page.getByText('Inspect mappings, originals and source rows').click()
      await expect(page.getByRole('row').filter({ hasText: /^items/ })).toHaveText('items1421411')
      await expect(page.getByText('12 unsupported rows retained without posting')).toBeVisible()

      await page.goto(origin + '/app#sales')
      await page.getByRole('button', { name: 'Open order SO-01701' }).click()
      const profile = page.locator('.customer-workbench summary').filter({ hasText: 'Atelier Ångström' })
      await expect(profile).toHaveCount(2)
      const account = page.locator('.customer-workbench details').filter({ hasText: 'buyer001@example.com' })
      await account.locator('summary').click({ timeout: 15_000 })
      await expect(page.getByText('71 Rue des Érables', { exact: false })).toBeVisible()

      await page.goto(origin + '/app#purchasing')
      await page.getByRole('row').filter({ hasText: 'PO-00711' }).getByRole('button', { name: 'Review' }).click({ timeout: 15_000 })
      await expect(page.getByRole('heading', { name: 'Purchase order PO-00711' })).toBeVisible()

      await page.goto(origin + '/app#stock')
      await page.getByRole('group', { name: 'Warehouse', exact: true }).getByRole('button', { name: 'All', exact: true }).click()
      const product = page.locator('.stock-table').getByRole('row').filter({ hasText: 'TL-0001' })
      await expect(product).toHaveCount(2)
      for (const bin of ['West B-02', 'Bay 三']) await expect(product.filter({ hasText: bin })).toContainText('10.125')
    }
    const evidence = process.env.PIER_BROWSER_OUTPUT
    if (evidence) await writeFile(join(evidence, 'cin7-movein-receipt.json'), JSON.stringify({ ...committed, previewSeconds: preview.elapsedSeconds, replaySeconds }, null, 2) + '\n', { mode: 0o600 })
    console.log(`Cin7 local rehearsal: preview ${preview.elapsedSeconds}s, review and commit ${committed.elapsedSeconds}s, replay ${replaySeconds}s`)
  } finally {
    await rm(privateDir, { recursive: true, force: true })
  }
})
