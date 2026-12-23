# Native CSV import

This page defines Pier's own UTF-8 CSV shape. Guided, explicitly mapped move-in adapters for documented Cin7 Core, inFlow Inventory and Fishbowl Warehouse export layouts are described in [Move into Pier](docs/move-in.md). Those adapters have synthetic Worker/D1 evidence; a production cutover still requires an authorized owner export and independent reconciliation. The native kit below reads USD by default and accepts other ISO 4217 currencies per batch or row, valued in USD only at a rate the owner enters; the incumbent move-in path requires explicit USD stock costs and controls and takes the same owner-entered rates for open purchase lines. The local release acceptance scope for import and undo is recorded in [ACCEPTANCE.md](ACCEPTANCE.md).

## Submission metadata and files

Stage the files with an authenticated Pier command. Where a Business is linked and [its owner turned imports off](docs/agent-access.md#records-coming-in), staging, review, revision and commit answer `IMPORTS_CLOSED` (403) and undo still works. Supply a non-empty `namespace`, `sourceVersion`, `exportedAt`, `cutoffTimezone`, `mappingRevision` and the `files` array. `currency` is the ISO 4217 code for rows that do not name one and defaults to `"USD"`; `conversionRates` gives the USD rate you reviewed for each other currency the files use, for example `{"AUD":"0.65"}` (1 AUD = 0.65 USD). `filters` records the source export filters and may be empty when no filters were applied. `cutoffTimezone` must be a valid IANA time-zone name. `namespace` names the company or system the rows come from; keep it the same for every import from there, because a row is recognised by namespace, kind and key. `sourceVersion` is your own label for this export. `mappingRevision` is `"1"` until you change what a column means. The export time, filters, cutoff, source version and mapping revision explain what the files represent; do not infer a missing cutoff or currency.

Each file has a name, one supported kind and its CSV text. Send 1–20 files, each no larger than 1 MiB of UTF-8 and with at most 1,000 data rows. Header names and order are exact; every data row must have exactly the matching number of cells. The importer accepts quoted commas, doubled quotes and CRLF. It rejects malformed quoting, content after a closing quote, duplicate row keys, duplicate opening snapshots for the same item, bin and status and unlisted kinds. It retains the submitted UTF-8 artifact bytes, file name, byte length, SHA-256 digest and source row locations. Names, identifiers and other values passed through Pier's text validator allow at most 2,000 characters; exact decimal fields allow up to 10 whole digits and six fractional digits, within the supported numeric range.

These file and field limits are input ceilings, not a promise that every maximum-size file combination fits in one import batch. The raw sum of CSV bytes is not the D1 admission threshold. Preview, every review stage and commit check the actual bounded SQL writes plus the serialized retained import record and successful command result, including original files, reconciliation, review and provenance. If an import record or result exceeds D1's 2,000,000-byte SQL value budget, the operation reports `IMPORT_SIZE`, blocks review or commit and posts no stock. Split it into smaller separately reconciled batches along referentially complete boundaries; a reservation plan still needs its order rows and every line it covers in the same batch. Native graph SQL is chunked by encoded bytes; a large aggregate row count alone does not make a safe set of individual bindings exceed the value budget.

The six established kinds and exact headers are:

**items**

```csv
key,sku,name,barcode,unit,packSize
```

**locations**

```csv
key,name,warehouse,kind
```

**parties**

```csv
key,name,kind
```

**positions**

```csv
key,itemKey,locationKey,status,quantity,unit,cost
```

**orders**

```csv
key,orderKey,customerKey,itemKey,quantity,unit,promiseDate
```

**purchaseOrders**

```csv
key,poKey,supplierKey,itemKey,quantity,unit,price,promiseDate
```

An optional seventh kind, `reservations`, preserves reviewed allocation for imported open orders:

```csv
key,orderLineKey,locationKey,quantity,unit
```

## Optional catalogue metadata and typed definitions

The original six kinds and optional reservation file remain accepted unchanged. Items, parties and orders may append one final `metadata` column, containing a JSON object in a quoted CSV cell. Native exit snapshots emit this column. Items support `caseBarcode`, `barcodes`, `references`, `variantFamily`, `category`, `imageUrl`, `weight`, `dimensions`, `archived` and `customFields`, validated by the ordinary catalogue commands. Parties and orders support `customFields`. Orders also support an optional `requestedDate` in `YYYY-MM-DD` format, distinct from `promiseDate`. Unknown metadata fields and malformed JSON refuse preview. Every line of a grouped order must carry the same metadata object. Omitted metadata retains established values during a reviewed revision.

An optional eighth kind, `customFieldDefinitions`, precedes catalogue records during mapping:

```csv
key,ownerType,fieldKey,label,type,options
```

`key` is a stable source row identity; `fieldKey` is the immutable field key within `ownerType` (`item`, `customer`, `supplier` or `order`). Types and values follow [API.md](API.md). `options` is a JSON array in a quoted cell, empty for non-choice types. Matching existing definitions are reused; conflicting type, label or choices refuse the cutover. Definitions are validated before the values that use them. Item references use party source keys and remap to the target party IDs rather than retaining source installation IDs.

The native exit includes this file when typed definitions exist, and includes field values in each applicable metadata cell. It preserves current catalogue data and remaining order metadata, not shipped historical documents. The ordinary reconciliation, exact-version admission, replay and undo rules apply. Undo cannot remove an imported definition used by a later record outside the imported graph. Definitions and values travel in the complete installation archive and owner business JSON export too. Under the ct-approved custody default, typed-field CSV originals are owner-only even after definition-removing undo and restore. Wider role views omit retained originals. Unsupported erasure visibly refuses with the missing subject-attribution and governed-erasure setup; it deletes no content and records a durable refusal.

## Keys, units and mapping rules

`key` is a stable, non-empty source-row identity within its namespace and kind. Preserve it across revisions. A repeated `(namespace, kind, key)` with the same row content is unchanged; changed content requires explicit review. Do not evade a changed-row review by inventing a new namespace. `itemKey`, `locationKey`, `customerKey` and `supplierKey` refer to the corresponding `key` in this same namespace. An unresolved reference is an error, not a guessed match. In `reservations.csv`, `orderLineKey` refers to the `key` of an `orders` row, not its containing `orderKey`.

`orderKey` and `poKey` identify the containing open document; `key` remains the identity of each separate line. Rows with the same document key become one document with multiple lines. All lines in that document must agree on the same customer or supplier and the same explicit promise date. Conflicting group values fail review. Keep distinct source line keys even when two lines have the same item and quantity.

When `reservations.csv` is present, include every line of each affected open order and at least one allocation row for each line. A positive quantity names a real `bin` through `locationKey` and records an exact non-negative quantity in that item's base unit; `unit` must match the order item's base unit. Allocation totals cannot exceed remaining demand or the sellable quantity available in each named bin after other reservations. A wholly backordered line has exactly one row with quantity `0` and an empty `locationKey`; it cannot have other rows. Duplicate line/bin rows, omitted lines in an affected order, orphan references, transit locations, wrong units and over-allocation block review. CSV row order never chooses priority. Without the optional file, imported open order lines use the existing automatic hard-reservation rule: reserve available sellable stock and leave the rest backordered.

All quantities, pack sizes, prices and costs are decimal text using a period as the decimal separator and no more than six fractional digits. They are never parsed through binary floating-point values. State the base `unit` on every stock, order and purchase-order line; it must match the referenced item's base unit exactly. Quantities are in that base unit, including when an item has a fractional pack size. `packSize` is exact item metadata; Pier does not treat an imported quantity as a number of packs or guess conversions between unlike units. An opening position must refer to a `bin` and use `sellable` or `quarantine` status. Transit locations are for actual transfers, not opening positions. Location `kind` is `bin` or `transit`; party `kind` is `supplier` or `customer`.

Amounts are USD unless the batch `currency` or a row names another ISO 4217 code. `positions` and `purchaseOrders` may add a last `currency` column (`key,itemKey,locationKey,status,quantity,unit,cost,currency`); an empty cell takes the batch currency and the preview shows the resolved code on every row. An unknown code is refused and the message names the file and row. A batch with non-USD rows shows an error per row until `conversionRates` carries a rate for that currency; the committed batch records each rate with who entered it and when. A non-USD opening keeps its source cost and currency in cost evidence and is valued in USD at the recorded rate, rounded to the cent; a non-USD purchase line is priced in USD at the rate and keeps `source: {price, currency, usdRate}`. `positions.cost` and `purchaseOrders.price` are cost/price per base unit. An empty `positions.cost` cell means the source does not know the cost: the units count as stock, the preview names them, and Reports show them as unvalued instead of worth zero. Opening-position cost is retained as separate cost evidence; it is not a financial valuation or a general-ledger posting. Purchase-line price is carried as an operational amount. Derived receipt-cost totals use exact arithmetic with twelve decimal places. The import does not perform foreign-exchange, tax or accounting calculations. Promise dates are explicit source dates; the cutoff time zone applies to the export snapshot, not to an inferred promise date.

The native shape has no columns for supplier-item terms, sales prices, invoices, payments, taxes, historic receipt or dispatch movements, transfer or return history, attachments, manufacturing or serial numbers. Stock kept in lots uses two final `positions` columns, `lot` and `expiry` (`YYYY-MM-DD`, blank when the lot has none), after `cost` or `currency`, with one row for each item, bin, status and lot. The native exit writes them whenever an item is kept in lots, and a held lot keeps the status `quarantine`. Use the complete installation archive to retain sales-order destinations, freight and handling, and saved tax estimates with their rate-table and certificate evidence. The optional reservations file preserves current open-order allocations, not prior reservation IDs, shipment links or allocation history. Packed cartons, pallet manifests, freight quotes and bills of lading require the complete installation archive. Extra columns are rejected rather than ignored. Do not strip source fields silently to make an export fit. Record unmapped source fields and omitted history in the owner-reviewed reconciliation, and keep the untouched external export under the owner's custody. Pier retains the exact submitted native CSV originals and the mapping provenance.

## Review, commit and revision

Import staging captures originals and source-row provenance, then previews the complete mapping and reconciliation without posting stock. Review advances in order: `captured` → `mapped` → `reconciled` → `shadow` → `frozen`; only the owner commits the frozen batch. A material change to catalogue, supplier terms, documents, movements or reservations after preview makes the review stale and requires a new preview. Reconcile entity counts, distinct SKUs, positions by item/location/status, remaining orders, expected receipts and cost evidence separately. Never add totals across unlike units.

Open order rows group by `orderKey`; without `reservations.csv`, imported demand reserves only available stock and leaves unmet units backordered. With that file, the import applies the supplied per-line/per-bin allocations, including explicit zero backorders, as part of the same reviewed graph. Open purchase-order rows group by `poKey`; they become expected receipts and do not create on-hand stock. Opening positions create append-only movements. A successful commit retains source rows and file digests, source identifiers, import links to native records and lines, posted row content, before-images, prior reservations, movement frontier and the owner's approval. The native D1 adapter applies the cohesive Pier record, ledger, reservation and durable command-result graph atomically through Base's import journal. A failed stock admission cannot leave partial business effects.

An identical row identity and content is a no-op. When the same identity arrives with changed content, preview reports `REVISION_REVIEW` and includes the previous and proposed values. The owner must explicitly select replacement decisions with `import.revise`, a current batch version and a reason; only `replace` is supported. The batch is previewed and reconciled again before it can move through the review stages. Omitting a previously imported row is not a delete instruction. Original artifacts are immutable. A changed opening quantity posts only the reviewed difference; if later movements depend on that position, the replacement is refused and requires a reviewed count correction. An opening row cannot change its item, location, status, lot or expiry date in place. Received or dispatched open documents cannot be rewritten. New namespaces are not a revision workaround.

Before downstream work depends on the import, undo may restore the exact prior native rows and reservations and remove only the import's created graph. Source originals and journal evidence remain. Once later movements or unrelated reservations depend on imported rows, undo refuses with dependency details and makes no partial change; use reviewed compensating counts/reallocations or safe reverse-order correction. Exact snapshot guards also refuse undo after a conflicting native edit. General prices a guided move brought leave with it, also when they were edited since (`priceLists` in the batch's `created`); read them first and tell the owner which would be lost. Never restore a database snapshot over real shipments or claim that dispatched stock returned without an actual return.

