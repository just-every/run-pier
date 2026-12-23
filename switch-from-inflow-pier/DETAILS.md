# Leaving inFlow Inventory for Pier: one month, tried out

Not for merge. Everything here is invented: Fernlea Tea Wholesale, its people, shops, suppliers and money. Addresses end in example.com. No mail left the test network and no account at a real provider was used. inFlow itself was not opened: its export files were written by hand from its published column names.

Did the company get to money in the bank? Yes. 15 parcels left once, 15 invoices for 3,051.31 went out, 12 bank payments of 2,409.49 were entered at the right invoices, and an independent count found the stock right in all 468 places. Nothing was doubled. Two details were lost in the move: the suppliers' email addresses, which now move, and one shop's 5% discount, which Pier cannot hold.

This was possible only with the changes listed below. With the released version the company stopped before its first posted record.

One company shows ways it can go, not a rate.

## Facts for a page "Coming from inFlow Inventory"

### Steps of the move

1. In inFlow, go to Settings > Export and save product details, stock levels, customers, vendors, sales orders and purchase orders as CSV. Keep the untouched files.
2. Install Pier on one computer. Make a second copy to practise in.
3. Give your agent the files. It writes the independent stock check and lists what needs an answer: negative stock, lots without a date, orders sent in part, products without a cost.
4. Answer from the shelf, not from inFlow.
5. Preview the move in the practice copy and compare products, units by lot, shops with terms and limits, open orders and purchases. Split a large move by product, one part at a time.
6. On a quiet day export again, move into the real Pier, compare again and make a backup.
7. Enter your address, bank details for the invoice, tax table and invoicing policy, and connect a mail service.
8. From that day, enter orders, deliveries and parcels only in Pier. Collect the old invoices in inFlow.

### What comes along

Products with general price, cost, barcode, pack and unit. Stock by bin, lot and expiry date. Customers with email, contact, billing address, payment terms and credit limit. Suppliers with email. Open sales orders with price, customer PO, ship-to and old number. Purchases still to come.

### What does not come along

- Past orders, invoices, payments and purchases. Invoices still unpaid stay in inFlow, and Pier does not count them against a credit limit.
- A customer-wide discount, pricing schemes, reorder levels, usual shelves, categories, product descriptions, notes on shops, and the supplier usually used for a product.
- Services, cartons, inactive products, quotes, cancelled orders. A part-sent order moves only as its remaining quantity, prepared by hand from the export.
- A lot that already expired moves and stays in stock, but Pier does not ship it.

### What only the owner can do

- Say what is really on a shelf where the old numbers cannot be right.
- Say yes to the move, to an order over its credit limit, to old goods being sold or thrown away, and to a reminder.
- Read the bank account. Pier records what the owner saw arrive.
- Get a mail service and a sending address, and check inFlow's notice period.
- Copy the backup to another disk.

### Time

| Who | What | Minutes, measured or assumed |
| --- | --- | --- |
| Agent | Install, practise the whole move, write the questions | about 30, with the changes below |
| Agent | The real move with checks and backup | about 10, of which 1 for the four parts |
| Agent | An ordinary day: parcels, invoices, mail, summary | 3 to 5 |
| Agent | Weekly backup, with Pier away | 2.5 to 3.5 |
| Owner | Answer 18 questions, some from the shelf | about 60, assumed |
| Owner | One message a day, reading one answer | about 5, assumed |

### Cost

Pier has no monthly fee. The company paid inFlow 379 US dollars a month, by its own account, and keeps paying during the overlap. A mail service and a second disk may cost extra. Published inFlow plans were read only through search summaries that disagree (99, 299 and 499 US dollars a month billed yearly in the newest), so check the price page before quoting.

### The way back

1. Stop work in Pier and make a backup.
2. On Imports, download the eleven spreadsheets and the complete business records.
3. Export everything from inFlow, then close there the orders and purchases that were open on moving day, or they count twice.
4. Load products, customers and suppliers, then open invoices and purchases, then the stock.
5. Set old lots that are gone to zero. Block recalled lots by hand.
6. Compare totals before the first order.

