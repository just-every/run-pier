import { format, type State } from './model';
import { valuationLedger } from './valuation-ledger';

export const costKey = (p: { itemId: string; locationId: string; status: string }) => JSON.stringify([p.itemId, p.locationId, p.status]);

/** Average USD unit cost of every stocked position, from the same layers Reports values.
 * A position holding any unit of unknown cost has no entry: a part of a cost is not the cost. */
export function positionUnitCosts(s: State, at: string): Map<string, string> {
  const costs = new Map<string, string>();
  for (const position of valuationLedger(s, at).positions) {
    const layers = position.layers.filter(layer => layer.quantity > 0n);
    if (!layers.length || layers.some(layer => layer.value === null)) continue;
    const quantity = layers.reduce((n, layer) => n + layer.quantity, 0n), value = layers.reduce((n, layer) => n + layer.value!, 0n);
    // Twelve-place value over six-place quantity gives a six-place unit cost.
    costs.set(costKey(position), format((value + quantity / 2n) / quantity));
  }
  return costs;
}