## Fixtures and evidence boundary

The synthetic CSV fixtures in `tests/api/security-import.test.mjs` are authored examples of Pier's native CSV contract. They exercise Pier-shaped inputs; they are not exports from Zoho, inFlow, Cin7 or another provider and do not verify a provider mapping. Never commit an owner's real export or personal/customer data as a fixture. Production acceptance of a provider mapping requires an actual authorized owner export and independent reconciliation, with unsupported objects and fields accounted for explicitly. The synthetic documented-layout adapter fixtures and their narrower local evidence are listed in [docs/move-in.md](docs/move-in.md).

The full `rer export` archive preserves webhook subscriptions, event payloads and delivery history. Restored subscriptions and pending deliveries pause. The native CSV kit excludes webhook settings and history. Keep the former system read-only after cutover and reconcile post-cutover changes before any separate exit import.

For an approved supplier short shipment, native CSV exports the remaining quantities, USD unit prices and dates of the open original and follow-on commitments as separate purchase orders. It omits the receiving warehouse, original 856 and digest, promise comparison, approval and the link between the two orders. Use the full archive to restore those fields and their history.

Use the complete archive to retain customer credit policies, order hold snapshots and override history. Native CSV omits these fields and refuses to export an active credit hold because a zero reservation in CSV would restore as an ordinary backorder that staff could allocate.

