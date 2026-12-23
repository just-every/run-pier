import { fail } from './model';
import type { ExportFile, ExportRow } from './import-layouts';
import { sourcePromiseDate } from './import-normalize';

const unnamedColumn = 'Unnamed inFlow address column';
const signature = ['OrderNumber', 'InventoryStatus', 'Customer', 'ProductName', 'ProductQuantity', 'IsQuote', 'IsCancelled'];

export type InflowSalesFile = ExportFile & { inflowPromiseDates?: Record<string, string> };

export const inflowSalesPreset = {
  id: 'sales-orders',
  label: 'Sales orders',
  kind: 'orders',
  layout: 'inflow-sales',
  signature: signature.map(column => [column]),
  columns: {
    orderKey: ['OrderNumber'],
    customerKey: ['Customer'],
    itemKey: ['ProductName'],
    quantity: ['ProductQuantity'],
    unit: ['ProductQuantityUoM'],
    promiseDate: ['RequestedShipDate'],
    price: ['ProductUnitPrice'],
    customerPO: ['PONumber'],
    shipAddress1: ['ShippingAddress1'],
    shipAddress2: ['ShippingAddress2'],
    shipCity: ['ShippingCity'],
    shipState: ['ShippingState'],
    shipPostalCode: ['ShippingPostalCode'],
    shipCountry: ['ShippingCountry'],
  },
  lineIdentity: 'document-ordinal',
  quantityMeaning: 'remaining',
  dateFormat: 'M/D/YYYY',
  reasons: {
    [unnamedColumn]: 'The inFlow export has an unnamed field between billing and shipping; it stays in the original.',
    InventoryStatus: 'Only wholly unfulfilled sales orders can become open demand.',
    IsQuote: 'Quotes stay in the original and cannot reserve stock.',
    IsCancelled: 'Cancelled orders stay in the original and cannot reserve stock.',
    ProductDiscount: 'A discounted line opens at the net unit price of its ProductSubtotal.',
    ProductSubtotal: 'Checked when a line has a discount; Pier multiplies quantity and unit price.',
  },
};

/** Name the vendor's empty address header for mapping and coverage. The retained CSV stays byte-for-byte. */
export function inflowSalesHeaders(header: string[]): string[] | undefined {
  if (!signature.every(column => header.includes(column))) return;
  return header.map((column, index) =>
    !column && header[index - 1] === 'BillingAddressRemarks' && header[index + 1] === 'ShippingAddress1'
      ? unnamedColumn
      : column,
  );
}

export function inflowSalesStatusProblem(values: Record<string, string>) {
  for (const [field, description] of [['IsQuote', 'quoted'], ['IsCancelled', 'cancelled']]) {
    const flag = values[field].trim().toUpperCase();
    if (flag === 'TRUE') return `A ${description} inFlow order cannot become open demand. Retain it with a reason.`;
    if (flag && flag !== 'FALSE') return `${field} must be TRUE, FALSE or blank. Check the order in inFlow.`;
  }
  if (values.InventoryStatus.trim() !== 'Unfulfilled')
    return 'Only Unfulfilled inFlow sales orders can use ProductQuantity as remaining demand. Retain started or fulfilled orders with a reason.';
}

/** Lines inFlow itself calls finished, cancelled or quoted, with the reason to keep. Started orders need a person. */
export function inflowFinishedRows(rows: string[][]): Record<string, string> {
  const [header = [], ...lines] = rows;
  const at = (name: string) => header.indexOf(name);
  if (at('OrderNumber') < 0 || at('InventoryStatus') < 0) return {};
  const flagged = (cells: string[], name: string) => (cells[at(name)] ?? '').trim().toUpperCase() === 'TRUE';
  return Object.fromEntries(lines.flatMap((cells, index) => {
    const reason = flagged(cells, 'IsCancelled') ? 'Cancelled in inFlow.' : flagged(cells, 'IsQuote') ? 'Quote in inFlow.'
      : cells[at('InventoryStatus')]?.trim() === 'Fulfilled' ? 'Fulfilled in inFlow before the move.' : '';
    return reason ? [[String(index + 2), reason]] : [];
  }));
}

export function inflowBlockedOrders(rows: ExportRow[]) {
  const blocked = new Map<string, { row: number; problem: string }>();
  for (const { values, row } of rows) {
    const problem = inflowSalesStatusProblem(values);
    if (problem && values.OrderNumber.trim() && !blocked.has(values.OrderNumber)) blocked.set(values.OrderNumber, { row, problem });
  }
  return blocked;
}

export function inflowSalesPromiseDate(file: InflowSalesFile, values: Record<string, string>, mappedDate: string) {
  const dates = file.inflowPromiseDates;
  const reviewed = dates && Object.hasOwn(dates, values.OrderNumber) ? dates[values.OrderNumber] : '';
  if (!mappedDate.trim() && reviewed) return sourcePromiseDate(reviewed);
  return sourcePromiseDate(mappedDate, file.dateFormat);
}

export function inflowOrdersMissingDates(file: ExportFile, rows: ExportRow[]) {
  const column = file.columns?.promiseDate ?? '';
  return new Set(rows.filter(({ row, values }) =>
    !file.excludedRows?.[row]?.trim() && values.OrderNumber?.trim() &&
    !(file.constants?.promiseDate ?? values[column] ?? '').trim() &&
    values.InventoryStatus?.trim() === 'Unfulfilled' &&
    ![values.IsQuote, values.IsCancelled].some(flag => flag?.trim().toUpperCase() === 'TRUE'),
  ).map(({ values }) => values.OrderNumber));
}

export function inflowSalesBaseUnit(product: { payload: Record<string, string>; original: Record<string, string> } | undefined) {
  // In the vendor export, a blank UOM can mean the product has no separate sales unit.
  if (product?.original.SalesUom === '') return product.payload.unit;
  return fail('UNIT', 'ProductQuantityUoM is blank. Supply Product Details with no separate SalesUom, or map the base unit after reviewing the source quantity.');
}
