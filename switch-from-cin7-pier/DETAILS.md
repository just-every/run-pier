# From Cin7 Core to Pier: one invented company, one January

Not for merge. This folder is the record of a trial. The product changes are the commits before it.

## The company and the old service

Lumen & Reed imports lamps. It has two stores (Portland and Reno), 21 products, 2,203 pieces, eight customers, six suppliers, costs in USD and CNY, traders on 15 to 60 days, and a small web shop. It paid Cin7 Core 349 USD a month.

The old files follow Cin7 Core's exports: inventory list, availability workbook, open purchase and sales order details, two years of invoice lines (1,345), aged receivables and payables, customers, contacts, addresses and suppliers. They carry the usual mess: a customer in twice, a barcode used twice, a lamp without a cost, stock of minus 2, an expired resale certificate, an order line without a date, a discontinued lamp, and shelves that differ from the system.

**What was assumed.** Cin7's own help pages could not be opened from this machine. The required import fields, limits and prices come from search results. The report headings are from memory of the product, so a real export may name a column differently. Pier lets the owner map any column.

**Stand-ins.** The mailbox, bank statement, card service and web shop were small stand-ins at the network edge, each proven with one small case first. The old service was the exported files, which stayed as they were all month. Nothing real was contacted.

**Way in for the agent.** The public guides offer no connection for an agent without setting up an online installation. The agents installed Pier on the firm's computer, signed in with the local owner link and used the documented owner commands in API.md.

## How it ran

| Who | Version | Did | Time of the agent |
|---|---|---|---|
| First newcomer | the released one; the version with 19 cures from 15 January | the whole month, with Pier for stock and Pantry for invoices | 59 minutes until the move was done, 11 of them lost to a start that failed; 140 for the month |
| Second newcomer | with the first 15 cures | the move, first week, container, customs bill, Northgate, way out, on Pier alone | about 21 minutes |
| Third newcomer | with 19 cures | old unpaid invoices, resellers, one shipment and payment, way out | about 6 minutes |
| Fourth newcomer | with 23 cures | purchase orders to a store, a trader's PO number, broken returns, credit, payment | about 18 minutes; stopped before its closing answer to the owner |

None of them had seen Pier before. Each got the company's facts, the old files, where Pier is, and the owner's sentences.

Two things reached the first newcomer from outside. On 4 January it was told that a one-line start fix had been put into its copy, because the released version could not start any more once a sales order was open. On 15 January the owner mentioned that a newer version existed; the agent read the changes, tried them on a copy, saved everything and then took it.

The owner's time was not measured. She wrote nine messages and answered about 20 questions. One to two hours over the month is a guess.

The middle weeks were shortened to the days on which something happened.

## The move, in steps

1. Export from Cin7: inventory, availability by bin, customers with contacts and addresses, suppliers, open purchase and sales orders, receivables and payables. Count the shelves the same evening.
2. Install Pier and open the owner link.
3. **Imports → Move from your inventory system → Cin7 Core.** Upload the files. Use the count where it differs, and enter the rate for each foreign currency.
4. Name the store that receives the open purchase orders.
5. Read the preview, settle what it names (barcode twice, line without a date), approve and commit.
6. Enter customer terms, prices, credit limits and resale certificates.
7. Bring each unpaid invoice under its own number.
8. Compare pieces, value, open orders and receivables with the old lists, save a copy, and start.

## What does not come along

- Old invoices as papers, past payments, closed purchases.
- Price levels and standing discounts. They become one price per customer and product.
- Reorder minimums, supplier payment terms, contact names, weights in kg.
- Supplier bills still to pay. Pier alone has no place for them.
- Shop prices. The web shop is connected separately.
- Any trader the owner decides to leave out, with the reason they were blocked.

## What only the owner can do

Count the shelves. Say what the container cost in dollars. Decide promise dates and duplicate customers. Vouch for renewed certificates. Give the bank details for invoices. Switch off Cin7's link to the web shop. Approve write-offs. Give Cin7 notice, and save old bills and invoice papers first.

