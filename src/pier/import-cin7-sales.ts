import { decimal, fail, format } from './model';
import { extended, toCents } from './money';

/** Cin7 Core's Sale Order Details report: one row per ordered line, with what has shipped beside it. */
export const cin7SalesPreset = {
  id: 'sales-orders', label: 'Sale Order Details', kind: 'orders',
  signature: [['Order #', 'Order Number', 'OrderNumber'], ['Customer'], ['SKU', 'ProductCode'], ['Quantity'], ['Shipped Quantity', 'Quantity Shipped', 'ShippedQuantity']],
  columns: {
    orderKey: ['Order #', 'Order Number', 'OrderNumber'], customerKey: ['Customer'], itemKey: ['SKU', 'ProductCode'],
    quantity: ['Quantity'], fulfilled: ['Shipped Quantity', 'Quantity Shipped', 'ShippedQuantity'], unit: ['Unit', 'UOM'],
    price: ['Price', 'Unit Price'], promiseDate: ['Required By', 'RequiredBy', 'Ship By'],
  },
  lineIdentity: 'document-ordinal', quantityMeaning: 'ordered-less-fulfilled',
  reasons: {
    Currency: 'Checked as USD on every row; any other currency is refused.',
    Total: 'Checked against ordered quantity × price on every row, so a discount is never lost.',
    Location: 'Pier ships from the bins it reserves; set the order’s warehouse after the move.',
  },
};

/** The agreed net price of an open line, or nothing when the source states none. */
export function agreedPrice(values: Record<string, string>, ordered: string, price: string | undefined): string | undefined {
  if (!price?.trim()) return;
  const net = format(decimal(price.trim())), total = values.Total?.trim();
  if (total && toCents(extended(ordered, net)) !== extended(total, '1'))
    fail('PRICE', `Ordered ${ordered} at ${price} does not come to the line total of ${total}. Map the net unit price after discount, or leave the price unmapped and price the order in Pier.`);
  return net;
}
