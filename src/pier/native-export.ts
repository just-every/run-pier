import { exitMetadata } from './native-catalogue';
import { decimal, fail, format, positions, type State } from "./model";
import { isCreditHeld } from './customers/credit';
import { costKey, positionUnitCosts } from './position-costs';
import { tracePositions } from './trace-core';
const csv = (columns: string[], rows: Record<string, unknown>[]) =>
  [columns, ...rows.map((r) => columns.map((k) => r[k] ?? ""))]
    .map((r) =>
      r.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n") + "\r\n";
export function nativeExport(s: State) {
  if (s.orders.some(isCreditHeld))
    fail('NATIVE_CREDIT_HOLD', 'Native CSV cannot preserve active credit holds. Use the complete installation archive to preserve holds and prevent these orders from reserving stock after cutover.');
  if (s.counts.some(count => count.awaitingRecount)) fail('NATIVE_RECOUNT', 'Native CSV cannot preserve bins awaiting recount. Complete the recounts in Counts or use the complete installation archive.');
  if(s.dropships?.some(drop=>drop.status!=='cancelled'))fail('NATIVE_DROPSHIP','Native CSV cannot preserve direct supplier commitments, shipments and credits without turning them into warehouse stock. Use the complete archive and owner business JSON export.');
  if(s.items.some(item=>item.tracePolicy&&item.tracePolicy.mode!=='lot'&&s.movements.filter(m=>m.itemId===item.id).reduce((n,m)=>n+BigInt(m.quantity),0n)>0n))fail('NATIVE_TRACE','The native CSV shape cannot retain stocked serial numbers. Use the complete archive and business JSON export rather than losing traceability.');
  const lotted = new Set(s.items.filter(item => item.tracePolicy).map(item => item.id));
  const stock = [
    ...positions(s).filter(p => !lotted.has(p.itemId)),
    ...tracePositions(s).filter(p => lotted.has(p.itemId) && decimal(p.quantity) > 0n),
  ].filter(p => p.status !== "transit") as any[];
  if (s.orders.some(o=>o.lines.some((l:any)=>l.kit && decimal(l.quantity)>decimal(l.dispatched)+decimal(l.cancelled)))) fail('NATIVE_KITS', 'The native CSV shape cannot preserve open kit definitions and component allocations. Use the complete installation archive and business export; do not cut over these orders as single-SKU demand.');
  const exportedAt = new Date().toISOString();
  const unitCosts = positionUnitCosts(s, exportedAt);
  const files = [
    {
      name: "items.csv",
      kind: "items",
      csv: csv(
        ["key", "sku", "name", "barcode", "unit", "packSize", "metadata"],
        s.items.map((i) => ({ ...i, key: i.id, metadata:exitMetadata("items",i) })),
      ),
    },
    {
      name: "locations.csv",
      kind: "locations",
      csv: csv(
        ["key", "name", "warehouse", "kind"],
        s.locations.map((i) => ({ ...i, key: i.id })),
      ),
    },
    {
      name: "parties.csv",
      kind: "parties",
      csv: csv(
        ["key", "name", "kind", "metadata"],
        s.parties.map((i) => ({ ...i, key: i.id, metadata:exitMetadata("parties",i) })),
      ),
    },
    {
      name: "positions.csv",
      kind: "positions",
      csv: csv(
        ["key", "itemKey", "locationKey", "status", "quantity", "unit", "cost", ...(lotted.size ? ["lot", "expiry"] : [])],
        stock
          .map((p) => ({
            key: [p.itemId, p.locationId, p.status, ...(p.identityId ? [p.identityId] : [])].join(":"),
            lot: p.lot,
            expiry: p.expiry,
            itemKey: p.itemId,
            locationKey: p.locationId,
            status: p.status,
            quantity: p.quantity,
            unit: s.items.find((i) => i.id === p.itemId)!.unit,
            cost: unitCosts.get(costKey(p)) ?? "",
          })),
      ),
    },
    {
      name: "orders.csv",
      kind: "orders",
      csv: csv(
        [
          "key",
          "orderKey",
          "customerKey",
          "itemKey",
          "quantity",
          "unit",
          "promiseDate",
          "metadata",
        ],
        s.orders.flatMap((o) =>
          o.lines
            .filter(
              (l: any) =>
                decimal(l.quantity) >
                decimal(l.dispatched) + decimal(l.cancelled),
            )
            .map((l: any) => ({
              key: l.id,
              orderKey: o.id,
              customerKey: o.customerId,
              itemKey: l.itemId,
              quantity: format(
                decimal(l.quantity) -
                  decimal(l.dispatched) -
                  decimal(l.cancelled),
              ),
              unit: s.items.find((i) => i.id === l.itemId)!.unit,
              promiseDate: o.promiseDate ?? "",
              metadata:exitMetadata("orders",o),
            })),
        ),
      ),
    },
    {
      name: "reservations.csv",
      kind: "reservations",
      csv: csv(
        ["key", "orderLineKey", "locationKey", "quantity", "unit"],
        s.orders.flatMap((order) =>
          order.lines.flatMap((line: any) => {
            if (
              decimal(line.quantity) <=
              decimal(line.dispatched) + decimal(line.cancelled)
            )
              return [];
            const own = s.reservations.filter((r) => r.orderLineId === line.id);
            const unit = s.items.find((i) => i.id === line.itemId)!.unit;
            const byLocation = new Map<string, bigint>();
            for (const r of own)
              byLocation.set(
                r.locationId,
                (byLocation.get(r.locationId) ?? 0n) + BigInt(r.quantity),
              );
            return own.length
              ? [...byLocation].map(([locationKey, quantity]) => ({
                  key: line.id + ":" + locationKey,
                  orderLineKey: line.id,
                  locationKey,
                  quantity: format(quantity),
                  unit,
                }))
              : [
                  {
                    key: line.id + ":backorder",
                    orderLineKey: line.id,
                    locationKey: "",
                    quantity: "0",
                    unit,
                  },
                ];
          }),
        ),
      ),
    },
    {
      name: "purchaseOrders.csv",
      kind: "purchaseOrders",
      csv: csv(
        [
          "key",
          "poKey",
          "supplierKey",
          "itemKey",
          "quantity",
          "unit",
          "price",
          "promiseDate",
        ],
        s.purchaseOrders
          .filter((po) => po.status === "committed")
          .flatMap((o) =>
            o.lines
              .filter((l: any) => decimal(l.quantity) > decimal(l.received))
              .map((l: any) => ({
                key: l.id,
                poKey: o.id,
                supplierKey: o.supplierId,
                itemKey: l.itemId,
                quantity: format(decimal(l.quantity) - decimal(l.received)),
                unit: s.items.find((i) => i.id === l.itemId)!.unit,
                price: l.price,
                promiseDate: o.promiseDate,
              })),
          ),
      ),
    },
  ];
  if(s.customFieldDefinitions.length)files.unshift({name:'customFieldDefinitions.csv',kind:'customFieldDefinitions',csv:csv(['key','ownerType','fieldKey','label','type','options'],s.customFieldDefinitions.map(d=>({key:d.id,ownerType:d.ownerType,fieldKey:d.key,label:d.label,type:d.type,options:JSON.stringify(d.options)})))});
  return {
    namespace: "pier-exit",
    sourceVersion: "pier-native-v1",
    exportedAt,
    filters:
      "current positions and remaining documents; credit policies, hold and override history require the complete installation archive; receipt-cost and webhook history are in the business export; webhook settings are excluded from CSV; transit requires completed transfer before cutover",
    cutoffTimezone: "Australia/Brisbane",
    currency: "USD",
    mappingRevision: "1",
    files,
    transit: positions(s).filter(
      (p) => p.status === "transit" && decimal(p.quantity) > 0n,
    ),
    costs: s.receipts,
    omissions: [
      "CSV restores the supported definitions, quantities and current bin allocations with new record identities. It does not restore the history of reservations, movements, shipments, returns or receipts.",
      "Transit positions and receipt cost evidence are provided separately for reconciliation. CSV opening costs are the average USD unit cost of each position today, with landed freight and duty; a blank cost is unknown. They do not restore separate cost layers or receipt dates.",
      "Bin barcodes and picking zones, party email addresses, supplier terms, sales prices and ship-to addresses, purchase destinations and original FX, channel holds and routing policies are outside the CSV shape.",
      "Lots keep their number, expiry date, bin and status. Production dates, parent lots and the reason a lot was held are outside the CSV shape.",
      "Business details, document templates and PDFs, financial records, serial numbers and kit definitions, audit, automation and connection history require the complete installation archive. Reapply checkout branding through setup.",
    ],
    historyExport: "/api/pier/export",
  };
}
