import { decimal, fail, format } from './model';
import { amount } from './money';

const destination: Record<string, string> = {
  shipAddress1: 'address1', shipAddress2: 'address2', shipCity: 'city',
  shipState: 'state', shipPostalCode: 'postalCode', shipCountry: 'country',
};
export const orderTermFields = ['price', 'customerPO', ...Object.keys(destination)];

/** Blank source cells stay unknown; they never become a zero price or an empty address. */
export function openOrderTerms(payload: Record<string, string>) {
  for (const field of orderTermFields) {
    if (payload[field]?.trim()) payload[field] = payload[field].trim();
    else delete payload[field];
  }
  if (payload.price !== undefined && !/^\d{1,10}(\.\d{1,6})?$/.test(payload.price)) fail('PRICE', `Unit price “${payload.price}” is not a plain number with at most 6 decimal places.`);
  if (payload.shipState) payload.shipState = payload.shipState.toUpperCase();
  if (payload.shipCountry && /^(US|USA|U\.S\.A?\.?|UNITED STATES( OF AMERICA)?)$/i.test(payload.shipCountry)) payload.shipCountry = 'US';
}

/** inFlow keeps a line discount beside the list price. The customer owes the line subtotal. */
export function inflowNetPrice(payload: Record<string, string>, original: Record<string, string>, ordered: string) {
  const discount = original.ProductDiscount?.trim().replace(/%$/, '');
  if (!payload.price || !discount || /^0+(\.0+)?$/.test(discount)) return;
  const subtotal = original.ProductSubtotal?.trim() ?? '';
  if (/^\d{1,10}(\.\d{1,6})?$/.test(subtotal)) {
    // Amounts hold twelve places and quantities six, so the quotient is a six-place price.
    const total = amount(subtotal), quantity = decimal(ordered, true);
    if (total % quantity === 0n) { payload.price = format(total / quantity); return; }
  }
  fail('PRICE', `This line has a discount of ${original.ProductDiscount.trim()} that Pier cannot turn into one exact unit price. Put the net unit price in the price column and clear the discount, or leave the price unmapped and price the order in Pier.`);
}

/** Header fields repeat on each source line. A blank repeat is allowed; two different values are not. */
export function openOrderHeader(rows: { p: Record<string, string> }[]) {
  const header = (field: string) => {
    const values = new Set(rows.map(({ p }) => p[field]).filter(Boolean));
    if (values.size > 1) fail('DOCUMENT_CONFLICT', 'Grouped order lines must agree on the customer PO and ship-to address.', { field, values: [...values] });
    return [...values][0];
  };
  const shipTo: Record<string, string> = {};
  for (const [field, name] of Object.entries(destination)) {
    const value = header(field);
    if (value) shipTo[name] = value;
  }
  const customerPO = header('customerPO');
  return { ...(Object.keys(shipTo).length ? { shipTo } : {}), ...(customerPO ? { customerPO } : {}) };
}
