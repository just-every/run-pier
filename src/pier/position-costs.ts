import { format, type State } from './model';
import { valuationLedger } from './valuation-ledger';

/** One bin and status of an item, or one lot of it there. */
export const costKey = (p: { itemId: string; locationId: string; status: string; identityId?: string }) => JSON.stringify([p.itemId, p.locationId, p.status, ...(p.identityId ? [p.identityId] : [])]);

/** Average USD unit cost of every stocked position and of each lot in it, from the same layers Reports values.
 * A position or lot holding any unit of unknown cost has no entry: a part of a cost is not the cost. */
export function positionUnitCosts(s: State, at: string): Map<string, string> {
  const costs = new Map<string, string>();
  for (const position of valuationLedger(s, at).positions) {
    const stocked = position.layers.filter(layer => layer.quantity > 0n);
    const lots = [...new Set(stocked.map(layer => layer.traceId).filter(id => id !== undefined))];
    for (const identityId of [undefined, ...lots]) {
      const layers = identityId ? stocked.filter(layer => layer.traceId === identityId) : stocked;
      if (!layers.length || layers.some(layer => layer.value === null)) continue;
      const quantity = layers.reduce((n, layer) => n + layer.quantity, 0n), value = layers.reduce((n, layer) => n + layer.value!, 0n);
      // Twelve-place value over six-place quantity gives a six-place unit cost.
      costs.set(costKey({ ...position, identityId }), format((value + quantity / 2n) / quantity));
    }
  }
  return costs;
}
