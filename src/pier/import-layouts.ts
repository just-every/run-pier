import { fail } from './model';
import { zohoInventory } from './import-zoho';
/** Reviewed target fields; vendor column names are explicit inputs, never guessed. */
export const moveInFields: Record<string, string[]> = {
  items: ['key', 'sku', 'name', 'barcode', 'unit', 'packSize', 'openingCost'],
  locations: ['key', 'name', 'warehouse', 'kind'],
  suppliers: ['key', 'name'],
  customers: ['key', 'name'],
  positions: ['key', 'itemKey', 'locationKey', 'status', 'quantity', 'unit', 'cost', 'warehouse', 'bin'],
  orders: ['key', 'orderKey', 'customerKey', 'itemKey', 'quantity', 'fulfilled', 'unit', 'promiseDate'],
  purchaseOrders: ['key', 'poKey', 'supplierKey', 'itemKey', 'quantity', 'fulfilled', 'unit', 'price', 'promiseDate'],
  shippedSales: ['key', 'orderKey', 'invoiceNumber', 'customerKey', 'channel', 'channelOrderId', 'locationKey', 'warehouse', 'bin', 'date', 'itemKey', 'quantity', 'unit', 'price', 'currency', 'cost', 'salesRep'],
  salesCredits: ['key', 'saleKey', 'creditNumber', 'date', 'quantity', 'unit', 'price', 'currency', 'cost'],
  controls: ['locationKey', 'warehouse', 'bin', 'unit', 'quantity', 'value'],
  archive: [],
};
export const providerNames: Record<string, string> = { 'cin7-core': 'Cin7 Core', inflow: 'inFlow Inventory', fishbowl: 'Fishbowl Warehouse', [zohoInventory.id]: zohoInventory.name };
export const moveInFileSize = 1024 * 1024;
export type ExportFile = { name: string; kind: string; csv?: string; xlsxBase64?: string; columns?: Record<string, string>; constants?: Record<string, string>; archivedColumns?: Record<string, string>; archiveReason?: string; layout?: string; dateFormat?: string; lineIdentity?: string; quantityMeaning?: string; blankBin?: string; excludedRows?: Record<string, string> };
export const salesHistoryKind = (kind: string) => kind === 'shippedSales' || kind === 'salesCredits';
export type ExportRow = { values: Record<string, string>; row: number; headers: string[] };

// The native report can carry both the order date and the line date under
// FulfillmentDate. Keep the established line mapping and identify the PO copy.
export const fishbowlOrderDate = 'PO.FulfillmentDate';
export function fishbowlHeaders(rows: string[][]) {
  const purchase = rows.find(row => row[0] === 'PO' && row[1] === 'PONum') ?? [];
  const item = rows.find(row => row[0] === 'Item' && row[1] === 'POItemTypeID') ?? [];
  return {
    purchase: purchase.map(column => column === 'FulfillmentDate' && item.includes(column) ? fishbowlOrderDate : column),
    item,
  };
}

/** Fishbowl's native PO file has two header/record shapes, not a flat table. */
export function fishbowlPurchase(rows: string[][]): ExportRow[] {
  const out: ExportRow[] = [];
  let poHeader: string[] = [], itemHeader: string[] = [], po: Record<string, string> = {}, line = 0;
  const sections = fishbowlHeaders(rows);
  const shared = sections.purchase.find(column => sections.item.includes(column));
  if (shared) fail('CSV_HEADERS', `Fishbowl PO and Item sections both contain “${shared}”. Give the fields distinct names before mapping.`);
  for (const [index, cells] of rows.entries()) {
    const purchaseHeader = cells[0] === 'PO' && cells[1] === 'PONum';
    if (purchaseHeader || (cells[0] === 'Item' && cells[1] === 'POItemTypeID')) {
      const header = purchaseHeader ? sections.purchase : sections.item;
      if (cells.some(column => !column.trim() || column.startsWith('@') || column === fishbowlOrderDate)
          || new Set(cells).size !== cells.length)
        fail('CSV_HEADERS', `Fishbowl header row ${index + 1} needs distinct, non-empty source columns without reserved names.`);
      const original = rows.find(row => row[0] === cells[0] && row[1] === cells[1])!;
      if (cells.length !== original.length || cells.some((column, n) => column !== original[n]))
        fail('CSV_HEADERS', `Fishbowl header row ${index + 1} changes the section layout.`);
      if (purchaseHeader) poHeader = header;
      else itemHeader = header;
      continue;
    }
    if (cells[0] === 'PO' && poHeader.length) {
      if (cells.length !== poHeader.length) fail('CSV_COLUMNS', `Fishbowl PO row ${index + 1} has a different number of cells from its header.`);
      po = Object.fromEntries(poHeader.map((h, n) => [h, cells[n] ?? ''])); line = 0;
      // Header evidence remains accounted for by the following item rows.
      out.push({ values: { ...po, '@record': 'PO' }, row: index + 1, headers: poHeader });
    } else if (cells[0] === 'Item' && itemHeader.length && po.PONum) {
      if (cells.length !== itemHeader.length) fail('CSV_COLUMNS', `Fishbowl item row ${index + 1} has a different number of cells from its header.`);
      line++;
      out.push({ values: { ...po, ...Object.fromEntries(itemHeader.map((h, n) => [h, cells[n] ?? ''])), '@line': `${po.PONum}:line:${line}`, '@record': 'Item' }, row: index + 1, headers: [...new Set([...poHeader, ...itemHeader])] });
    } else out.push({ values: { '@invalid': cells.join(',') }, row: index + 1, headers: [] });
  }
  return out;
}
