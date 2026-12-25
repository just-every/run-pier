import { fail, type Row, type State } from '../model';
import { saleOf } from '../outside-sales';

/** Who enters Stall's paid sales in Pantry: Pier with each parcel, or Stall's own sales export. */
const CHOICES = ['pier', 'stall-export'];
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
/** Stall's export dates a sale the same way: money that staff took counts on the day they received it. */
const paidDay = (order: Row): string => (order.channelPaidOn ?? order.channelPayment?.paidAt ?? order.createdAt).slice(0, 10);

export const fromStall = (state: State, order: Row) => state.channels.some(channel => channel.provider === 'stall'
  && [order.channelId, order.routing?.source].some(source => source === channel.id || source === `channel:${channel.id}`));
const saleJobs = (state: State, order: Row) => state.bookJobs.filter(j => j.kind === 'invoice' && j.sourceKind === 'order' && j.sourceId === order.id);

/** The day an order was paid decides who enters it, so changing the choice books no order twice and misses none.
 * The export starts after the last sale that Pier sent or a person settled in the review queue: that person may have entered it by hand. */
export function chooseStallSales(state: State, choice: unknown, old: Row | undefined, today: string) {
  const stallSales = String(choice || old?.stallSales || 'pier');
  if (!CHOICES.includes(stallSales)) fail('BOOK_STALL_SALES', 'Choose whether Pier enters Stall sales in Pantry, or they are entered from Stall’s own sales export.');
  const stallPeriods = structuredClone(old?.stallPeriods ?? []);
  if (stallSales === (old?.stallSales ?? 'pier')) return { stallSales, stallPeriods };
  if (stallSales === 'pier') {
    stallPeriods.at(-1).until = today;
    return { stallSales, stallPeriods };
  }
  const settled = state.orders.filter(order => fromStall(state, order) && saleJobs(state, order).some(j => j.attempted || j.resolvedBy)).map(paidDay).sort().at(-1);
  stallPeriods.push({ from: settled ? nextDay(settled) : null, until: null });
  return { stallSales, stallPeriods };
}

/** True when Stall's own export enters this parcel's sale. Pier still posts what the goods cost. */
export function enteredFromStall(state: State, connection: Row, order: Row, shipmentId: string): boolean {
  if (!fromStall(state, order)) return false;
  const jobs = saleJobs(state, order), own = jobs.find(j => j.key === `invoice:${shipmentId}`);
  if (own?.attempted || own?.enteredBy === 'stall') return !own.attempted;
  if (jobs.some(j => j.enteredBy === 'stall')) return true;
  if (jobs.some(j => j.attempted)) return false;
  const day = paidDay(order);
  return (connection.stallPeriods ?? []).some((p: Row) => (!p.from || day >= p.from) && (!p.until || day <= p.until));
}

/** An outside sale from before Pier kept sale ids: the command that priced it names it. */
const earlierOutsideSale = (order: Row) => order.lines.map((line: Row) => saleOf(String(line.priceSnapshot?.commandId))).find(Boolean);
/** The shop reserves the goods of its own checkout with a command that names its order. */
const reservedFor = (order: Row) => order.lines.map((line: Row) => /^stall-reserve-(.{18,})$/.exec(String(line.priceSnapshot?.commandId))?.[1]).find(Boolean);
/** How Pantry names a sale it took from Stall's export: the first part of the order's id, with the whole id in its note. */
export function stallSaleInBooks(state: State, order: Row) {
  const id = fromStall(state, order) && (order.channelPayment?.orderReference ?? order.channelOrderId ?? earlierOutsideSale(order) ?? reservedFor(order));
  if (!id) return {};
  // Two shops that sell at the same place under the same number have one sale id between them.
  const shared = Boolean(order.outsideSale) && state.orders.some(o => o.id !== order.id && o.outsideSale?.id === id);
  return { enteredAs: { number: String(id).slice(0, 18), note: `stall sale ${id}`, ...(shared ? { shared } : {}) } };
}