## Lists for another program

To go on elsewhere, open **Imports → Take your records to another program**. It gives the owner ordinary CSV files that open in a spreadsheet and use your own order, invoice and product numbers: products, stock by bin with its cost, lot, expiry and whether the lot is blocked, customers with terms and certificates, customer prices, suppliers, open sales orders, open purchase orders, invoices with what is paid and still open, invoice lines, credit notes, payments received, and which lot went to which customer (`GET /api/pier/lists/<name>.csv`, names as in the links). An empty cell means that Pier does not know the value. They hold the state at the moment of download, so take them again on the day you leave, and check the totals against Reports. Another program may have no mark for a blocked lot, so block it there by hand. Supplier bills are in your books, and the full history is in **Export complete business records**. Returning to Pier itself uses the snapshot below or the complete archive.

## Native exit snapshot

`GET /api/pier/native-export` returns the six established CSV kinds plus `reservations.csv`, optional `customFieldDefinitions.csv` and cutover metadata. Its generated metadata currently uses namespace `pier-exit`, source version `pier-native-v1`, mapping revision `1`, currency `USD` and cutoff timezone `Australia/Brisbane`. The CSV headers are the ones listed above, with the optional final metadata cells on items, parties and orders. Item, location and party keys are record IDs; position keys combine item ID, location ID and status; order and PO row keys are line IDs, grouped by document IDs; reservation rows identify the order line and bin.