## The way back

1. **Imports → Take your records to another program**, on the last day.
2. Save the nine lists, the complete file, the invoice papers, and Pantry's package if you use it.
3. Check pieces, value, open orders and receivables against the store.
4. Switch off the web shop link.
5. Load products, customers, suppliers and stock into the other service, then open orders and unpaid invoices.
6. In Cin7, close the orders shipped since the move and enter the invoices, bills and payments of that time.

The first three were done, three times, and agreed. **Loading the files into Cin7 or any other program was not tried.** What is lost: who changed what and when, in a form a person can read, and the stock link to the shop until the next program has its own.

## Where Cin7 Core is better

- One program holds stock, invoices, supplier bills and a link to the accountant's books.
- It is online from the first day, for both stores. Pier on one computer is for that computer only. Online it needs the owner's own Cloudflare account, and the pages give no price for that.
- Purchase orders in the supplier's currency.
- Price levels and customer discounts.
- Web shop refunds, shipped status and more ready connections.
- Someone to call.

**Stay with Cin7** if several people in several places must work in it from day one and nobody will look after an online installation, if you buy in foreign currency every week, if your prices run on levels and discounts, or if your accountant relies on its link to the books. Pier fits a small wholesaler with an agent, few users, traders on terms and an owner who reads the weekly answers.

## The stops, worst first

| | What happened | Place | State |
|---|---|---|---|
| 1 | With one open sales order, `rer dev` waited ten minutes and gave up. The program was up; its start check took the shipped-lines bar for a loading bar. | `src/ui/orders/detail.tsx` | mended, `2e80a2b` |
| 2 | An invoice could only be paid through a card service. A bank transfer could not be recorded. | `src/pier/invoices/` | mended, `81727b3` |
| 3 | No place for what customers already owed. Dummy orders with new numbers were the only way. | `src/pier/invoices/opening.ts` | mended, `34924ce` |
| 4 | A part-received purchase came across as wholly open, and Cin7's sales report was not known. | `src/pier/import-presets.ts`, `import-cin7-sales.ts` | mended, `3cbb347` |
| 5 | Every purchase in another currency was refused at the move. | `src/pier/import-incumbent.ts` | mended, `1c7784f` |
| 6 | A customs bill after the goods was refused without connected books, or when any unrelated item had no cost. | `src/pier/late-landed-cost.ts` | mended, `f78aea9`, `445c5f1` |
| 7 | A new purchase order in CNY was accepted and read as dollars. | `src/pier/purchasing.ts` | now refused with a reason, `e5901d1` |
| 8 | Invoices showed twelve decimals and "case" for a single lamp, without order or PO number. | `src/pier/print/` | mended, `2e6ec6b` |
| 9 | A reseller with a certificate could not be invoiced without a tax rate. | `src/pier/tax-rules.ts` | mended, `26ed2a1` |
| 10 | Pantry always got 30 days, whatever was agreed. | `src/pier/books/planning.ts` | mended, `e68f57e` |
| 11 | Orders lost their numbers and their store at the move. | `src/pier/native-mapping.ts` | mended, `842e316` |
| 12 | Stock without a known cost could not be brought. | `src/pier/import-incumbent.ts` | mended, `75097d2` |
| 13 | The way out had internal keys only, without prices, terms, invoices or payments. | `src/pier/leaving/plain-lists.ts` | mended, `2c85dc1`, `c2825b7`, `d87c4f2` |
| 14 | Broken returns stayed in quarantine for ever unless books were connected. | `src/pier/returns.ts` | mended, `23e5d4d` |
| 15 | A trader's PO number on an order entered by hand was dropped without a word. | `src/pier/orders.ts` | mended, `46c2be1` |
| 16 | Moved purchase orders had no receiving store, so the order waiting for the container had no date. | `src/pier/native-mapping.ts` | mended, `6302dd0` |
| 17 | Without a card service an invoice could not be mailed from Pier. | `src/pier/invoices/` | mended, `b1532e3` |
| 18 | The Imports page stopped on a batch without filters. The bill of lading showed twelve decimals. No guide said where a late bill goes. | `src/ui/imports.tsx`, `src/pier/print/`, `docs/` | mended, `02b072e`, `c46fe34`, `50125e6` |

