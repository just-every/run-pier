import { decimal, fail, format, get, type State } from './model';
import { amount, money } from './money';
import { nativeBalance } from './invoices';
import { valuationLedger } from './valuation-ledger';

type Cells = Record<string, string | null | undefined>;

const cents = (value: string) => value.replace(/(\.\d\d)0+$/, '$1');
const joined = (values?: string[]) => (values ?? []).join(' | ');

function stock(s: State): Cells[] {
  // Units without a known cost are counted beside the value, never priced at zero.
  const rows = new Map<string, { itemId: string; locationId: string; status: string; lotId?: string; quantity: bigint; value: bigint; uncosted: bigint }>();
  for (const position of valuationLedger(s, '9999').positions) for (const layer of position.layers) {
    if (layer.quantity <= 0n) continue;
    const key = JSON.stringify([position.itemId, position.locationId, position.status, layer.traceId]);
    const row = rows.get(key) ?? { itemId: position.itemId, locationId: position.locationId, status: position.status, lotId: layer.traceId, quantity: 0n, value: 0n, uncosted: 0n };
    row.quantity += layer.quantity;
    if (layer.value === null) row.uncosted += layer.quantity; else row.value += layer.value;
    rows.set(key, row);
  }
  return [...rows.values()].map(row => {
    const item = get(s, 'items', row.itemId), place = get(s, 'locations', row.locationId), lot = row.lotId ? get(s, 'traceIdentities', row.lotId) : null;
    return { SKU: item.sku, Item: item.name, Warehouse: place.warehouse, Bin: place.name, Status: row.status, Lot: lot?.lot, Serial: lot?.serial, Expiry: lot?.expiry, Blocked: lot?.blocked ? 'yes' : '',
      Quantity: format(row.quantity), Unit: item.unit, 'Value USD': row.uncosted === row.quantity ? '' : cents(money(row.value)), 'Quantity without known cost': format(row.uncosted) };
  });
}

function lotsShipped(s: State): Cells[] {
  const sent = new Map<string, { shipmentId: string; lotId: string; quantity: bigint; returned: bigint }>();
  const at = (shipmentId: string, lotId: string) => {
    const key = `${shipmentId}:${lotId}`;
    if (!sent.has(key)) sent.set(key, { shipmentId, lotId, quantity: 0n, returned: 0n });
    return sent.get(key)!;
  };
  const shipments = new Set(s.shipments.map(row => row.id));
  for (const event of s.traceEvents) if (shipments.has(event.documentId)) at(event.documentId, event.identityId).quantity -= BigInt(event.quantity);
  for (const entry of s.returns) for (const part of entry.trace ?? []) at(entry.shipmentId, part.identityId).returned += decimal(part.quantity);
  return [...sent.values()].map(row => {
    const shipment = get(s, 'shipments', row.shipmentId), order = get(s, 'orders', shipment.orderId), lot = get(s, 'traceIdentities', row.lotId), item = get(s, 'items', lot.itemId);
    return { Customer: get(s, 'parties', order.customerId).name, Shipped: shipment.createdAt.slice(0, 10), Shipment: shipment.reference, Order: order.reference, SKU: item.sku, Item: item.name, Lot: lot.lot, Serial: lot.serial, Expiry: lot.expiry,
      Quantity: format(row.quantity), Returned: format(row.returned), Unit: item.unit };
  });
}

const issued = (s: State) => s.invoices.filter(row => ['authorized', 'voided'].includes(row.status));
const party = (s: State, id: string) => get(s, 'parties', id).name;
const sum = (rows: any[], field: string) => cents(money(rows.reduce((n, row) => n + amount(row[field]), 0n)));