What would be lost: which lot went to which shop stays a separate list, the block on a recalled lot becomes a note, credit notes stay PDFs, and who approved what stays in the complete export. Loading the files into inFlow was not tried.

A backup from the last day was restored into an empty copy in just under three minutes. All 22 business tables were identical, and it opened.

## Where inFlow is better, and who should stay

- It runs for everybody at once in a browser and on phones. Pier on one computer opens only there; other devices need it hosted.
- It keeps reorder levels, pricing schemes and discounts per customer, and the usual supplier per product. These would have to be set up again.
- Its past orders can be searched. Pier starts with an empty past.
- Someone else runs it, backs it up and answers the phone.

Stay with inFlow if several people work on phones and you want no hosting, if discounts and pricing schemes decide most of your orders, if you search old orders daily, or if nobody, person or agent, will look after a backup each week. The change is worth looking at if you need each parcel traced to its lot, orders stopped at a credit limit and invoices per parcel, and one person or agent does the office work.

## The stops, worst first

"First try" is the released version. "Second try" is a new helper who knew nothing of the first, with the changes.

| | What happened | Place | Mended |
| --- | --- | --- | --- |
| 1 | A bank transfer, check or cash could not be recorded, so nothing was ever paid without a card service | `src/pier/payments/received.ts` | 18d56be |
| 2 | Stock in lots with dates could not be opened | `src/pier/import-incumbent.ts`, `import-layouts.ts` | 3bb53a2 |
| 3 | An invoice could not be mailed without a card payment link | `src/pier/print/commands.ts` | 2d70013 |
| 4 | Open orders lost price, address and old number | `src/pier/import-order-terms.ts` | 2861f7f |
| 5 | Customers lost terms, limit, email and address, so invoices fell due at once | `src/pier/import-customer-terms.ts` | 7f52e27 |
| 6 | With real data a page took 14 to 30 seconds | `src/pier/proposals.ts` | 12e89da, now under 1 second for the answer |
| 7 | Once an order showed its shipping progress, Pier on the own computer never reported ready after a restart | `src/ui/orders/detail.tsx` | 009770e |
| 8 | No general sales price; 9,900 customer prices would have been needed | `src/pier/pricing.ts` | d9a27d3 |
| 9 | A product without a cost could not open | `src/pier/import-reconcile.ts` | 68cb0c3, value stays unknown |
| 10 | 74 products without a description and 91 finished order lines had to be handled one by one | `src/pier/import-inflow-sales.ts`, `src/ui/import-row-retention.tsx` | abce655 |
| 11 | The Imports page did not open for a move staged without filters | `src/ui/imports.tsx` | e3804f2 |
| 12 | Papers showed 58.800000000000 and the wrong unit's price | `src/pier/print` | 84fd35a |
| 13 | Leaving needed a program written for it | `src/pier/record-lists.ts` | ac49970, and 8110239 for lots in the native snapshot |
| 14 | A credit note had empty labels, called its date an invoice date and did not name the invoice | `src/pier/print/other-sources.ts` | 6dcb18a |
| 15 | Supplier email stayed behind | `src/pier/import-presets.ts` | 6dd40aa |
| 16 | Receiving, returning, recalling and counting by lot were found only by reading the program | `API.md`, `docs/traceability.md` | 042ed66, d0b91b8 |
| 17 | Splitting a large move, the tax table and the invoicing policy were found only by trial | `docs/move-in.md` | a92b831 |

### Still open: what a real owner would stumble over

