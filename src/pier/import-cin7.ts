import { parseApiJson } from '../modules/import-kit/src/readers/numeric-lexemes';
import type { Json, SourceLocation } from '../modules/import-kit/src/types';
import { canonicalJson, sha256, type SourceBundle } from './import-kit';
import { amount } from './money';
import { decimal, fail, format, text } from './model';
import { sourcePromiseDate } from './import-normalize';
import { parseCSV } from './import-csv';
import { reconcileMoveIn } from './import-reconcile';

export const cin7Format = 'cin7-core-api-v2';
const lists = { product: ['Products', 'items'], customer: ['CustomerList', 'customers'], supplier: ['SupplierList', 'suppliers'],
  'ref/location': ['LocationList', 'warehouses'], 'ref/productavailability': ['ProductAvailabilityList', 'positions'],
  saleList: ['SaleList', 'orders'], purchaseList: ['PurchaseList', 'purchaseOrders'] } as const;
type ListEndpoint = keyof typeof lists;
type JsonObject = Record<string, Json>;
type InputFile = { name: string; endpoint: string; json: string };
type Entry = { value: JsonObject; location: SourceLocation; hash: string; id: string };
type Tally = { in: number; carried: number; reportedNotCarried: number };
type Reason = { kind: string; sourceId: string; location: SourceLocation; reason: string };

