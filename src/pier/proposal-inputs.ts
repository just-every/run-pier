import { canonicalJson, sha256 } from './import-kit';
import { available, fail, type Context, type Row, type State } from './model';
import { reorder } from './proposals';

// A proposal rests on the records it was prepared from. A person's yes stays good while those stand,
// whatever other work goes on, and is refused by name once one of them changes.

export type Input = { name: string; digest: string };
const kinds = ['replenishment', 'reallocation', 'count-drift', 'migration'];
export const digest = (value: unknown) => sha256(canonicalJson(JSON.parse(JSON.stringify(value ?? null))));
const binName = (s: State, id: unknown) => s.locations.find(row => row.id === id)?.name ?? 'a removed bin';
const sku = (s: State, id: unknown) => s.items.find(row => row.id === id)?.sku ?? 'a removed item';

/** The records a preparer can cite, as a person would name them. */
const names: Partial<Record<keyof State, (row: Row, s: State) => string>> = {
  orders: row => `Sales order ${row.reference}`,
  purchaseOrders: row => `Purchase order ${row.reference}`,
  items: row => `Item ${row.sku}`,
  locations: row => `Bin ${row.name}`,
  parties: row => row.name,
  supplierItems: (row, s) => `The supplier terms of ${sku(s, row.itemId)}`,
  counts: (row, s) => `The count of ${binName(s, row.locationId)}`,
  receipts: row => `Receipt ${row.supplierReference}`,
  shipments: row => `Shipment ${row.reference}`,
  returns: () => 'The return it cites',
  transfers: () => 'The transfer it cites',
  imports: row => `Import ${row.namespace}`,
};

function reallocation({ s }: Context, plan: Row): Input[] {
  const orders = [plan.fromOrderId, plan.toOrderId].flatMap(id => s.orders.find(row => row.id === id) ?? []);
  const own = (order: Row) => (row: any) => row.orderId === order.id && row.itemId === plan.itemId;
  const to = orders.find(order => order.id === plan.toOrderId), warehouses: string[] = to?.routing?.reserveWarehouses ?? (to?.warehouse ? [to.warehouse] : []);
  const stocked = new Set(s.movements.filter(row => row.itemId === plan.itemId).map(row => row.locationId));
  const donors = new Set(s.reservations.filter(row => row.orderId === plan.fromOrderId && row.itemId === plan.itemId).map(row => row.locationId));
  return [
    ...orders.flatMap(order => [
      { name: `The stock set aside for ${order.reference}`, digest: digest(s.reservations.filter(own(order)).map(row => [row.orderLineId, row.locationId, row.quantity].join()).sort()) },
      { name: `The picking of ${order.reference}`, digest: digest([s.waves.flatMap(wave => wave.lines.filter(own(order))), s.packs.filter(pack => pack.orderId === order.id)]) },
    ]),
    // Another order going out with its own reserved units leaves this as it is.
    { name: `The free stock of ${sku(s, plan.itemId)}`, digest: digest(s.locations.filter(row => row.kind === 'bin' && stocked.has(row.id) && (!warehouses.length || warehouses.includes(row.warehouse) || donors.has(row.id)))
      .map(row => [row.id, available(s, plan.itemId, row.id).toString()]).filter(([, quantity]) => quantity !== '0')) },
  ];
}

function countDrift({ s }: Context, plan: Row): Input[] {
  const bin = s.counts.find(row => row.id === plan.countId)?.locationId;
  return [
    { name: `The counts of ${binName(s, bin)}`, digest: digest(s.counts.filter(row => row.locationId === bin)) },
    { name: `The stock in ${binName(s, bin)}`, digest: digest(s.movements.filter(row => row.locationId === bin).map(row => row.id)) },
  ];
}

function replenishment(c: Context, plan: Row): Input[] {
  const po = c.s.purchaseOrders.find(row => row.id === plan.poId), itemIds = new Set(po ? po.lines.map((line: Row) => line.itemId) : [plan.itemId]);
  return c.s.items.filter(row => itemIds.has(row.id)).map(item => ({
    name: `The stock, demand or supplier terms of ${item.sku}`, digest: digest(reorder({ ...c, s: { ...c.s, items: [item] } })),
  }));
}

/** Everything this proposal was prepared from, as it stands now, and who stands behind it. */
export function proposalInputs(c: Context, { kind, plan, evidence, preparation, approval }: Row): Input[] {
  const { s } = c, ids = new Set([...evidence, ...['fromOrderId', 'toOrderId', 'itemId', 'supplierId', 'poId', 'countId', 'batchId'].map(key => plan[key])]);
  const cited = (Object.keys(names) as (keyof typeof names)[]).flatMap(key => (s[key] as Row[]).filter(row => ids.has(row.id)).map(row => ({ name: names[key]!(row, s), digest: digest(row) })));
  // Withdrawing someone's access withdraws what they left waiting; giving them more does not.
  const role = c.automationActors?.[preparation.actorId], grant = s.roles.find(row => row.id === preparation.actorId)?.preparationGrant;
  return [...cited, ...(kind === 'reallocation' ? reallocation(c, plan) : kind === 'count-drift' ? countDrift(c, plan) : kind === 'replenishment' ? replenishment(c, plan) : []),
    { name: 'The access of whoever prepared this', digest: digest([role, role !== 'agent' || evidence.every((id: string) => grant?.evidenceIds.includes(id))]) },
    ...(approval ? [{ name: 'The access of whoever approved this', digest: digest(c.automationActors?.[approval.actorId]) }] : [])];
}

/** The names of what changed since this proposal was prepared; none while a person's yes still counts. */
export function changedInputs(c: Context, proposal: Row): string[] {
  return differences(proposal.inputs, () => proposalInputs(c, proposal));
}

/** Two readings of the same records, compared by name. One made before Pier kept them cannot be compared. */
export function differences(before: Input[] | undefined, read: () => Input[]): string[] {
  if (!before) return ['the Pier version it was prepared with'];
  const now = read(), under = (list: Input[], name: string) => list.filter(input => input.name === name).map(input => input.digest).join();
  return [...new Set([...before, ...now].map(input => input.name))].filter(name => under(before, name) !== under(now, name));
}

export function refuseChanged(changed: string[]) {
  if (changed.length) fail('STALE', `Changed since this was prepared: ${changed.join('; ')}. Nothing was applied. Prepare it again, review it and approve the new one.`, { changed });
}

export const requireUnchanged = (c: Context, proposal: Row) => refuseChanged(changedInputs(c, proposal));

/** A waiting proposal tells its reader what changed under it. */
export function proposalView(c: Context, proposal: Row): Row {
  const { inputs: _inputs, ...view } = proposal;
  return (kinds.includes(proposal.kind) && ['prepared', 'approved'].includes(proposal.status) ? { ...view, changed: changedInputs(c, proposal) } : view) as Row;
}