/** One plain table for each thing a business needs to carry on in another service. */
export const recordLists: Record<string, { columns: string[]; rows: (s: State) => Cells[] }> = {
  products: { columns: ['SKU', 'Item', 'Unit', 'Pack size', 'Barcode', 'General sales price USD', 'Kept in lots', 'Archived'], rows: s => s.items.map(item => ({
    SKU: item.sku, Item: item.name, Unit: item.unit, 'Pack size': item.packSize, Barcode: item.barcode, 'General sales price USD': s.priceLists.find(row => row.itemId === item.id && !row.customerId && decimal(row.minimumQuantity ?? '1') <= 1000000n)?.price, 'Kept in lots': item.tracePolicy ? 'yes' : '', Archived: item.archived ? 'yes' : '' })) },
  stock: { columns: ['SKU', 'Item', 'Warehouse', 'Bin', 'Status', 'Lot', 'Serial', 'Expiry', 'Blocked', 'Quantity', 'Unit', 'Value USD', 'Quantity without known cost'], rows: stock },
  customers: { columns: ['Customer', 'Email', 'Contacts', 'Addresses', 'Payment terms', 'Credit limit USD'], rows: s => s.parties.filter(row => row.kind === 'customer').map(row => ({ Customer: row.name, Email: row.email, Contacts: joined(row.contacts), Addresses: joined(row.addresses), 'Payment terms': row.paymentTerms?.kind, 'Credit limit USD': row.creditPolicy?.creditLimit })) },
  suppliers: { columns: ['Supplier', 'Email'], rows: s => s.parties.filter(row => row.kind === 'supplier').map(row => ({ Supplier: row.name, Email: row.email })) },
  'open-orders': { columns: ['Order', 'Old order', 'Customer', 'Customer PO', 'Promise date', 'SKU', 'Item', 'Still to ship', 'Unit', 'Unit price', 'Currency'], rows: s => s.orders.filter(order => order.documentType !== 'quote').flatMap(order => order.lines.flatMap((line: any) => {
    const open = decimal(line.quantity) - decimal(line.dispatched) - decimal(line.cancelled), item = get(s, 'items', line.itemId);
    return open <= 0n ? [] : [{ Order: order.reference, 'Old order': order.sourceReference, Customer: party(s, order.customerId), 'Customer PO': order.customerPO, 'Promise date': order.promiseDate, SKU: item.sku, Item: item.name, 'Still to ship': format(open), Unit: item.unit, 'Unit price': line.price, Currency: order.currency ?? 'USD' }];
  })) },
  'open-purchases': { columns: ['Purchase order', 'Old purchase order', 'Supplier', 'Promise date', 'SKU', 'Item', 'Still to come', 'Unit', 'Unit price USD'], rows: s => s.purchaseOrders.filter(order => order.status === 'committed').flatMap(order => order.lines.flatMap((line: any) => {
    const open = decimal(line.quantity) - decimal(line.received), item = get(s, 'items', line.itemId);
    return open <= 0n ? [] : [{ 'Purchase order': order.reference, 'Old purchase order': order.sourceReference, Supplier: party(s, order.supplierId), 'Promise date': order.promiseDate, SKU: item.sku, Item: item.name, 'Still to come': format(open), Unit: item.unit, 'Unit price USD': line.price }];
  })) },
  invoices: { columns: ['Invoice', 'Customer', 'Order', 'Invoice date', 'Due date', 'Status', 'Currency', 'Total', 'Credited', 'Paid', 'Still open'], rows: s => issued(s).map(row => ({
    Invoice: row.reference, Customer: party(s, row.customerId), Order: row.orderId ? get(s, 'orders', row.orderId).reference : '', 'Invoice date': row.invoiceDate ?? row.date, 'Due date': row.dueDate, Status: row.status, Currency: row.currency, Total: cents(row.total),
    Credited: sum(s.invoiceCredits.filter(credit => credit.invoiceId === row.id && credit.status === 'authorized'), 'total'), Paid: sum(s.invoicePayments.filter(payment => payment.invoiceId === row.id && payment.status === 'succeeded'), 'amount'), 'Still open': cents(nativeBalance(s, row.id)) })) },
  'invoice-lines': { columns: ['Invoice', 'SKU', 'Description', 'Quantity', 'Amount', 'Currency'], rows: s => issued(s).flatMap(row => [...row.lines.map((line: any) => ({ Invoice: row.reference, SKU: line.itemId ? get(s, 'items', line.itemId).sku : '', Description: line.description ?? line.kind, Quantity: line.quantity, Amount: cents(line.amount), Currency: row.currency })),
    ...(row.charges ?? []).map((charge: any) => ({ Invoice: row.reference, Description: charge.description || charge.kind, Amount: cents(charge.amount), Currency: row.currency })), ...(amount(row.tax?.amount ?? '0') ? [{ Invoice: row.reference, Description: 'Tax', Amount: cents(row.tax.amount), Currency: row.currency }] : [])]) },
  credits: { columns: ['Credit note', 'Invoice', 'Customer', 'Date', 'Reason', 'Total', 'Currency'], rows: s => s.invoiceCredits.filter(row => row.status === 'authorized').map(row => ({ 'Credit note': row.reference, Invoice: get(s, 'invoices', row.invoiceId).reference, Customer: party(s, row.customerId), Date: row.date, Reason: row.reason, Total: cents(row.total), Currency: row.currency })) },
  payments: { columns: ['Invoice', 'Customer', 'Received', 'Method', 'Reference', 'Amount', 'Currency', 'Status'], rows: s => s.invoicePayments.map(row => ({ Invoice: get(s, 'invoices', row.invoiceId).reference, Customer: party(s, row.customerId), Received: row.receivedOn ?? row.paidAt?.slice(0, 10), Method: row.paymentMethod, Reference: row.reference, Amount: cents(row.amount), Currency: row.currency, Status: row.status })) },
  'lots-shipped': { columns: ['Customer', 'Shipped', 'Shipment', 'Order', 'SKU', 'Item', 'Lot', 'Serial', 'Expiry', 'Quantity', 'Returned', 'Unit'], rows: lotsShipped },
};

const cell = (value: unknown) => {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};

export function recordListCsv(s: State, name: string) {
  const list = Object.hasOwn(recordLists, name) ? recordLists[name] : fail('NOT_FOUND', `There is no list “${name}”. Choose one of ${Object.keys(recordLists).join(', ')}.`);
  return [list.columns, ...list.rows(s).map(row => list.columns.map(column => row[column]))].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
