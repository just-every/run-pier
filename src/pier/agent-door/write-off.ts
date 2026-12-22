import type { ClassAndFacts } from '../../modules/agent-door/index.ts'
import { decimal, type Row, type State } from '../model'
import { CENT, toCents } from '../money'
import { takeLayers, valuationLedger } from '../valuation-ledger'

/** Stock this count removes when it posts. */
export const shortLines = (count: Row) => count.lines.filter((line: Row) => decimal(line.quantity) < decimal(line.expected))

/** Recorded cost, in USD cents, of the stock a count writes off; null when any of it was never costed. */
export function writeOffCents(s: State, count: Row, now: string): number | null {
  const { positions } = valuationLedger(s, now)
  let total = 0n
  for (const line of shortLines(count)) {
    const layers = structuredClone(positions.find(p => p.itemId === line.itemId && p.locationId === count.locationId && p.status === line.status)?.layers ?? [])
    const wanted = decimal(line.expected) - decimal(line.quantity), held = layers.reduce((sum, layer) => sum + layer.quantity, 0n)
    // A count that no longer matches the ledger is refused when it posts; it has no value to quote.
    if (held < wanted) return null
    for (const layer of takeLayers(layers, wanted)) {
      if (layer.value === null) return null
      total += layer.value
    }
  }
  return Number(toCents(total) / CENT)
}

/** Posting a count is ordinary stock work until it changes what the company owns, which is money. Stock added, or removed
 * without a recorded cost, has no amount: its currency is ISO 4217's "none" (XXX), so a rule with a USD limit cannot pass it. */
export function countClasses(s: State, count: Row, now: string): ClassAndFacts[] {
  const changed = count.lines.filter((line: Row) => decimal(line.quantity) !== decimal(line.expected)), short = shortLines(count)
  if (!changed.length) return [{ class: 'standard', facts: { measure: Math.max(1, count.lines.length) } }]
  const cents = short.length === changed.length ? writeOffCents(s, count, now) : null
  return [{ class: 'money', facts: cents === null ? { measure: 0, currency: 'XXX', counterparty: 'internal' } : { measure: cents, currency: 'USD', counterparty: 'internal' } }]
}
