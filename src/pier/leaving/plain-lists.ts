import { csvCell } from '../books/csv-cell';
import { decimal, format, type Row, type State } from '../model';
import { amount, money } from '../money';
import { nativeBalance } from '../invoices/state';
import { costKey, positionUnitCosts } from '../position-costs';
import { stockByLot } from '../trace-core';
import { paymentTerms } from '../print/display';

/** What another program or a bookkeeper needs to go on, one ordinary CSV each,
 * named by the numbers and codes people use. An unknown value is an empty cell. */
type Lists = Record<string, () => Record<string, unknown>[]>;

const plain = (value: string | null | undefined) => {
  if (value == null) return '';
  const [whole, fraction = ''] = value.split('.'), exact = fraction.replace(/0+$/, '');
  return `${whole}.${exact.padEnd(2, '0')}`;
};
const quantity = (value: string) => format(decimal(value));
const day = (value: string | null | undefined) => value?.slice(0, 10) ?? '';
// The way a label reads: name and street first, country last. Anything else the record holds stays with the street.
const placeEnd = ['city', 'state', 'postalCode', 'country'];
const placeStart = ['name', 'company', 'address1', 'line1', 'address2', 'line2'];
const place = (value: any): string => {
  if (typeof value === 'string' || !value) return value || '';
  const others = Object.keys(value).filter(key => !placeStart.includes(key) && !placeEnd.includes(key)).sort();
  return [...placeStart, ...others, ...placeEnd].map(key => value[key]).filter(v => v && typeof v !== 'object').join(', ');
};

