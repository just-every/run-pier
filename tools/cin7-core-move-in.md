# Cin7 Core move-in for Ternline Wholesale

Cin7 Core's published API v2 GET response file shapes are the source. Each supplied JSON file holds one untouched response body, with a paginated index alongside the individual sales and purchase responses. The saved files are inert. No Cin7 credentials, data access grant, network fetch, customer invitation, email, subscription change or SMS is needed to load them. The fixture uses only invented records. [Cin7 Core API v2](https://coreapi.cin7.com/) · [Cin7 Core API authentication and setup](https://help.core.cin7.com/hc/en-us/articles/10113609017359-API-V2-introduction)

## Source to destination

| API surface | Pier mapping | Evidence and limits |
| --- | --- | --- |
| `/me` | Confirms base currency and cutoff timezone | Base currency must be USD. Product costs use the source base currency. Original settings remain in custody. |
| `/product` | ID, SKU, name, base UOM, barcode, category, carton quantity and archived status become catalogue fields. Average cost supplies opening unit cost. | Ordinary stock with FIFO costing is supported. An unset carton quantity yields an individual unit. Deprecated ordinary items remain archived. Long descriptions, attachment links and unsupported product settings are named in the receipt and kept in the original. |
| `/ref/location` | Warehouse names and bin IDs/names map to native stock locations. A warehouse with no bins uses its own name. | A bin repeated in the warehouse's nested list and as a top-level child is one source bin. The flat location record supplies its name and state. Deprecated and special-use locations are reported. |
| `/ref/productavailability` | Product ID plus location/bin join to catalogue and locations. Positive on-hand units post one opening movement with exact unit cost. | The independent stock check must match by bin and unit. Zero balances need no movement. Lots, transit and stock on deprecated items require separate reconciliation. Positive source allocations block cutover when there is no exact mapping for them. |
| `/customer`, `/supplier` | IDs distinguish counterparties with the same display name. Primary/default email and customer contact and address details are visible to the owner. Recognised customer payment terms use Pier's native terms. | Customer contact details and addresses use Pier's existing text profile. Supplier records have one email. Source contact preferences, extra terms, address defaults and unsupported business fields remain in custody. Deprecated counterparties are excluded because Pier lacks an equivalent inactive counterparty state. |
| `/saleList` and `/sale` | The list checks detail coverage. An authorised wholly backordered sale becomes an open native order, with its reference, customer, location, calendar ship-by date and exact line quantity and price. | Each source line gets its original order ordinal and an explicit zero allocation. Duplicate same-product lines remain distinct. Picked, shipped, part-allocated, voided or otherwise unsupported sales and lines have named dispositions. |
| `/purchaseList`, `/advanced-purchase`, legacy `/purchase` | The list checks detail coverage. An authorised wholly unreceived purchase becomes a committed open order with its reference, supplier, warehouse, calendar due date, quantity and price. | No opening stock is created by a PO. Existing receipt lines, invoices, charges, history and unsupported states stay in the original and are reported. |
| Cin7 Users and Roles and B2B logins | No credential or access is issued by this adapter. | The documented API response files do not identify staff accounts, roles, sign-in subjects or B2B memberships. A company-owned identity handoff is still required to preserve those accounts. A customer contact and communication preferences never create sign-in or delivery permission. |

A repeat of the same input with the same namespace and manifest reuses the original stage and commit identities. It adds no stock, orders, contacts, correspondence or commands. Old-system attachments are retained as source links only. [Cin7 user administration](https://help.core.cin7.com/hc/en-us/articles/11282072728975-Introduction-to-users)

## Agent rehearsal

Use the fixture [manifest](../tests/fixtures/movein/cin7-core-v2/manifest.json) as the file list pattern. Save all pages for each indexed endpoint, including empty first pages. Provide the same snapshot cutoff and source timezone. Supply the company's independent stock check with `Warehouse,Bin,Unit,Quantity,Value` from a separately reviewed valuation. The fixture's CSV encodes the synthetic scenario's expected totals. It does not stand in for independent source evidence at an actual cutover.

Use the current owner's Pier session and keep its Cookie header value in a private file. Preview first. It returns proposed counts, exclusions with file and JSON pointer, retained fields, batch ID and version. It writes the preview and its custody trail while leaving working records empty. When an installation already contains working data, take a restore point through `rer export` before committing.

```sh
node scripts/move-in-cin7.mjs preview "$PIER_ORIGIN" "$OWNER_COOKIE_FILE" "$CIN7_MANIFEST"
node scripts/move-in-cin7.mjs apply "$PIER_ORIGIN" "$OWNER_COOKIE_FILE" "$BATCH_ID" "$BATCH_VERSION" "Owner reviewed the source counts and stock check"
```

The owner reviews the exact version and approves the apply step. Repeat the same commands and reason after a lost reply; existing command identities recover the original response. Name a new mapping revision for a deliberate restaging after review or undo. Each command has a 60-second HTTP timeout. Reviewers can open the Imports batch to see dispositions and fetch retained originals. Read caller and size limits in [Move into Pier](../docs/move-in.md).

The fixture includes two paginated sets of products and customers, three live warehouses, Unicode and leading-zero barcodes, a long multiline product description, a link, deprecated records, repeated contact display names, identical lines of the same sale, a voided sale, an archived purchase receipt and a ship-by timestamp with a positive offset. An API regression test supplies a duplicate live product ID, a missing page, a missing sale detail and a positive allocation and checks that the review cannot advance.