## Still open, with the smallest cure

| | Place | Smallest cure |
|---|---|---|
| Invoices written in Pier never reach Pantry (`pending-external-posting`). With both programs unlinked, Pantry has no cost of goods: its profit was 6,394.55 too high at the end of January. | `src/pier/books/planning.ts`, `nativeInvoiceOrder` | post each authorized Pier invoice, credit and received payment under its own number |
| The books CSV has none of Pier's invoices or payments, and the QuickBooks file is refused while one document has no price. | `src/pier/books/export.ts` | add both; export the rest and list what is left out |
| Pier alone has no place for supplier bills to pay or a refund expected from a supplier. | `src/pier/books/supplier-bills.ts` | a list of open supplier bills with due date and paid date |
| Purchase orders only in USD. The printed order lacks the price in the supplier's currency. | `src/pier/purchasing.ts` | keep currency and rate on the line, as moved orders already do |
| No price levels or standing discounts. | `src/pier/orders.ts`, `orderPrice` | a customer group with a price list |
| Stock value has no total while one item has no cost. | valuation report | show the known total and how many pieces are unvalued |
| The receipt's own table keeps the cost without a later bill. | receipt view | show the later bill's share in the same table |
| A count of an emptied place asks again for rows that are zero. | counts | prefill zero rows |
| What customers owe stands at the bottom of Sales orders, below many forms. | `src/ui/orders/index.tsx` | a place of its own in the menu |
| Invoice papers show "Record version" and "Template version" to the customer. | `src/pier/print/` | keep them in the file's data |
| Pages name rer 0.2.134; the checkout pins 0.2.241. Three of four newcomers noted it. | `README.md:13`, `RUN-LOCALLY.md:10`, `OPERATIONS.md:3` | name the pinned version |
| Up to 1,000 rows per file. Cin7 dates need the owner to choose the format. | `src/pier/import-presets.ts` | say it on the upload page |

**Not in Pier but on the way:**
- As the computer's main user, `rer` stops with "The cached Node runtime is unsafe or incomplete". The unpacked files belong to another user number. The advice it prints does not help; changing the owner of the files does. All four newcomers met it.
- The start check in `rer` should not take a bar with a fixed value for loading.
- Pantry's credit note asks the customer to pay the credit. Its account digits cannot be changed after opening.

## What an agent can do now that it could not

Move a Cin7 importer with open purchases in yuan, unpaid invoices and stock without a cost. Keep every order and invoice number. Record a bank transfer, also a short one. Add a customs bill that comes late. Invoice a reseller on their certificate. Put the trader's PO number on the bill. Write off broken returns with the owner's approval. Name the day an order can go out complete. Hand the owner plain lists to leave with.

## What the owner was told that was not true

1. 6 January: "Still owed to you: $6,004.40, not counting Joel's $390.00". It was 6,394.40 without Joel's. The books were right.
2. 4 January: for two shelves the count and Cin7's figure were swapped in the message (brass wall lights 73 counted, 76 in Cin7; sand lamps 38 and 37). The store had the right figures.

Everything else that could be checked was true.

## Undo

Each commit can be reverted alone, apart from later ones that build on it: `445c5f1` on `f78aea9`, `d87c4f2` on `c2825b7`. The tests in `46c2be1` also expect `d87c4f2`. No database change was made. Refresh the source lock afterwards. Invoices brought from an old system and payments recorded by hand stay in the records if their code is removed.

## Not tried

- An online installation, several people at once, real mail, real cards, a real Cin7 account.
- Loading the exit files into another program.
- Pier linked to Pantry for a whole month.
- Serial numbers, kits, pallets.
- More than one company. This shows ways it can go. It is not a rate.