function plainLists(s: State, at: string): Lists {
  const items = new Map(s.items.map(i => [i.id, i])), parties = new Map(s.parties.map(p => [p.id, p]));
  const locations = new Map(s.locations.map(l => [l.id, l])), orders = new Map(s.orders.map(o => [o.id, o]));
  const costs = positionUnitCosts(s, at);
  const open = (line: any, done: string[]) => done.reduce((n, key) => n - decimal(line[key]), decimal(line.quantity));
  const goods = (itemId: string) => ({ SKU: items.get(itemId)?.sku, Product: items.get(itemId)?.name, Unit: items.get(itemId)?.unit });
  const party = (id: string) => parties.get(id)?.name;
  const people = (kind: string) => s.parties.filter(p => p.kind === kind);
  const sum = (rows: Row[], key: string) => money(rows.reduce((n, r) => n + amount(r[key]), 0n));
  const invoices = s.invoices.filter(i => ['authorized', 'voided'].includes(i.status));
  return {
    products: () => s.items.map(i => ({ SKU: i.sku, Product: i.name, Unit: i.unit, Barcode: i.barcode, 'Case barcode': i.caseBarcode, 'Pack size': i.packSize, Category: i.category, Archived: i.archived ? 'yes' : 'no' })),
    stock: () => stockByLot(s).filter(p => decimal(p.quantity) !== 0n).map(p => ({
      ...goods(p.itemId), Warehouse: locations.get(p.locationId)?.warehouse, Bin: locations.get(p.locationId)?.name, Status: p.status, Quantity: quantity(p.quantity), 'Unit cost USD': plain(costs.get(costKey(p))),
      Lot: p.lot, Serial: p.serial, Expiry: day(p.expiry), Blocked: p.blocked ? 'yes' : '',
    })),
    customers: () => people('customer').map(p => ({
      Name: p.name, Email: p.email, Contacts: (p.contacts ?? []).join('; '), Addresses: (p.addresses ?? []).map(place).join('; '), 'Payment terms': p.paymentTerms ? paymentTerms(p.paymentTerms) : '',
      'Credit limit USD': plain(p.creditPolicy?.creditLimit), 'Resale certificates': (p.resaleCertificates ?? []).map((r: any) => `${r.state} ${r.number}, expires ${r.expires}`).join('; '),
    })),
    'customer-prices': () => s.priceLists.map(r => ({ Customer: r.customerId === null ? 'Every customer' : party(r.customerId), ...goods(r.itemId), 'From quantity': quantity(r.minimumQuantity), Price: plain(r.price), Currency: r.currency ?? 'USD', 'Valid from': day(r.validFrom), 'Valid to': day(r.validTo) })),
    suppliers: () => people('supplier').map(p => ({ Name: p.name, Email: p.email })),
    'open-sales-orders': () => s.orders.filter(o => o.documentType !== 'quote' || o.acceptedAt).flatMap(o => o.lines.filter((l: any) => open(l, ['dispatched', 'cancelled']) > 0n).map((l: any) => ({
      Order: o.reference, Customer: party(o.customerId), 'Customer PO': o.customerPO, 'Ship by': day(o.promiseDate), Warehouse: o.warehouse, 'Ship to': place(o.shipTo),
      ...goods(l.itemId), 'Still to ship': format(open(l, ['dispatched', 'cancelled'])), 'Set aside': format(s.reservations.filter(r => r.orderLineId === l.id).reduce((n, r) => n + BigInt(r.quantity), 0n)), Price: plain(l.price), Currency: o.currency ?? 'USD',
    }))),
    'open-purchase-orders': () => s.purchaseOrders.filter(po => po.status === 'committed').flatMap(po => po.lines.filter((l: any) => decimal(l.quantity) > decimal(l.received)).map((l: any) => ({
      Order: po.reference, Supplier: party(po.supplierId), Expected: day(po.promiseDate), Warehouse: l.destinationWarehouse ?? po.destinationWarehouse, ...goods(l.itemId), 'Still to come': format(open(l, ['received'])), 'Unit price USD': plain(l.price),
    }))),
    invoices: () => invoices.map(i => ({
      Invoice: i.reference, Customer: party(i.customerId), Order: orders.get(i.orderId)?.reference, 'Customer PO': orders.get(i.orderId)?.customerPO, Date: day(i.invoiceDate), Due: day(i.dueDate), Currency: i.currency, Total: plain(i.total), 'Of which tax': i.policy === 'opening' ? '' : plain(i.tax?.amount),
      Credited: plain(sum(s.invoiceCredits.filter(r => r.invoiceId === i.id && r.status === 'authorized'), 'total')), Paid: plain(sum(s.invoicePayments.filter(r => r.invoiceId === i.id && r.status === 'succeeded'), 'amount')),
      'Still open': plain(nativeBalance(s, i.id)), State: i.status === 'voided' ? 'void' : 'issued',
    })),
    payments: () => s.invoicePayments.filter(r => r.status === 'succeeded').map(r => ({
      Date: day(r.receivedOn ?? r.paidAt), Customer: party(r.customerId), Invoice: s.invoices.find(i => i.id === r.invoiceId)?.reference, Amount: plain(r.amount), Currency: r.currency, How: r.provider === 'recorded' ? r.paymentMethod : r.provider, Reference: r.reference ?? r.providerPaymentId,
    })),
    // The lines of an invoice add up to its total: goods and charges first, tax last.
    'invoice-lines': () => invoices.flatMap(i => [
      ...i.lines.map((l: any) => ({ SKU: l.sku, Description: l.description, Quantity: l.quantity && quantity(l.quantity), Unit: l.unit, Amount: plain(l.amount) })),
      ...i.charges.map((l: any) => ({ Description: l.description, Amount: plain(l.amount) })),
      ...(amount(i.tax?.amount ?? '0') ? [{ Description: 'Tax', Amount: plain(i.tax.amount) }] : []),
    ].map(l => ({ Invoice: i.reference, Currency: i.currency, ...l }))),
    'credit-notes': () => s.invoiceCredits.filter(r => r.status === 'authorized').map(r => ({
      'Credit note': r.reference, Invoice: s.invoices.find(i => i.id === r.invoiceId)?.reference, Customer: party(r.customerId), Date: day(r.date), Reason: r.reason, Currency: r.currency, Total: plain(r.total), 'Of which tax': plain(r.tax?.amount),
    })),
    'lots-shipped': () => s.shipments.flatMap(shipment => {
      const returns = new Set(s.returns.filter(r => r.shipmentId === shipment.id).map(r => r.id)), order = orders.get(shipment.orderId);
      const sent = new Map<string, bigint>(), back = new Map<string, bigint>();
      const add = (to: Map<string, bigint>, id: string, n: bigint) => to.set(id, (to.get(id) ?? 0n) + n);
      for (const e of s.traceEvents) {
        if (e.documentId === shipment.id) add(sent, e.identityId, -BigInt(e.quantity));
        else if (returns.has(e.documentId) && e.status === 'quarantine' && BigInt(e.quantity) > 0n) add(back, e.identityId, BigInt(e.quantity));
      }
      return [...sent].map(([id, shipped]) => {
        const lot = s.traceIdentities.find(i => i.id === id)!;
        return { Customer: order && party(order.customerId), Date: day(shipment.createdAt), Shipment: shipment.reference, Order: order?.reference, ...goods(lot.itemId), Lot: lot.lot, Serial: lot.serial, Expiry: day(lot.expiry), Shipped: format(shipped), Returned: format(back.get(id) ?? 0n) };
      });
    }),
  };
}

