import { inflowBlockedOrders, inflowOrdersMissingDates, inflowSalesBaseUnit, inflowSalesHeaders, inflowSalesPromiseDate, inflowSalesStatusProblem, type InflowSalesFile } from './import-inflow-sales';
import { customerTerms } from './import-customer-terms';
import { inflowNetPrice, openOrderTerms } from './import-order-terms';
import { validateZohoItem, zohoInventory, zohoItemFields } from './import-zoho';
import { decimal, format, fail, text } from './model';
import { canonicalJson, sha256, type SourceBundle } from './import-kit';
import { parseCSV } from './import-csv';
import { fishbowlPurchase, moveInFields, moveInFileSize, providerNames, salesHistoryKind, type ExportFile, type ExportRow } from './import-layouts';
import { reconcileMoveIn } from './import-reconcile';
import { sourcePromiseDate } from './import-normalize';
import { applyPreset } from './import-presets';
import { cin7StockWorkbook, moveInWorkbookBytes } from './import-workbook';
import { historyPeriod, normalizeHistory } from './import-sales-history';
import { agreedPrice } from './import-cin7-sales';
import { currencyCode } from './import-currency';

const usDollars = ['USD', 'US Dollar', 'US Dollars'];

type Mapped = { kind: string; payload: Record<string, string>; original: Record<string, string>; artifactHash: string; location: { artifact: string; row: number }; inflowSale?: boolean };
/** A lot and its expiry date move together or the row is refused; neither is dropped on the way. */
function openingLot(payload: Record<string, string>, original: Record<string, string>, dateFormat?: string) {
  for (const field of ['lot', 'expiry']) {
    if (payload[field]?.trim()) payload[field] = payload[field].trim();
    else delete payload[field];
  }
  if (!payload.lot && original.LotNumber?.trim()) fail('UNSUPPORTED_TRACKING', `This row holds lot ${original.LotNumber.trim()}. Map LotNumber to the lot so the stock keeps its identity.`);
  if (payload.expiry && !payload.lot) fail('TRACE_LOT', 'This row has an expiry date but no lot. Give the stock its lot in the source.');
  if (payload.expiry) payload.expiry = sourcePromiseDate(payload.expiry, dateFormat, 'expiry date');
}
export function incumbentSource(p: any) {
  if (!Object.hasOwn(providerNames, p.provider)) fail('IMPORT_PROVIDER', `Choose an inventory system: ${Object.values(providerNames).join(', ')}.`);
  if (!Array.isArray(p.files) || !p.files.length || p.files.length > 20 || p.files.some((file: unknown) => !file || typeof file !== 'object')) fail('FILES', 'Supply 1–20 original export and stock check files.');
  const zohoCatalogue = p.provider === zohoInventory.id;
  if (zohoCatalogue && (p.files.some((file: ExportFile) => !['items', 'archive'].includes(file.kind)) || !p.files.some((file: ExportFile) => file.kind === 'items')))
    fail('CSV_KIND', 'Supply a Zoho Inventory Items export. This move-in imports catalogue items only.');
  const files: ExportFile[] = p.files;
  const hasHistory = files.some(file => salesHistoryKind(file.kind));
  if (hasHistory && p.provider !== 'cin7-core') fail('IMPORT_PROVIDER', 'Shipped sales and credit history currently move in from Cin7 Core.');
  const period = hasHistory ? historyPeriod(p.exportedAt, p.cutoffTimezone, p.historyCutoffDate) : undefined;
  const historyOnly = hasHistory && files.every(file => salesHistoryKind(file.kind) || file.kind === 'archive');
  const source: SourceBundle = { records: [], artifacts: [], diagnostics: [] };
  const mapped: Mapped[] = [], coverage: any[] = [], excluded: any[] = [];
  const mappings: Omit<ExportFile, 'csv' | 'xlsxBase64'>[] = [];
  const workbooks: string[] = [];
  const issue = (code: string, message: string, location?: { artifact: string; row: number }, field?: string) => source.diagnostics.push({ severity: 'error', code, message, ...(location ? { location } : {}), ...(field ? { field } : {}) });
  for (let file of files) {
    const history = salesHistoryKind(file.kind);
    const name = text(file.name), workbook = file.xlsxBase64 !== undefined;
    if (workbook && (p.provider !== 'cin7-core' || file.csv !== undefined || file.kind !== 'positions' || file.layout)) {
      fail('SPREADSHEET', 'Workbook uploads are for original Cin7 Core stock reports only.');
    }
    const bytes = workbook ? moveInWorkbookBytes(name, file.xlsxBase64!) : new TextEncoder().encode(file.csv);
    if ((!workbook && typeof file.csv !== 'string') || bytes.length > moveInFileSize) fail(workbook ? 'IMPORT_SIZE' : 'CSV_SIZE', 'Each original file must be at most 1 MiB.');
    if (source.artifacts.some(a => a.name === name)) fail('FILES', 'Original file names must be unique.');
    const artifactHash = sha256(bytes);
    source.artifacts.push({ name, sha256: artifactHash, size: bytes.length, original: { status: 'available', base64: btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')) } });
    if (workbook) workbooks.push(name);
    try {
      const sourceRows: number[] = [];
      const report = workbook ? cin7StockWorkbook(name, bytes) : undefined;
      const all = report?.values ?? parseCSV(file.csv!, history ? sourceRows : undefined);
      if (report && file.columns === undefined) {
        const { preset, ...prepared } = applyPreset(file, report.preset, all, providerNames[p.provider]);
        file = { ...prepared, constants: { ...prepared.constants, ...file.constants }, archivedColumns: { ...prepared.archivedColumns, ...file.archivedColumns } };
      }
      if (all.length > 1002) fail('CSV_ROWS', `At most 1000 data rows per export file; this one has ${all.length - 1}. Keep the complete export as your archive and add a copy that holds only the rows to move, for example only unfulfilled orders.`);
      const mixed = file.layout === 'fishbowl-purchase';
      if (mixed && (p.provider !== 'fishbowl' || file.kind !== 'purchaseOrders')) fail('CSV_LAYOUT', 'Fishbowl purchase layout requires a Fishbowl purchase-order file.');
      const originalHeader = all[0] ?? [];
      const inflowHeaders = p.provider === 'inflow' ? inflowSalesHeaders(originalHeader) : undefined;
      const inflowSale = !!inflowHeaders && file.kind === 'orders';
      const header = inflowHeaders ?? originalHeader;
      if (!mixed && (!header.length || new Set(header).size !== header.length || header.some(h => !h))) fail('CSV_HEADERS', 'Provide unique non-empty column names.');
      const rows: ExportRow[] = mixed ? fishbowlPurchase(all) : all.slice(1).map((cells, i) => {
        const row = report?.sourceRows[i + 1] ?? (history ? sourceRows[i + 1] : i + 2);
        if (cells.length !== header.length) fail('CSV_COLUMNS', `Row ${row} has ${cells.length} cells; expected ${header.length}.`);
        return { values: Object.fromEntries(header.map((h, n) => [h, cells[n]])), headers: header, row };
      });
      const zohoItems = zohoCatalogue && file.kind === 'items';
      const allowed = zohoItems ? zohoItemFields : moveInFields[file.kind];
      if (!allowed) fail('CSV_KIND', 'Choose the export content type.');
      const columns = file.columns ?? {}, constants = file.constants ?? {};
      if (zohoItems && (columns.key !== 'Item ID' || constants.packSize !== '1' || Object.hasOwn(columns, 'packSize')))
        issue('ZOHO_ITEM_MAPPING', 'Use Zoho Item ID as the source key and one base unit per pack.', { artifact: name, row: 1 });
      if (report && (columns.quantity !== report.onHandColumn || Object.hasOwn(constants, 'quantity'))) {
        issue('MAPPING_FIELD', `Map opening quantity to the workbook’s “${report.onHandColumn}” column.`, { artifact: name, row: 1 }, 'quantity');
      }
      const hasMapping = (field: string) => !!(columns[field]?.trim() || constants[field]?.trim());
      if (history) {
        const required = file.kind === 'shippedSales'
          ? ['key', 'orderKey', 'customerKey', 'date', 'itemKey', 'quantity', 'unit']
          : ['key', 'saleKey', 'date', 'quantity'];
        for (const field of required)
          if (!hasMapping(field)) issue('HISTORY_MAPPING', `Supply a column or fixed value for history field “${field}”.`, { artifact: name, row: 1 }, field);
        if (file.kind === 'shippedSales' && !hasMapping('locationKey') && !(hasMapping('warehouse') && (hasMapping('bin') || file.blankBin?.trim())))
          issue('HISTORY_MAPPING', 'Map the ship-from bin key, or map a warehouse and supply its bin.', { artifact: name, row: 1 }, 'locationKey');
      }
      for (const field of [...Object.keys(columns), ...Object.keys(constants)]) {
        if (!allowed.includes(field)) issue('MAPPING_FIELD', `Unknown target field ${field}.`, { artifact: name, row: 1 }, field);
        if (field in columns && field in constants) issue('MAPPING_FIELD', `Choose a column or a constant for ${field}, not both.`, { artifact: name, row: 1 }, field);
      }
      const headers = [...new Set(rows.flatMap(r => r.headers).concat(header))];
      for (const [field, column] of Object.entries(columns)) if (!headers.includes(column) && !(mixed && column === '@line')) issue('MISSING_COLUMN', `Mapped column ${column} for ${field} does not exist.`, { artifact: name, row: 1 }, column);
      for (const column of headers) {
        if (mixed && ['PO', 'Item'].includes(column)) continue;
        const fields = Object.entries(columns).filter(([, c]) => c === column).map(([f]) => f);
        const reason = file.archivedColumns?.[column];
        const archived = file.kind === 'archive' ? file.archiveReason : reason;
        coverage.push({ artifact: name, column, fields, reason: archived ?? '', disposition: fields.length ? 'mapped' : archived?.trim() ? 'retained only' : 'unmapped' });
        if (!fields.length && !archived?.trim()) issue('UNMAPPED_COLUMN', `Unmapped column “${column}”. Map it or record why it stays in the retained archive.`, { artifact: name, row: 1 }, column);
      }
      for (const [number, reason] of Object.entries(file.excludedRows ?? {})) {
        if (!rows.some(row => String(row.row) === number) || !reason.trim()) issue('ROW_RETENTION', 'A retained-only row must name an existing source row and a non-empty reason.', { artifact: name, row: Number(number) || 1 });
      }
      const salesFile: InflowSalesFile = file;
      const promiseDates = Object.keys(salesFile.inflowPromiseDates ?? {});
      if (promiseDates.length) {
        const ordersMissingDates = inflowSale ? inflowOrdersMissingDates(file, rows) : new Set<string>();
        for (const order of promiseDates) {
          if (!ordersMissingDates.has(order)) issue('DATE', `Remove the reviewed promise date for ${order}: it has no included inFlow sales lines with a blank mapped promise date.`, { artifact: name, row: 1 });
        }
      }
      const documentLines = new Map<string, number>();
      const salesRows = new Map<string, number>();
      const blockedSales = inflowSale ? inflowBlockedOrders(rows) : undefined;
      for (const row of rows) {
        const location = { artifact: name, row: row.row };
        const documentField = file.kind === 'purchaseOrders' ? 'poKey' : file.kind === 'orders' ? 'orderKey' : null;
        const document = documentField ? (constants[documentField] ?? row.values[columns[documentField]] ?? '') : '';
        const ordinal = (documentLines.get(document) ?? 0) + 1;
        if (documentField && row.values['@record'] !== 'PO') documentLines.set(document, ordinal);
        const retainedReason = file.excludedRows?.[String(row.row)];
        if (retainedReason?.trim()) { excluded.push({ location, reason: text(retainedReason, 'Row retention reason'), original: row.values, ...(history ? { kind: file.kind } : {}) }); continue; }
        if (mixed && row.values['@invalid']) { issue('UNMAPPED_ROW', 'Unrecognized Fishbowl record or missing PO/Item header.', location); continue; }
        if (file.kind === 'archive') { excluded.push({ location, reason: text(file.archiveReason), original: row.values }); continue; }
        if (mixed && row.values['@record'] === 'PO') continue;
        try {
          if (zohoItems) validateZohoItem(row.values);
          else if (!history) {
            if (inflowSale) {
              const problem = inflowSalesStatusProblem(row.values);
              if (problem) fail('OPEN_DOCUMENT', problem);
              const blocked = blockedSales?.get(row.values.OrderNumber);
              if (blocked) fail('OPEN_DOCUMENT', `CSV row ${blocked.row} has an incompatible status for this inFlow order. ${blocked.problem}`);
              const fingerprint = JSON.stringify(row.values);
              const previousRow = salesRows.get(fingerprint);
              if (previousRow !== undefined) fail('DUPLICATE', `This inFlow sales line repeats CSV row ${previousRow}. Reconcile the two rows and retain any confirmed duplicate with a reason.`);
              salesRows.set(fingerprint, row.row);
            }
            if (mixed && row.values.Status !== '20') fail('OPEN_DOCUMENT', 'Only issued Fishbowl POs (Status 20) may become expected receipts.');
            if (mixed && row.values.POItemTypeID !== '10') fail('UNSUPPORTED_ROW', 'Only Fishbowl purchase item type 10 maps to an open stock purchase line. Retain other line types separately.');
            if (!inflowSale && row.values.InventoryStatus && row.values.InventoryStatus !== 'Unfulfilled' && file.quantityMeaning !== 'ordered-less-fulfilled') fail('OPEN_DOCUMENT', 'This inFlow row is not wholly unfulfilled. Map ordered and fulfilled quantities from reviewed evidence, or retain this row without importing it and record why.');
            if (p.provider === 'inflow' && row.values.IsCancelled?.trim().toUpperCase() === 'TRUE') fail('OPEN_DOCUMENT', 'A cancelled inFlow line cannot become expected stock. Retain this row without importing it and record the cancellation.');
            if (row.values.PartType && row.values.PartType !== 'Inventory' && file.kind === 'items') fail('UNSUPPORTED_ROW', 'Only inventory parts are supported in this opening-stock mapping.');
            if (row.values.ItemType && row.values.ItemType !== 'Stockable' && file.kind === 'items') fail('UNSUPPORTED_ROW', 'Only stockable inFlow products are supported in this opening-stock mapping.');
            if (p.provider === 'cin7-core' && file.kind === 'items') {
              const type = row.values.Type ?? row.values['Product Type'];
              const costing = row.values.CostingMethod ?? row.values['Costing Method'] ?? '';
              if (type && type.trim().toLowerCase() !== 'stock') fail('UNSUPPORTED_ROW', 'Only Cin7 Core Stock products can become Pier items.');
              if (/batch|serial/i.test(costing)) fail('UNSUPPORTED_TRACKING', 'A Cin7 Core batch- or serial-costed product needs separate reconciliation.');
            }
            if (p.provider === 'cin7-core' && file.kind === 'positions' && ['Batch', 'Batch/Serial', 'Batch/Serial #', 'Expiry Date'].some(field => row.values[field]?.trim())) fail('UNSUPPORTED_TRACKING', 'A Cin7 Core batch, serial number or expiry date cannot be opened as untracked stock. Retain and reconcile this row separately.');
            if ((file.kind === 'items' && row.values.TrackSerials?.trim().toUpperCase() === 'TRUE') || Object.entries(row.values).some(([field, value]) => (field.startsWith('Tracking-') || ['Serial', 'ProductSerials'].includes(field)) && value.trim())) fail('UNSUPPORTED_TRACKING', 'Populated lot/serial tracking cannot be opened as untracked stock. Retain and reconcile these rows separately.');
            // A party's trading currency is not an amount; it stays in the original.
            if (!['suppliers', 'customers'].includes(file.kind)) for (const field of ['Currency', 'CurrencyCode', 'CurrencyName']) {
              const currency = row.values[field];
              if (columns.currency !== field && currency && !usDollars.includes(currency)) fail('CURRENCY', `Source ${field} is ${currency}; provide independently reviewed USD values before cutover${file.kind === 'purchaseOrders' ? `, or map ${field} to the source currency and enter its USD rate` : ''}.`);
            }
          }
          const payload: Record<string, string> = { ...constants };
          for (const [field, column] of Object.entries(columns)) payload[field] = row.values[column] ?? '';
          if (file.kind === 'items') {
            // inFlow names a product in ProductName; its Description is optional.
            if (p.provider === 'inflow' && columns.name === 'Description' && !payload.name?.trim()) payload.name = row.values.ProductName ?? '';
            text(payload.key, 'Stable product identity'); text(payload.sku, 'SKU'); text(payload.name, 'Product name'); text(payload.unit, 'Base unit'); decimal(payload.packSize, true);
            if (payload.salesPrice?.trim()) decimal(payload.salesPrice);
            else delete payload.salesPrice;
            const tracked = payload.lotTracking?.trim().toUpperCase();
            if (tracked && !['TRUE', 'FALSE'].includes(tracked)) fail('TRACE_POLICY', 'Lot tracking must be TRUE, FALSE or blank.');
            if (tracked === 'TRUE') payload.lotTracking = tracked;
            else delete payload.lotTracking;
          }
          if (file.kind === 'positions') openingLot(payload, row.values, file.dateFormat);
          if (['positions', 'controls', 'shippedSales'].includes(file.kind) && !payload.bin?.trim() && file.blankBin?.trim()) payload.bin = file.blankBin.trim();
          if ((file.kind === 'positions' || file.kind === 'controls' || (file.kind === 'shippedSales' && (payload.warehouse || payload.bin))) && !payload.locationKey) {
            payload.locationKey = JSON.stringify([text(payload.warehouse, 'Warehouse'), text(payload.bin, 'Bin')]);
          }
          if (history && period) normalizeHistory(file.kind, payload, file.dateFormat, period);
          if (file.kind === 'purchaseOrders' || file.kind === 'orders') {
            text(document, 'Document identity');
            // Only a non-USD line names its currency, so USD rows keep the identity they were imported with.
            if (!payload.currency?.trim() || usDollars.includes(payload.currency.trim())) delete payload.currency;
            else payload.currency = currencyCode(payload.currency, `Row ${row.row} of ${name}`);
            if (file.lineIdentity === 'document-ordinal' && !payload.key) payload.key = `${document}:line:${ordinal}`;
            if (!payload.warehouse?.trim()) delete payload.warehouse;
            const ordered = payload.quantity;
            if (!['remaining', 'ordered-less-fulfilled'].includes(file.quantityMeaning ?? '')) fail('OPEN_QUANTITY', 'State whether the source quantity is remaining, or ordered less fulfilled.');
            if (file.quantityMeaning === 'ordered-less-fulfilled' && payload.fulfilled === undefined) fail('OPEN_QUANTITY', 'Map the fulfilled quantity before computing remaining demand.');
            if (file.quantityMeaning === 'ordered-less-fulfilled') {
              const remaining = decimal(payload.quantity) - decimal(payload.fulfilled);
              if (remaining < 0n) fail('OPEN_QUANTITY', 'Fulfilled quantity exceeds ordered quantity. Reconcile this source line before importing it.');
              payload.quantity = format(remaining);
            }
            if (decimal(payload.quantity) <= 0n) fail('OPEN_DOCUMENT', 'This line has no remaining open quantity. Retain it without importing it and record that it is complete.');
            payload.promiseDate = inflowSale
              ? inflowSalesPromiseDate(file, row.values, payload.promiseDate ?? '')
              : sourcePromiseDate(payload.promiseDate ?? '', file.dateFormat);
            if (file.kind === 'orders') {
              openOrderTerms(payload);
              // A line amount in the source is for the ordered quantity, also when part of it has shipped.
              if (inflowSale) inflowNetPrice(payload, row.values, ordered);
              const price = agreedPrice(p.provider === 'cin7-core' ? row.values : {}, ordered, payload.price);
              if (price !== undefined) payload.price = price;
            }
          }
          if (file.kind === 'customers' || file.kind === 'suppliers') customerTerms(payload);
          mapped.push({ kind: file.kind, payload, original: row.values, artifactHash, location, inflowSale });
        } catch (error) {
          if (history) excluded.push({ kind: file.kind, location, reason: (error as Error).message, original: row.values });
          else issue((error as any).code ?? 'MAPPING', (error as Error).message, location);
        }
      }
    } catch (error) { issue((error as any).code ?? 'CSV', (error as Error).message, { artifact: name, row: 1 }); }
    const { csv, xlsxBase64, ...mapping } = file;
    mappings.push(mapping);
  }
  const items = new Map(mapped.filter(r => r.kind === 'items').map(r => [r.payload.key, r]));
  const seen = new Set<string>(), positions = new Set<string>();
  const lotted = new Set([
    ...mapped.filter(r => r.kind === 'items' && r.payload.lotTracking).map(r => r.payload.key),
    ...mapped.filter(r => r.kind === 'positions' && r.payload.lot).map(r => r.payload.itemKey),
  ]);
  const lotExpiry = new Map<string, string>();
  const derivedLocations = new Set<string>();
  for (const row of mapped.filter(r => r.kind === 'positions' && r.payload.warehouse && r.payload.bin)) {
    const payload = { key: row.payload.locationKey, name: row.payload.bin, warehouse: row.payload.warehouse, kind: 'bin' };
    if (derivedLocations.has(payload.key)) continue;
    derivedLocations.add(payload.key);
    if (!mapped.some(r => r.kind === 'locations' && r.payload.key === payload.key)) mapped.push({ ...row, kind: 'locations', payload });
  }
  for (const row of mapped.filter(r => r.kind !== 'controls')) {
    try {
      const payload = { ...row.payload }, kind = ['suppliers', 'customers'].includes(row.kind) ? 'parties' : row.kind;
      if (row.kind === 'suppliers' || row.kind === 'customers') { payload.key = `${row.kind}:${text(payload.key)}`; payload.kind = row.kind === 'suppliers' ? 'supplier' : 'customer'; }
      if (kind === 'purchaseOrders') payload.supplierKey = `suppliers:${text(payload.supplierKey)}`;
      if (kind === 'orders') payload.customerKey = `customers:${text(payload.customerKey)}`;
      if (['positions', 'orders', 'purchaseOrders'].includes(kind)) {
        const product = items.get(payload.itemKey), item = product?.payload;
        // Unit/cost joins are exact source-key joins, never SKU/name fuzzy matches.
        if (row.inflowSale && payload.unit === '') payload.unit = inflowSalesBaseUnit(product);
        if (!('unit' in payload) && item) payload.unit = item.unit;
        if (item && payload.unit !== item.unit) fail('UNIT', `Source unit “${payload.unit}” for ${payload.itemKey} does not match its base unit “${item.unit}”. Provide reviewed quantities and per-base-unit prices in that base unit, or retain this row without importing it. Pier does not infer purchase-pack conversions.`);
        if (kind === 'positions' && !('cost' in payload) && item?.openingCost !== undefined) payload.cost = item.openingCost;
      }
      // Name the field and its source column instead of a bare number-format refusal.
      // A mapped cost column with an empty cell means the source never knew the cost.
      if (kind === 'positions' && payload.cost !== undefined) payload.cost = payload.cost.trim();
      if (kind === 'positions' && (items.has(payload.itemKey) || 'cost' in row.payload) && payload.cost !== '' && !/^\d{1,10}(\.\d{1,6})?$/.test(payload.cost ?? '')) fail('COST', payload.cost ? `Unit cost “${payload.cost}” for ${payload.itemKey} is not a plain number with at most 6 decimal places.` : `${payload.itemKey} has no unit cost. Map the cost column: Unit Cost on the stock file, or the product file's average cost (AverageCost in Cin7 Core).`);
      if (kind === 'positions' && lotted.has(payload.itemKey) && !payload.lot && decimal(payload.quantity) > 0n) fail('TRACE_LOT', `${payload.itemKey} is kept in lots. Give this row the lot printed on the stock.`);
      if (kind === 'positions' && payload.lot) {
        const identity = JSON.stringify([payload.itemKey, payload.lot]), expiry = payload.expiry ?? '';
        if (lotExpiry.has(identity) && lotExpiry.get(identity) !== expiry) fail('TRACE_IDENTITY', `Lot ${payload.lot} of ${payload.itemKey} has more than one expiry date in this file. Correct the source.`);
        lotExpiry.set(identity, expiry);
      }
      const position = JSON.stringify([payload.itemKey, payload.locationKey, payload.status, ...(payload.lot ? [payload.lot] : [])]);
      if (kind === 'positions' && !('key' in payload)) payload.key = position;
      text(payload.key, 'Stable source key');
      if (kind === 'positions') {
        if (positions.has(position)) fail('DUPLICATE', `Multiple source rows name ${payload.itemKey} in the same bin and status${payload.lot ? ` with lot ${payload.lot}` : ''}. Reconcile the source before opening stock.`);
        positions.add(position);
      }
      const identity = `${kind}:${payload.key}`;
      if (seen.has(identity)) fail('DUPLICATE', `Duplicate ${identity}.`);
      seen.add(identity);
      source.records.push({ namespace: text(p.namespace), kind, sourceId: payload.key, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: row.artifactHash, location: row.location });
    } catch (error) { issue((error as any).code ?? 'MAPPING', (error as Error).message, row.location); }
  }
  const controls = zohoCatalogue || historyOnly ? [] : reconcileMoveIn(source, mapped.filter(r => r.kind === 'controls'));
  return { source, review: { provider: p.provider, coverage, excluded, controls, ...(period ? { historyPeriod: period, historyOnly } : {}), mappings, ...(workbooks.length ? { workbooks } : {}), sourceRows: mapped.map(row => ({ kind: row.kind, location: row.location, original: row.original, mapped: row.payload })) } };
}