function object(input: Json | undefined): JsonObject {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('CIN7_SHAPE', 'Expected a Cin7 JSON object.');
  return input;
}
function list(input: Json | undefined): Json[] {
  if (!Array.isArray(input)) return fail('CIN7_SHAPE', 'Expected a Cin7 JSON array.');
  return input;
}
function nested(input: Json | undefined) { return input == null ? [] : list(input); }
function day(input: Json | undefined) {
  const value = text(input, 'Cin7 promise date');
  if (value.length > 10 && (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value) ||
      !Number.isFinite(Date.parse(value.endsWith('Z') || /[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z'))))
    fail('DATE', 'Use a Cin7 ISO calendar date or timestamp.');
  return sourcePromiseDate(value.slice(0, 10));
}
const hasValue = (v: Json) => v !== null && v !== '' && (!Array.isArray(v) || v.length > 0);
const numberFields = new Set(['Total', 'Page', 'AverageCost', 'CartonQuantity', 'OnHand', 'Allocated', 'Available', 'InTransit', 'OnOrder',
  'Quantity', 'Price', 'TotalBeforeTax', 'InvoiceAmount', 'PaidAmount', 'CombinedPaymentTotal', 'SaleInvoicesTotalAmount', 'Discount', 'Tax', 'BackorderQuantity', 'CreditLimit']);
const contactFields = ['ID', 'Name', 'Email', 'Phone', 'MobilePhone', 'JobTitle', 'Fax', 'Website', 'Comment', 'Default'];
const addressFields = ['ID', 'Type', 'DefaultForType', 'Line1', 'Line2', 'City', 'State', 'Postcode', 'Country'];
const arrayReasons: Record<string, [string, string]> = {
  Prepayments: ['prepayments', 'Prepayments cannot be posted as unpaid opening commitments.'],
  Payments: ['payments', 'Historical payments have no opening-order mapping.'],
  Refunds: ['refunds', 'Historical refunds have no opening-order mapping.'],
  Attachments: ['attachments', 'Attachment links stay in the original. Pier has no verified copy of the referenced bytes.'],
  Movements: ['historicMovements', 'Historical movements cannot become opening stock postings.'],
  InventoryMovements: ['historicMovements', 'Historical movements cannot become opening stock postings.'],
  Fulfilments: ['fulfilments', 'Historic or draft fulfilments have no opening-order mapping.'],
  Invoices: ['invoices', 'Invoice and payment history has no opening-order mapping.'],
  Invoice: ['invoices', 'Invoice and payment history has no opening-order mapping.'],
  CreditNotes: ['creditNotes', 'Credit history has no opening-order mapping.'],
  CreditNote: ['creditNotes', 'Credit history has no opening-order mapping.'],
  Transactions: ['transactions', 'Historical transactions have no opening-stock mapping.'],
  Suppliers: ['supplierTerms', 'Supplier-item defaults and price terms require a separate reviewed mapping.'],
  ReorderLevels: ['reorderLevels', 'Warehouse reorder settings require a separate reviewed mapping.'],
  BillOfMaterialsProducts: ['billOfMaterialLines', 'Assembly components do not open as ordinary stock movements.'],
  BillOfMaterialsServices: ['billOfMaterialLines', 'Assembly services do not open as ordinary stock movements.'],
  ProductPrices: ['customerPrices', 'Customer price tiers require a separate reviewed mapping.'],
  CustomPrices: ['customerPrices', 'Customer price tiers require a separate reviewed mapping.'],
  PutAway: ['putAwayTasks', 'Historical put-away tasks do not become opening stock operations.'],
  ManualJournals: ['manualJournals', 'Historical journal entries do not become opening stock operations.'],
  Addresses: ['addresses', 'No active destination profile for this address.'],
  Contacts: ['contacts', 'No active destination profile for this contact.'],
};

function equalAmount(value: Json | undefined, expected: bigint) {
  return value === undefined || (typeof value === 'string' && /^\d{1,20}(?:\.\d{1,12})?$/.test(value) && amount(value) === expected);
}

function totalsMatch(order: JsonObject, lines: Entry[]) {
  let total = 0n;
  for (const { value: line } of lines) {
    const extended = decimal(line.Quantity, true) * decimal(line.Price);
    if (!equalAmount(line.Total, extended)) return false;
    total += extended;
  }
  return equalAmount(order.Total, total) && equalAmount(order.TotalBeforeTax, total) && equalAmount(order.Tax, 0n);
}

function hasFinancialHistory(v: JsonObject) {
  const active = (key: string, empty: string[]) => v[key] != null && !empty.includes(String(v[key]));
  if (active('CombinedPaymentStatus', ['UNPAID', 'NOT AVAILABLE']) ||
      active('CombinedInvoiceStatus', ['NOT AVAILABLE', 'NOT INVOICED']) ||
      active('InvoiceStatus', ['NOT AVAILABLE']) || v.InvoiceNumber || v.CreditNoteNumber ||
      ['PaidAmount', 'InvoiceAmount', 'SaleInvoicesTotalAmount', 'CombinedPaymentTotal'].some(k => !equalAmount(v[k], 0n))) return true;
  for (const key of ['Invoices', 'Invoice', 'CreditNotes', 'CreditNote']) {
    const value = v[key];
    const documents = value == null ? [] : Array.isArray(value) ? value : [value];
    if (documents.map(object).some(d => d.Status !== 'NOT AVAILABLE' || nested(d.Payments).length || nested(d.Refunds).length)) return true;
  }
  return ['Order', 'Quote'].some(k => v[k] != null && nested(object(v[k]).Prepayments).length > 0);
}

function fulfilmentStarted(v: JsonObject) {
  return [['CombinedPickingStatus', 'NOT PICKED'], ['CombinedPackingStatus', 'NOT PACKED'], ['CombinedShippingStatus', 'NOT SHIPPED']]
    .some(([key, idle]) => v[key] != null && v[key] !== 'NOT AVAILABLE' && v[key] !== idle);
}

/** Takes saved GET response bodies only. The adapter never requests a source URL. */
export function cin7Source(p: { namespace: string; cutoffTimezone: string; exportedAt: string; files: InputFile[]; controls: { csv: string; name: string } }) {
  if (!Array.isArray(p.files) || !p.files.length || p.files.length > 250) fail('FILES', 'Supply 1–250 saved Cin7 response files.');
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(p.exportedAt) || !Number.isFinite(Date.parse(p.exportedAt)))
    fail('CIN7_CUTOFF', 'Supply the export cutoff as an ISO timestamp with an explicit timezone offset.');
  const namespace = text(p.namespace), source: SourceBundle = { records: [], artifacts: [], diagnostics: [] };
  const counts: Record<string, Tally> = Object.create(null), excluded: Reason[] = [];
  const fields = new Map<string, { kind: string; field: string; reason: string; affectedRows: number }>();
  const identities = new Set<string>(), stock = new Set<string>();
  const products = new Map<string, { sku: string; unit: string; cost: string; archived: boolean }>();
  const bins = new Map<string, string>(), binNames = new Set<string>(), warehouses = new Set<string>();
  const parties = { customers: new Set<string>(), suppliers: new Set<string>() };
  const pages = new Map<string, { entries: Entry[]; pages: Set<number>; total: number }>();
  const details = { sale: [] as Entry[], purchase: [] as Entry[] };
  let settings: Entry | undefined;
  const tally = (kind: string) => counts[kind] ??= { in: 0, carried: 0, reportedNotCarried: 0 };
  const carried = (kind: string) => { tally(kind).in++; tally(kind).carried++; };
  function exclude(kind: string, entry: Entry, reason: string) {
    tally(kind).in++; tally(kind).reportedNotCarried++;
    excluded.push({ kind, sourceId: entry.id, location: entry.location, reason });
  }
  function field(kind: string, key: string, reason: string) {
    const identity = JSON.stringify([kind, key, reason]);
    const result = fields.get(identity) ?? { kind, field: key, reason, affectedRows: 0 };
    result.affectedRows++;
    fields.set(identity, result);
  }
  function entry(value: Json, parent: { location: SourceLocation; hash: string }, suffix: string): Entry {
    const location = { ...parent.location, pointer: (parent.location.pointer ?? '') + suffix };
    const row = object(value);
    const identity = row.ID ?? row.SaleID ?? row.TaskID;
    return { value: row, location, hash: parent.hash, id: typeof identity === 'string' && identity ? identity : `${location.artifact}#${location.pointer}` };
  }
  function children(parent: Entry, key: string) {
    return nested(parent.value[key]).map((value, index) => entry(value, parent, `/${key}/${index}`));
  }
  function coverage(kind: string, row: Entry, mapped: string[]) {
    for (const [key, value] of Object.entries(row.value)) {
      if (mapped.includes(key) || !hasValue(value)) continue;
      const rule = Object.hasOwn(arrayReasons, key) ? arrayReasons[key] : undefined;
      const reason = rule?.[1] ?? 'This field stays in the original because the opening mapping has no equivalent.';
      const childKind = rule?.[0] ?? `${kind}.${key}`;
      const pointer = '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
      if (Array.isArray(value) && value.every(child => child && typeof child === 'object' && !Array.isArray(child))) {
        for (const [index, child] of value.entries()) {
          const record = entry(child, row, pointer + '/' + index);
          exclude(childKind, record, reason);
          coverage(childKind, record, []);
        }
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        const record = entry(value, row, pointer);
        if (rule && value.Status !== 'NOT AVAILABLE') exclude(childKind, record, reason);
        else field(kind, key, reason);
        coverage(childKind, record, []);
      } else field(kind, key, key === 'MarketingConsent' || key === 'IncludeInEmail'
        ? 'Source communication preference is retained. The import creates no subscription or delivery permission.'
        : reason);
    }
  }
  function add(kind: string, key: string, payload: Record<string, string>, row: Entry) {
    const identity = `${kind}:${key}`;
    if (identities.has(identity)) fail('DUPLICATE', 'The same native source identity was mapped more than once.');
    identities.add(identity);
    source.records.push({ namespace, kind, sourceId: key, payload, payloadHash: sha256(canonicalJson(payload)),
      artifactHash: row.hash, location: row.location });
  }
  function inspect(kind: string, row: Entry, work: () => void) {
    const previousCount = tally(kind).in;
    try { work(); }
    catch (error) {
      const e = error as Error & { code?: string };
      if (tally(kind).in === previousCount) exclude(kind, row, e.message);
      source.diagnostics.push({ severity: 'error', code: e.code ?? 'CIN7_ROW', message: e.message, kind, sourceId: row.id, location: row.location });
    }
  }
  const originals = new Set<string>();
  function retain(name: string, body: string) {
    if (originals.has(name)) fail('FILES', 'Original file names must be unique.');
    originals.add(name);
    const bytes = new TextEncoder().encode(body);
    if (bytes.length > 1024 * 1024) fail('SIZE', 'Each Cin7 response or stock check must be at most 1 MiB.');
    const hash = sha256(bytes);
    source.artifacts.push({ name, sha256: hash, size: bytes.length, original: { status: 'available', base64: btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')) } });
    return hash;
  }
  const control = p.controls;
  if (typeof control?.csv !== 'string') fail('CONTROL_REQUIRED', 'Supply the independent stock check CSV.');
  const controlHash = retain(text(control.name), control.csv);
  const identitiesByEndpoint = new Map<string, Set<string>>();
  for (const file of p.files) {
    if (typeof file?.json !== 'string') fail('CIN7_SHAPE', 'Supply the untouched Cin7 response as JSON text.');
    const name = text(file.name), endpoint = file.endpoint;
    if (!name.endsWith('.json')) fail('FILES', 'Name saved Cin7 responses with a .json extension.');
    const location = { artifact: name, pointer: '' };
    let value: Json;
    if (new TextEncoder().encode(file.json).length > 1024 * 1024) fail('SIZE', 'Each Cin7 response must be at most 1 MiB.');
    try {
      ({ value } = parseApiJson(file.json.replace(/^\uFEFF/, ''), location, [], {
        namespace, url: '', parsePage: () => ({ records: [] }), preserveNumberLexeme: path => numberFields.has(String(path.at(-1))),
      }));
    } catch {
      return fail('CIN7_SOURCE', 'Source JSON failed syntax or safe-content validation. No import was retained.', location);
    }
    const hash = retain(name, file.json);
    try {
      if (endpoint === 'me') {
        if (settings) fail('CIN7_SETTINGS', 'Supply one /me response for the source company.');
        settings = entry(value, { location, hash }, '');
      } else if (endpoint === 'sale' || endpoint === 'purchase' || endpoint === 'advanced-purchase') {
        details[endpoint === 'sale' ? 'sale' : 'purchase'].push(entry(value, { location, hash }, ''));
      } else if (Object.hasOwn(lists, endpoint)) {
        const [key] = lists[endpoint as ListEndpoint], response = object(value);
        const total = Number(response.Total), page = Number(response.Page);
        if (typeof response.Total !== 'string' || typeof response.Page !== 'string' ||
          !/^\d+$/.test(response.Total) || !/^\d+$/.test(response.Page) ||
          !Number.isSafeInteger(total) || !Number.isSafeInteger(page) || page < 1)
          fail('CIN7_PAGE', 'A paginated response needs integer Total and Page.');
        const series = pages.get(endpoint) ?? { entries: [], pages: new Set<number>(), total };
        if (series.total !== total || series.pages.has(page)) fail('CIN7_PAGE', 'Page repeated or Total changed within an endpoint.');
        const rows = list(response[key]);
        if (!rows.length && total !== 0) fail('CIN7_PAGE', 'Unexpected empty page for a nonempty endpoint.');
        series.pages.add(page);
        series.entries.push(...rows.map((row, index) => entry(row, { location, hash }, `/${key}/${index}`)));
        pages.set(endpoint, series);
      } else fail('CIN7_ENDPOINT', 'This Cin7 endpoint has no opening mapping. Identify it in the handover before applying.');
    } catch (e) {
      const error = e as Error & { code?: string };
      source.diagnostics.push({ severity: 'error', code: error.code ?? 'CIN7_FILE', message: error.message, location });
    }
  }
  if (settings?.value.Currency !== 'USD') source.diagnostics.push({ severity: 'error', code: 'CIN7_SETTINGS',
    message: 'Supply /me with USD as the source base currency. Product AverageCost uses that currency.', location: settings?.location });
  if (settings) {
    if (settings.value.TimeZone !== p.cutoffTimezone) source.diagnostics.push({ severity: 'error', code: 'CIN7_TIMEZONE',
      message: 'The import cutoff timezone needs to match the /me response.', location: settings.location });
    coverage('companySettings', settings, ['Currency', 'TimeZone']);
  }
  function unique(endpoint: string, row: Entry) {
    const key = text(row.value.ID, 'Cin7 ID');
    const seen = identitiesByEndpoint.get(endpoint) ?? new Set<string>();
    identitiesByEndpoint.set(endpoint, seen);
    if (seen.has(key)) fail('CIN7_DUPLICATE', 'Repeated Cin7 ID in the source.');
    seen.add(key);
    return key;
  }
  for (const [endpoint, [, kind]] of Object.entries(lists)) {
    const series = pages.get(endpoint);
    if (!series || series.total !== series.entries.length || ![...series.pages].every(n => n <= series.pages.size))
      source.diagnostics.push({ severity: 'error', code: 'CIN7_PAGE', message: `Supply every page of /${endpoint} with a consistent Total.`, kind });
  }
  const rows = (endpoint: ListEndpoint) => pages.get(endpoint)?.entries ?? [];
  for (const row of rows('product')) inspect('items', row, () => {
    const v = row.value, key = unique('product', row);
    if (v.Type !== 'Stock' || v.CostingMethod !== 'FIFO' || v.BillOfMaterial === true ||
        !['Active', 'Deprecated'].includes(String(v.Status)) || (v.Sellable === false && v.Status !== 'Deprecated')) {
      exclude('items', row, 'Only ordinary FIFO stock products and deprecated ordinary FIFO products have a catalogue mapping.');
    } else {
      const archived = v.Status === 'Deprecated', unit = text(v.UOM, 'Product UOM');
      const pack = decimal(v.CartonQuantity ?? '0'), cost = v.AverageCost == null ? '' : format(decimal(v.AverageCost));
      const sku = text(v.SKU);
      add('items', key, { key, sku, name: text(v.Name), unit, packSize: pack ? format(pack) : '1',
        barcode: typeof v.Barcode === 'string' ? v.Barcode : '', metadata: JSON.stringify({ category: text(v.Category), archived }) }, row);
      products.set(key, { sku, unit, cost, archived });
      carried('items');
    }
    coverage('items', row, ['ID', 'Type', 'CostingMethod', 'Status', 'Sellable', 'BillOfMaterial', 'SKU', 'Name', 'UOM', 'CartonQuantity', 'AverageCost', 'Category', 'Barcode']);
  });
  for (const endpoint of ['customer', 'supplier'] as const) {
    const kind = endpoint === 'customer' ? 'customers' : 'suppliers';
    for (const row of rows(endpoint)) inspect(kind, row, () => {
      const v = row.value, key = unique(endpoint, row);
      if (v.Status !== 'Active') {
        exclude(kind, row, 'Pier cannot represent a deprecated counterparty without making it active.');
        coverage(kind, row, ['ID', 'Name', 'Status']);
        return;
      }
      if (v.Currency !== 'USD' || v.IsOnCreditHold === true || decimal(v.CreditLimit ?? '0') > 0n ||
          v.CustomerParentID || v.IsBillParent === true) {
        exclude(kind, row, 'Foreign currency, credit restrictions or parent billing need a separately reviewed destination configuration.');
        coverage(kind, row, ['ID', 'Name']);
        return;
      }
      const contacts = children(row, 'Contacts'), addresses = children(row, 'Addresses');
      const defaultContacts = contacts.filter(contact => contact.value.Default === true);
      if (defaultContacts.length > 1) fail('CIN7_CONTACT', 'Multiple default contacts are ambiguous.');
      const email = defaultContacts[0]?.value.Email;
      const profile = endpoint === 'customer' ? {
        contacts: contacts.map(({ value: c }) => contactFields.slice(1, -1).filter(key => c[key]).map(key => text(c[key])).join(' · ')),
        addresses: addresses.map(({ value: a }) => addressFields.filter(key => !['ID', 'DefaultForType'].includes(key) && a[key]).map(key => text(a[key])).join(' · ')),
        paymentTerms: ({ '15 days': 'net15', '30 days': 'net30', '60 days': 'net60', 'Due on receipt': 'dueReceipt', 'End of month': 'eom' } as Record<string, string>)[String(v.PaymentTerm)],
      } : undefined;
      if (profile && (profile.contacts.length > 20 || profile.addresses.length > 20 ||
        [...profile.contacts, ...profile.addresses].some(value => !value || value.length > 2000))) fail('CIN7_CONTACT', 'The customer contact or address list exceeds Pier’s profile limits.');
      add('parties', `${kind}:${key}`, { key: `${kind}:${key}`, kind: endpoint, name: text(v.DisplayName || v.Name),
        ...(typeof email === 'string' && email ? { email } : {}), ...(profile ? { cin7Profile: JSON.stringify(profile) } : {}) }, row);
      parties[kind].add(key);
      carried(kind);
      for (const contact of contacts) {
        if (profile) { carried('contacts'); coverage('contacts', contact, contactFields.slice(1, -1)); }
        else if (contact === defaultContacts[0] && email) { carried('contacts'); coverage('contacts', contact, ['Email', 'Default']); }
        else exclude('contacts', contact, 'The supplier record supports only one email address.');
      }
      for (const address of addresses) {
        if (profile) { carried('addresses'); coverage('addresses', address, addressFields.filter(key => key !== 'ID' && key !== 'DefaultForType')); }
        else exclude('addresses', address, 'The supplier opening record has no structured address field.');
      }
      coverage(kind, row, ['ID', 'Status', 'Currency', v.DisplayName ? 'DisplayName' : 'Name', 'Contacts', 'Addresses',
        ...(profile?.paymentTerms ? ['PaymentTerm'] : [])]);
    });
  }
  const locationRows = rows('ref/location');
  const flatBins = new Map(locationRows.filter(r => r.value.ParentID).map(r => [r.id.toLowerCase(), r]));
  const eligibleParents = new Map<string, Entry>();
  const represented = new Set<string>();
  for (const row of locationRows.filter(row => !row.value.ParentID)) inspect('warehouses', row, () => {
    const v = row.value, name = text(v.Name), key = unique('ref/location', row).toLowerCase();
    const eligible = v.IsDeprecated === false && !v.FixedAssetsLocation && !v.IsShopfloor && !v.IsCoMan && !v.IsStaging;
    if (!eligible) exclude('warehouses', row, 'Deprecated or specialized locations cannot be opened as ordinary stock.');
    else {
      if (warehouses.has(name)) fail('DUPLICATE', 'Warehouse name is ambiguous.');
      warehouses.add(name);
      eligibleParents.set(key, row);
      if (!nested(v.Bins).length && !locationRows.some(bin => String(bin.value.ParentID).toLowerCase() === key)) {
        add('locations', row.id, { key: row.id, name, warehouse: name, kind: 'bin' }, row);
        bins.set(JSON.stringify([name, '']), row.id);
        represented.add(key);
      }
    }
    for (const bin of children(row, 'Bins')) {
      const flat = flatBins.get(bin.id.toLowerCase());
      if (!flat) locationBin(bin, key);
      else if (String(flat.value.ParentID).toLowerCase() !== key ||
        ['Name', 'IsDeprecated', 'IsStaging'].some(k => bin.value[k] != null && bin.value[k] !== flat.value[k]))
        fail('CIN7_LOCATION', 'Nested and flat bin records disagree about the parent, name or active state.');
    }
    coverage('warehouses', row, ['ID', 'Name', 'ParentID', 'IsDeprecated', 'FixedAssetsLocation', 'IsShopfloor', 'IsCoMan', 'IsStaging', 'Bins']);
  });
  function locationBin(row: Entry, parentId: string) {
    inspect('bins', row, () => {
      const v = row.value, key = text(v.ID, 'Cin7 bin ID').toLowerCase(), name = text(v.Name, 'Bin name');
      const warehouse = eligibleParents.get(parentId)?.value.Name;
      if (typeof warehouse !== 'string' || v.IsDeprecated !== false || v.IsStaging || v.FixedAssetsLocation || v.IsShopfloor || v.IsCoMan) {
        exclude('bins', row, 'Inactive, staging or unsupported warehouse bin.'); return;
      }
      const identity = JSON.stringify([warehouse, name]);
      if (binNames.has(identity)) fail('DUPLICATE', 'Warehouse/bin name is ambiguous.');
      add('locations', key, { key, name, warehouse, kind: 'bin' }, row);
      binNames.add(identity); bins.set(identity, key); represented.add(parentId); carried('bins');
      coverage('bins', row, ['ID', 'Name', 'ParentID', 'ParentName', 'IsDeprecated', 'IsStaging']);
    });
  }
  for (const row of locationRows.filter(row => row.value.ParentID)) locationBin(row, String(row.value.ParentID).toLowerCase());
  for (const [key, parent] of eligibleParents) {
    if (represented.has(key)) carried('warehouses');
    else {
      warehouses.delete(String(parent.value.Name));
      exclude('warehouses', parent, 'No active destination bin represents this warehouse.');
    }
  }
  for (const row of rows('ref/productavailability')) inspect('positions', row, () => {
    const v = row.value, itemKey = text(v.ID, 'Cin7 product ID'), product = products.get(itemKey);
    const allocated = decimal(v.Allocated ?? '0');
    if (allocated > 0n) {
      exclude('stockAllocations', row, 'Cin7 reports an allocation without an exact supported order/bin allocation.');
      source.diagnostics.push({ severity: 'error', code: 'CIN7_ALLOCATION', message: 'Opening would release existing allocated stock. Reconcile the allocation before cutover.', location: row.location });
    }
    const locationKey = bins.get(JSON.stringify([v.Location, v.Bin ?? '']));
    if (!locationKey || !product || v.Batch || v.ExpiryDate || decimal(v.InTransit ?? '0') > 0n) {
      exclude('positions', row, 'Unmapped item or bin, lot/serial/expiry, or stock in transit requires its own reconciled move.'); return;
    }
    if (v.SKU != null && product.sku !== v.SKU) fail('CIN7_PRODUCT', 'Availability product ID and SKU disagree with the product catalogue.');
    const key = JSON.stringify([itemKey, locationKey]);
    if (stock.has(key)) fail('DUPLICATE', 'Repeated availability row for the same SKU and bin.');
    stock.add(key);
    const quantity = decimal(v.OnHand);
    if (quantity > 0n && allocated === 0n && decimal(v.Available) !== quantity)
      fail('CIN7_AVAILABILITY', 'Available stock differs from on-hand stock without a preserved allocation. Reconcile this bin before applying.');
    if (quantity === 0n) exclude('positions', row, 'Zero on-hand availability requires no opening movement.');
    else if (product.archived) exclude('positions', row, 'Stock on a deprecated item requires a separately reviewed non-sellable opening.');
    else {
      if (!product.cost) fail('COST', 'No Cin7 product AverageCost for this opening.');
      add('positions', key, { key, itemKey, locationKey, status: 'sellable', quantity: format(quantity), cost: product.cost, unit: product.unit }, row);
      carried('positions');
    }
    coverage('positions', row, ['ID', 'SKU', 'Name', 'Barcode', 'Location', 'Bin', 'Batch', 'ExpiryDate', 'OnHand', 'InTransit', 'Allocated', 'Available']);
  });
  for (const direction of ['sale', 'purchase'] as const) {
    const sales = direction === 'sale', kind = sales ? 'orders' : 'purchaseOrders', lineKind = sales ? 'orderLines' : 'purchaseOrderLines';
    const detailIds = new Set(details[direction].map(row => row.id));
    const indexed = new Map<string, Entry>();
    for (const row of rows(sales ? 'saleList' : 'purchaseList')) {
      if (indexed.has(row.id)) {
        source.diagnostics.push({ severity: 'error', code: 'CIN7_DUPLICATE', message: 'Repeated Cin7 document ID in the index.', kind, sourceId: row.id, location: row.location });
      } else if (!detailIds.has(row.id)) {
        exclude(kind, row, 'Document detail response is absent.');
        source.diagnostics.push({ severity: 'error', code: 'CIN7_DETAIL', message: 'Supply the saved document detail named in the index.', kind, sourceId: row.id, location: row.location });
      }
      indexed.set(row.id, row);
      coverage(kind + 'Index', row, [sales ? 'SaleID' : 'ID']);
    }
    for (const row of details[direction]) inspect(kind, row, () => {
      const v = row.value, key = unique(direction, row);
      if (!indexed.has(key)) fail('CIN7_DETAIL', 'Document detail was absent from the source document index.');
      const index = indexed.get(key)!.value;
      const order = v.Order == null ? {} : object(v.Order);
      const lines = nested(order.Lines).map((line, n) => entry(line, row, `/Order/Lines/${n}`));
      const reason = (why: string) => {
        exclude(kind, row, why);
        for (const line of lines) exclude(lineKind, line, why);
      };
      const partyField = sales ? 'CustomerID' : 'SupplierID';
      const partyKey = v[partyField];
      const partyKind = sales ? 'customers' : 'suppliers';
      const advanced = v.Type === 'Advanced Purchase';
      const receipts = sales || v.StockReceived == null ? [] : (advanced ? list(v.StockReceived) : [v.StockReceived]).map(object);
      const charges = nested(order.AdditionalCharges);
      const currencyField = sales ? 'CustomerCurrency' : 'SupplierCurrency';
      const sourceReference = sales ? order.SaleOrderNumber : v.OrderNumber;
      const conflictingLine = lines.find(({ value: l }) => {
        const product = products.get(String(l.ProductID));
        return product && l.SKU != null && l.SKU !== product.sku;
      });
      if ([partyField, 'BaseCurrency', currencyField, 'Status'].some(k => index[k] != null && index[k] !== v[k]) ||
          (index.OrderNumber != null && index.OrderNumber !== sourceReference) || (index.OrderStatus != null && index.OrderStatus !== order.Status)) {
        source.diagnostics.push({ severity: 'error', code: 'CIN7_DETAIL', kind, sourceId: key, location: indexed.get(key)!.location,
          message: 'The index and saved detail identify different counterparties, currencies, references or states.' });
        reason('Document index and detail disagree about the counterparty, currency, reference or status. Reconcile the frozen source.');
      } else if (conflictingLine) {
        const message = 'Order line product ID and SKU disagree with the product catalogue.';
        source.diagnostics.push({ severity: 'error', code: 'CIN7_PRODUCT', kind: lineKind, sourceId: key, location: conflictingLine.location, message });
        reason(message);
      } else if (order.Status !== 'AUTHORISED' || (sales ? v.Status !== 'BACKORDERED' : !['ORDERED', 'RECEIVING'].includes(String(v.Status))))
        reason('Only authorised wholly backordered sales and unreceived authorised purchase commitments become open documents.');
      else if (typeof partyKey !== 'string' || !parties[partyKind].has(partyKey) ||
        v.BaseCurrency !== 'USD' || v[sales ? 'CustomerCurrency' : 'SupplierCurrency'] !== 'USD' ||
        charges.length || index.IsServiceOnly === true || index.DropShipTaskID || v.ServiceOnly === true || v.IsServiceOnly === true || v.RelatedDropShipSaleTask)
        reason('Counterparty, currency, service, dropship or additional charges require separate review.');
      else if (hasFinancialHistory(v) || hasFinancialHistory(index))
        reason('An invoice, payment, credit or prepayment cannot be reopened as a full unpaid commitment.');
      else if (sales ? fulfilmentStarted(v) || fulfilmentStarted(index) || nested(v.Fulfilments).some(value => {
        const fulfillment = object(value);
        return ['Pick', 'Pack', 'Ship'].some(step => fulfillment[step] != null &&
          object(fulfillment[step]).Status !== 'NOT AVAILABLE');
      }) : (advanced ? v.CombinedReceivingStatus !== 'NOT RECEIVED' || nested(v.PutAway).length > 0 : !receipts.length) ||
        receipts.some(receipt => !['NOT AVAILABLE', 'DRAFT'].includes(String(receipt.Status)) ||
          nested(receipt.Lines).some(line => object(line).Received !== false)))
        reason('Picking, packing, shipping or receiving has started, or receipt status is missing.');
      else if (!lines.length || lines.some(({ value: line }) => {
        const product = products.get(String(line.ProductID));
        return !product || product.archived || line.DropShip === true || (sales && (
          decimal(line.BackorderQuantity ?? '0') !== decimal(line.Quantity, true) || (line.Backorder !== undefined && line.Backorder !== true))) ||
          decimal(line.Discount ?? '0') > 0n || decimal(line.Tax ?? '0') > 0n;
      })) reason('A line is unavailable, tracked, discounted, taxed, or lacks exact wholly backordered allocation evidence.');
      else if (!totalsMatch(order, lines))
        reason('The source line total, tax or document total differs from the exact USD amount Pier would post.');
      else {
        const promiseDate = day(v[sales ? 'ShipBy' : 'RequiredBy']);
        const reference = text(sourceReference, 'Cin7 order number');
        const warehouse = text(v.Location, 'Cin7 order location');
        if (!warehouses.has(warehouse)) fail('CIN7_LOCATION', 'Order names an unmapped warehouse.');
        const mapped = lines.map((line, index) => {
          const l = line.value, itemKey = String(l.ProductID), unit = products.get(itemKey)!.unit, lineKey = `${key}:line:${index + 1}`;
          const payload = { key: lineKey, itemKey, unit, reference, warehouse, quantity: format(decimal(l.Quantity, true)),
            price: format(decimal(l.Price)), promiseDate,
            ...(sales ? { orderKey: key, customerKey: `customers:${partyKey}` } : { poKey: key, supplierKey: `suppliers:${partyKey}` }) };
          return { lineKey, line, payload };
        });
        for (const { lineKey, line, payload } of mapped) {
          add(kind, lineKey, payload, line);
          if (sales) add('reservations', lineKey, { key: lineKey, orderLineKey: lineKey, unit: payload.unit, quantity: '0', locationKey: '' }, line);
          coverage(lineKind, line, ['ProductID', 'SKU', 'Name', 'Quantity', 'Price', 'Backorder', 'BackorderQuantity', 'DropShip']);
          carried(lineKind);
        }
        carried(kind);
      }
      for (const [index, charge] of charges.entries()) exclude('charges', entry(charge, row, `/Order/AdditionalCharges/${index}`), 'Additional charges have no mapping in this opening import.');
      coverage(kind, row, ['ID', 'Order', sales ? 'CustomerID' : 'SupplierID', sales ? 'CustomerCurrency' : 'SupplierCurrency',
        'Status', 'BaseCurrency', 'Location', sales ? 'ShipBy' : 'RequiredBy', ...(sales ? [] : ['OrderNumber', 'StockReceived'])]);
      coverage(kind, entry(order, row, '/Order'), ['Status', 'Lines', 'SaleOrderNumber', 'AdditionalCharges']);
      for (const [receiptIndex, receipt] of receipts.entries()) for (const [index, value] of nested(receipt.Lines).entries())
        exclude('purchaseReceipts', entry(value, row, `/StockReceived${advanced ? '/' + receiptIndex : ''}/Lines/${index}`), 'Historical or draft receipt lines have no opening-stock mapping.');
    });
  }
  const controls = cin7Controls(control, controlHash, bins);
  const reconciled = reconcileMoveIn(source, controls);
  return { source, review: {
    provider: 'cin7-core', coverage: [], excluded, controls: reconciled, counts, retainedFields: [...fields.values()],
    sourceGaps: [{ kind: 'staff and B2B sign-in accounts', reason: 'The supported Cin7 response bodies contain no sign-in roster. A separate company identity handoff is needed.' }],
  } };
}

function cin7Controls(file: { name: string; csv: string }, hash: string, bins: Map<string, string>) {
  const [header, ...rows] = parseCSV(file.csv);
  if (header?.join(',') !== 'Warehouse,Bin,Unit,Quantity,Value') fail('CONTROL_HEADERS', 'Use Warehouse,Bin,Unit,Quantity,Value for the independent stock check.');
  return rows.map(([warehouse, bin, unit, quantity, value, ...extra], index) => {
    const location = { artifact: file.name, row: index + 2 };
    if (value === undefined || extra.length) fail('CONTROL_HEADERS', 'Check row has a different number of cells from the header.', location);
    const locationKey = bins.get(JSON.stringify([warehouse, bin]));
    if (!locationKey) return fail('CONTROL_LOCATION', 'Check row names an unmapped warehouse/bin.', location);
    return { location, artifactHash: hash, payload: { locationKey, unit, quantity, value } };
  });
}
