import {
  decimal,
  format,
  fresh,
  get,
  item,
  fail,
  requireRole,
  row,
  SCALE,
  type Context,
  type Row,
} from "./model";
import { companyCurrency } from "./business";
import { amount, money, toCents } from "./money";

function date(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value + "T00:00:00.000Z")) ||
    new Date(value + "T00:00:00.000Z").toISOString().slice(0, 10) !== value
  )
    fail("DATE", `${name} must be a valid ISO date (YYYY-MM-DD).`);
  return value as string;
}

/** US dollars, or the currency the company sells in with its USD value now. Records without one are in USD. */
export function salesCurrency(c: Context, asked: string | undefined, what: string) {
  const own = companyCurrency(c.s);
  if (asked === undefined || asked === "USD") return { currency: "USD", usdRate: "1" };
  if (asked !== own.currency)
    fail("CURRENCY", `${what} use ${own.currency === "USD" ? "USD" : `USD or ${own.currency}`}. An owner names the company's currency in Your business.`);
  return own;
}

export function pricing(c: Context, type: string, p: any): Row | undefined {
  if (type !== "priceList.save") return;
  requireRole(c, ["buyer", "operator"]);
  const old = p.id ? get(c.s, "priceLists", p.id) : undefined;
  if (old) fresh(old, p.version);
  // An explicit null customer is the general price, for every customer without a price of their own.
  if (p.customerId !== null && get(c.s, "parties", p.customerId).kind !== "customer")
    fail("CUSTOMER", "Choose a customer.");
  item(c.s, p.itemId);
  const data = {
    customerId: p.customerId as string | null,
    itemId: p.itemId,
    minimumQuantity: format(decimal(p.minimumQuantity ?? "0")),
    price: format(decimal(p.price)),
    currency: salesCurrency(c, p.currency ?? old?.currency, "Customer prices").currency,
    validFrom: date(p.validFrom, "Valid from"),
    validTo: date(p.validTo, "Valid to"),
  };
  if (data.validFrom && data.validTo && data.validFrom > data.validTo)
    fail("DATE", "Valid to must be on or after valid from.");
  if (
    c.s.priceLists.some(
      (r) =>
        r.id !== old?.id &&
        r.customerId === data.customerId &&
        r.itemId === data.itemId &&
        r.minimumQuantity === data.minimumQuantity &&
        (r.currency ?? "USD") === data.currency &&
        r.validFrom === data.validFrom &&
        r.validTo === data.validTo,
    )
  )
    fail(
      "DUPLICATE",
      data.customerId === null ? "This item already has a general price for this quantity and date range. Update its current version explicitly." : "This customer already has this item pricing tier and date range. Update its current version explicitly.",
    );
  if (old) {
    Object.assign(old, data, { version: old.version + 1 });
    return old;
  }
  return row(c, "priceLists", data);
}

/** A price list the old service kept for every customer. Blank and zero there mean no price was set. */
export function importedPrice(c: Context, itemId: string, value: string | undefined) {
  if (!value?.trim() || decimal(value) === 0n) return;
  const old = c.s.priceLists.find((r) => r.customerId === null && r.itemId === itemId && r.minimumQuantity === "0" && (r.currency ?? "USD") === "USD" && !r.validFrom && !r.validTo);
  if (old && old.price === format(decimal(value))) return;
  pricing(c, "priceList.save", { ...(old ? { id: old.id, version: old.version } : {}), customerId: null, itemId, price: value, currency: "USD" });
}

/** A line nobody has named a price for. */
export const UNPRICED = { price: null, lineTotal: null, pricingStatus: "unpriced", priceSnapshot: null };

/** Resolve once at order creation; later price-list edits never reprice history. */
export function orderPrice(
  c: Context,
  customerId: string,
  itemId: string,
  quantity: bigint,
  suppliedPrice: unknown,
  currency = "USD",
  generalPrices = true,
) {
  const today = c.now.slice(0, 10);
  const tier =
    suppliedPrice === undefined
      ? c.s.priceLists
        .filter(
          (r) =>
            (r.customerId === customerId || (generalPrices && r.customerId === null)) &&
            r.itemId === itemId &&
            (r.currency ?? "USD") === currency &&
            decimal(r.minimumQuantity) <= quantity &&
            (!r.validFrom || r.validFrom <= today) &&
            (!r.validTo || r.validTo >= today),
        )
        .sort((a, b) => {
          // A price agreed with this customer always comes before the general price.
          if ((a.customerId === null) !== (b.customerId === null)) return a.customerId === null ? 1 : -1;
          const difference =
            decimal(b.minimumQuantity) - decimal(a.minimumQuantity);
          if (difference !== 0n) return difference > 0n ? 1 : -1;
          // A newer effective price supersedes an overlapping older schedule.
          return (
            (b.validFrom ?? "").localeCompare(a.validFrom ?? "") ||
            b.createdAt.localeCompare(a.createdAt) ||
            b.id.localeCompare(a.id)
          );
        })[0]
      : undefined;
  if (suppliedPrice === undefined && !tier) return UNPRICED;
  const price = format(
    decimal(suppliedPrice === undefined ? tier!.price : suppliedPrice),
  );
  return {
    price,
    lineTotal: money(quantity * decimal(price)),
    pricingStatus: "priced",
    priceSnapshot: {
      source: tier ? "priceList" : "supplied",
      price,
      currency,
      priceList: tier ? structuredClone(tier) : null,
      actorId: c.actor.id,
      commandId: c.commandId,
      at: c.now,
    },
  };
}

/** Price the still-unpriced lines of an existing order (a channel order that
 * arrived without prices). Priced lines and dispatched history never change. */
export function priceUnpricedLines(
  c: Context,
  o: Row,
  prices: { orderLineId: string; price: unknown }[],
  source: string,
) {
  for (const { orderLineId, price } of prices) {
    const line = o.lines.find((l: any) => l.id === orderLineId);
    if (!line) fail("LINE", "Each price must belong to a line of this order.");
    if (line.price !== null && line.price !== undefined) continue;
    if (typeof price !== "string" || !price.trim())
      fail("PRICE", `Enter a unit price in ${o.currency ?? "USD"} for each unpriced line.`);
    Object.assign(line, orderPrice(c, o.customerId, line.itemId, decimal(line.quantity), String(price).trim(), o.currency));
    line.priceSnapshot.source = source;
  }
  const priced = o.lines.every((l: any) => typeof l.price === "string");
  o.pricingStatus = priced ? "priced" : "unpriced";
  o.total = priced
    ? money(o.lines.reduce((sum: bigint, l: any) => sum + decimal(l.quantity) * decimal(l.price), 0n))
    : null;
  retainUsdTotal(o);
  o.version++;
  return o;
}

/** An order in another currency also keeps its value in USD, at the rate it was entered with. */
export function retainUsdTotal(order: Row) {
  if ((order.currency ?? "USD") !== "USD")
    order.usdTotal = order.total === null ? null : money(toCents(amount(order.total) * decimal(order.usdRate, true) / SCALE));
}