The positions file includes current sellable and quarantine positions, in base units, and omits transit. Its `cost` cells are the average USD cost per base unit of each position at the moment of export, including landed freight and duty, from the same cost layers Reports uses; a position with any unit of unknown cost has an empty cell. Receipt-cost evidence is returned separately in the `costs` field and full business history is available from `/api/pier/export`. The response also returns positive transit positions in a separate `transit` field. Complete in-transit transfers and physically reconcile the bins before accepting this as a cutover snapshot. The orders file contains only quantities not yet dispatched or cancelled. The optional reservation file aggregates each remaining order line's allocations by bin and emits one zero-quantity, empty-bin row for a wholly backordered line. It preserves allocation quantities and bin priority, but native reservation IDs are regenerated on import. The purchase-orders file contains committed PO quantities not yet received. These files do not reconstruct historic movements, receipt cost or shipment records; use the complete `rer export` archive when those records must be restored.

Read the response's `omissions` before staging its files. The importer reads the CSV in `files` and the documented submission metadata. The `transit` and `costs` fields are evidence for reconciliation. Bin barcodes and picking zones, party emails, ship-to addresses, sales prices, PO receiving destinations and original FX, stock holds, routing policies, business details and document templates are outside this CSV shape. Restore them and comprehensive business history with the full `rer export` installation archive. Reapply the checkout's name and accent through setup.

Reports CSVs are analysis downloads for reconciliation and carry source links to the exporting installation. The cutover importer accepts the native files listed above. Supplied dates in `orders.csv` retain their promise or request meaning. The native files omit supplier confirmations, carrier time zones, sales channel and explicit warehouse assignments on orders and POs. Reservation bins can still identify a sales warehouse where the allocation is unambiguous. Include those omissions in the cutover review when comparing overdue lines across installations. The full installation archive retains that data.

The native CSV shape omits cycle-count history and refuses export while a bin is awaiting recount. The complete installation archive preserves cycle counts, active holds and their links to recounts.

Books catalogue and valuation snapshots remain as immutable evidence after an otherwise unused cutover is undone. They do not consume stock or create an accounting obligation. Later stock work, reservations and financial documents still block undo. Payment readback alone does not invalidate an unchanged stock preview.

Private typed-field source custody remains owner-only after cutover undo removes the live definitions. Retained CSV originals continue to block unsupported subject erasure; undo is not an erasure operation.