| | What | Place | Smallest cure |
| --- | --- | --- | --- |
| 1 | A move of 220 products in lots does not fit one batch (2,000,000 bytes), so somebody must split it | `src/pier/imports.ts`, `src/pier/import-kit.ts` | Keep source rows in rows of their own. Needs a migration, so it is only written down |
| 2 | Every page load and each refresh carries about 10 MB, 6 MB of it retained import files; a command takes about 4 seconds | `src/pier/api.ts`, state answer | Leave originals and source rows out of the state and load them when a batch is opened on Imports. Import summaries, stock and activity pages read a few of these fields and must be served them |
| 3 | An install on one's own computer has no supported way to send business mail; the test used a changed local start file | `src/server.dev.ts` | Accept the mail settings from a private file on a local start |
| 4 | Nothing in the menu answers "who owes us money"; the bills are reached through an order | `src/ui/shell.tsx`, `src/ui/orders` | A list of open invoices with due date and shop |
| 5 | An invoicing policy must be saved for each shop, 45 times, and a tax table is needed even where nothing is taxed | `src/pier/invoices/draft.ts` | One default policy for the company |
| 6 | An order for a shop cannot ask for a certain lot or a minimum time before expiry | `src/pier/orders.ts`, `src/pier/trace-core.ts` | An optional earliest expiry on the order line, used when stock is reserved |
| 7 | A payment does not release an order held at the credit limit; an owner must override | `src/pier/customers/credit.ts` | Check held orders again when a payment is recorded |
| 8 | A recall notice has no message of its own; a shipment sheet with changed text was used | `src/pier/print` | A recall notice made from the lot trace |
| 9 | Units found in a count have no cost, even when the lot has one | `src/pier/costing.ts` | Offer the lot's cost for approval |
| 10 | Deliveries and shipments carry the day they were entered, not the day on the paper | `src/pier/purchasing.ts` | An optional received-on date, never later than today |
| 11 | The agent connection has no tools for imports, invoices, payments or returns; an agent works through the signed-in commands | `src/pier/agent-door` | Add read tools for invoices first, then drafts for approval |
| 12 | Documents carry Pier's own boat picture until a logo is set | `src/pier/print/templates.ts` | No picture until the owner adds one |
| 13 | The product contract still says that every emailed invoice carries a pay link | `CONTRACT.md`, PRINT-001 and PAY-001 | Change the wording after a ruling |

### In shared parts, reported only

- The start guides name installer version 0.2.134 while the project pins 0.2.241 (`RUN-LOCALLY.md:10`, `OPERATIONS.md:3`, `SEED-COMMAND-CONTRACT.md:3`).
- `rer dev --stop` often ends with "could not confirm cleanup (Local runtime storage drain timed out)" and code 4, although the records were whole each time.
- `rer install` once refused its own cached Node runtime, and the advice it printed did not help.
- `rer preview --detach` failed with only "Local lifecycle failed (Error)".
- A finished local export is stored as "aborted" in `rer_portability_jobs`. The file is good; the word is not.

## What an agent can now do that it could not

Move stock with lots and dates; bring prices, terms, limits and addresses; record a bank payment and take it back; mail an invoice, credit note or statement that says where to pay; receive, return, block and count by lot from the written instructions; hand over plain lists for another service.

## How each change is undone

Each cure is one commit and can be reverted by itself, newest first where two touch the same file. None needs a migration. In a running company: a recorded payment is taken back with `payment.received.reverse`; an accepted move is undone on Imports until something was shipped or changed; a general price is changed or removed like a customer price; the lists only read.

## What was told to the owner that was not true

- "193 units with no known cost", stock worth 78,125.54, on 22 January, 10 and 11 February. The found Genmaicha had a cost of 2.29 in the old files, so 192 units and 78,127.83. The helper repeated what Pier says (open point 9).
- The list "what is not in" of 28 December left out the supplier emails and the discount.
- "Set 15 old batch places to 0": 16, if a changed date makes another place.
- The backups were called checked. That turned out true, but nobody knew until one was restored on the last day.

Not as the owner wished: on 8 January the helper sent 36 Masala Chai from the newer lot and kept 6 older ones back, without asking first. It said so the same day.

## What was read and what was assumed

None of inFlow's pages could be opened from the test network. Its help pages on lot tracking and expiry dates, importing lots, exporting data, credit limits, payment terms and the API, its price page and the August 2026 news on lot tracking were read only as search summaries. Assumed: the order of the lot columns in the stock export, one row for each lot, the credit limit kept in Custom1, and that an account stays open until it is cancelled.

## Not tried

Loading the files back into inFlow. A real mail service, a real delivery to a mailbox and any reply. A card payment from start to end. Several people at once, a phone on the packing floor, and Pier hosted online. Serial numbers. Sales tax above zero. Foreign money. More than 220 products. The changed supplier email and the eleven lists were tested on their own and against the last day's records, not by living another month.