const headings: Record<string, string[]> = {
  products: ['SKU', 'Product', 'Unit', 'Barcode', 'Case barcode', 'Pack size', 'Category', 'Archived'],
  stock: ['SKU', 'Product', 'Unit', 'Warehouse', 'Bin', 'Status', 'Quantity', 'Unit cost USD', 'Lot', 'Serial', 'Expiry', 'Blocked'],
  customers: ['Name', 'Email', 'Contacts', 'Addresses', 'Payment terms', 'Credit limit USD', 'Resale certificates'],
  'customer-prices': ['Customer', 'SKU', 'Product', 'Unit', 'From quantity', 'Price', 'Currency', 'Valid from', 'Valid to'],
  suppliers: ['Name', 'Email'],
  'open-sales-orders': ['Order', 'Customer', 'Customer PO', 'Ship by', 'Warehouse', 'Ship to', 'SKU', 'Product', 'Unit', 'Still to ship', 'Set aside', 'Price', 'Currency'],
  'open-purchase-orders': ['Order', 'Supplier', 'Expected', 'Warehouse', 'SKU', 'Product', 'Unit', 'Still to come', 'Unit price USD'],
  invoices: ['Invoice', 'Customer', 'Order', 'Customer PO', 'Date', 'Due', 'Currency', 'Total', 'Of which tax', 'Credited', 'Paid', 'Still open', 'State'],
  payments: ['Date', 'Customer', 'Invoice', 'Amount', 'Currency', 'How', 'Reference'],
  'invoice-lines': ['Invoice', 'SKU', 'Description', 'Quantity', 'Unit', 'Amount', 'Currency'],
  'credit-notes': ['Credit note', 'Invoice', 'Customer', 'Date', 'Reason', 'Currency', 'Total', 'Of which tax'],
  'lots-shipped': ['Customer', 'Date', 'Shipment', 'Order', 'SKU', 'Product', 'Unit', 'Lot', 'Serial', 'Expiry', 'Shipped', 'Returned'],
};

/** Answers `/api/pier/lists/<name>.csv`; an empty list still carries its headings. */
export function plainListFile(s: State, path: string, at: string): Response | null {
  const name = /^\/api\/pier\/lists\/([a-z-]+)\.csv$/.exec(path)?.[1];
  if (!name || !Object.hasOwn(headings, name)) return null;
  const columns = headings[name], rows = plainLists(s, at)[name]();
  const body = [columns.map(csvCell), ...rows.map(row => columns.map(column => csvCell(row[column])))].map(cells => cells.join(',')).join('\r\n') + '\r\n';
  // The mark lets a spreadsheet read accented names correctly.
  return new Response('\ufeff' + body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="pier-${name}.csv"`, 'cache-control': 'no-store' } });
}
