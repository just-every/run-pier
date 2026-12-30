# Books and reconciliation

Pier sends its accounting to **Pantry**, the bookkeeping app from the same family: invoices, bills, payments and reports, on your own computer or your own Cloudflare account. Pier stays the record of quantities and stock cost; Pantry holds the ledger.

## Get a Pantry

No Pantry yet? Start one on the same computer as Pier with one line:

```sh
rer dev just-every/run-pantry
```

Open the link it prints, finish Pantry's setup and choose its chart of accounts. [Run Stall and Pantry beside Pier](run-beside.md) covers ports and stopping. Pantry's own guide is at [run-pantry.com/run](https://run-pantry.com/run).

Pier posts stock to an inventory account and the cost of what ships to a cost of goods account. A new Pantry chart has neither: in Pantry open **Books → Chart of accounts → Add an account** and add, for example, `1300 Inventory` (type Asset) and `5000 Cost of goods sold` (type Expense). If you pay freight or duty on deliveries, add an Expense account for them too, for example `5200 Freight and duty in`: enter carrier and customs bills against it in Pantry, and Pier moves the part it spreads over received stock into Inventory. Choose **Ordinary account** for Role on these Inventory, expense and income accounts. Add an Income account for product sales too if you want one apart from Service revenue.

## Create Pier's credential in Pantry

1. In Pantry, open **People & settings** and scroll to **Integration credentials**.
2. Name it **Pier** and tick Contacts, Invoices, Bills, Journals, Documents, Payments readback, Record external payments, Vendor credits read and write, Reports and Post approved sibling records.
3. Choose **Create integration credential** and copy the value. Pantry shows it once; it starts with `pantry_integration_`.

Pantry names the currency of its books only to a credential with Contacts, Invoices, Record external payments and Post approved sibling records, from version 0.3.25 on. Without that, sales wait; see [Books in another currency](#books-in-another-currency).

The credential cannot sign in, manage people or move money. It keeps working until you revoke it in the same place in Pantry.

## Connect in Pier

Open **Books → Books settings** (or `/app#books/settings`). Enter Pantry's address, copied from its browser tab up to the first single slash (for example `http://localhost:8790` on this computer, or `https://books.example.com` once Pantry is online), and paste the credential. Choose **Check Pantry and load accounts**. Pier checks the credential has every permission it needs, names any that are missing, and lists Pantry's active accounts. Pick the inventory, cost of goods, sales and (optionally) damaged-stock and freight-and-duty accounts from those lists, confirm the tax treatment, and choose **Connect Pantry**. You never copy an account ID or a browser cookie.

For Stall orders and invoices paid through Stripe, also pick **Stripe payments**. In Pantry open **Bank → Statements → Add a bank or card account** and create the account holding the Stripe money: use Checking or a separate Asset chart account with the **Bank or card** role. Enter its actual last four digits, opening statement date and balance. Load accounts again in Pier and choose it. Pier records the payment already collected; it never charges a card or initiates a payout. For a sale Pier enters, each invoiced share has its own payment reference containing the original Stripe payment ID. An existing mismatched payment or reversal stays in review.

If you record bank transfers, checks or cash on your invoices in Pier, pick **Payments you record**: the Pantry bank account that money arrives in.

**Paid Stall sales** sets who is responsible for entering a shop sale in Pantry.

- **Pier enters each sale when its parcel leaves** is the default. The invoices of all parcels together are what the buyer paid, postage and downloads included, and Pier prepares credits from successful refunds reported by Stall once the parcels are settled. [When the money moves](#when-the-money-moves) says how you clear the Stripe account. See [Orders from the shop's own checkout](stall.md#orders-from-the-shops-own-checkout), also for the sales that wait for you, such as those with sales tax.
- **Entered from Stall's sales export** is for a company that records Stall's own export in Pantry, or whose agent does. The export carries the whole sale. Pier then posts only what the shipped and returned goods cost.

### Who enters a sale after a switch

Check **Books → Ledger connection** before recording any export. **A refund follows the original sale**, even if the goods leave or money goes back after the switch. Keep the seller, full shop order ID, recorder and invoice numbers together on both sides of each change. Two shops can use the same market and order number and even share an outside sale ID. Check the original shop connection, seller account and receipt before attributing a payment or refund to either sale.

- Pier uses the date on the checkout payment (normally UTC), the day staff received a manual payment, or the Pier order creation date when no payment date is available. Outside sales use their Pier entry day. Stall exports by shop day. Compare the shop time zone with the payment time around midnight, including the days either side.
- Switching to export starts a period on the day after the latest Stall sale day with a Pier invoice attempt or a decision in the review queue. With none, it can cover earlier orders too. Switching back closes the period **through the day of the change**, inclusive. Check every period. For example, with export from 10 through 15 June, a 9 June Pier sale refunded on 12 June stays with Pier. A 15 June export sale refunded on 18 June still needs its export credit.
- Check **Sales orders → the order → Books** for every parcel, then **Books → Accounting documents** for the status, reason for skipping and Pantry reference. An earlier attempt, an invoice found from the export or a person's decision can matter more than the date. Check hand entries too. A pending parcel or an unknown outcome can still become a posting. Leave it on its original path.
- **Skipped** for Stall means Pier left the sale to the export. Even an older row saying “Entered from Stall’s sales export” can have no invoice in Pantry. The cost journal can post either way. Check the actual invoices and credits in Pantry. If you find both a Pier and an export invoice, save both references for the bookkeeper. Never void an invoice named by a credit, used or unused.

**Check older entries under other numbers.** Pier looks for the export invoice by its expected number and a memo beginning with `stall sale` followed by the full sale ID. A renumbered or hand-entered invoice can escape the duplicate warning. Search Pantry by the original payment reference, full sale ID and customer. Compare the old and new document IDs, notes, parcel invoices and any credits with the seller’s receipt. If you cannot establish which sale a record belongs to, leave it for the bookkeeper.

It is safe to read a day to check it. **Do not record a mixed day or page wholesale.** It can bring Pier's sales a second time or a later refund of a Pier sale. If Pantry asks for that sale first, do not send it. Stop for the bookkeeper when the dates, records or recorder disagree.

**Sales a shop made in another place** follow the same choice, by the day they were entered in Pier. When Pier enters them, the invoice is what the buyer paid, with postage, and a refund is credited when the shop says money was paid back. On Pier's path a sale waits in the review queue while nobody has said what was paid, or when it was paid in another currency than USD. If goods came back and the shop has not said whether it paid anything back, a notice says so. An order from the shop's own checkout that was paid in another currency than USD waits there too. Before you enter such a sale yourself, look in Pantry for it, also under the export's invoice number that the queue names. See [Sales made in another place](stall.md#sales-made-in-another-place), also for what to do with [those that 0.1.11 or earlier entered at your list price](stall.md#outside-sales-from-pier-0111-or-earlier).

Pier encrypts the credential with the installation secret. Business exports, installation archives and pending browser commands never contain it. Pantry over plain HTTP is accepted only by a local Pier on the same computer; an online Pier needs Pantry's HTTPS address.

## When the money moves

**Check every refund before recording a payout**, and update Pantry first. What Pantry does with a refund whose credit is missing depends on its version. We gave both versions the same invented sale with two equal refunds, A and B, and only A's credit in the books. Then came a payout that names B ([the test](books-developer.md#split-refunds-and-a-change-of-recorder)).

- **Pantry 0.3.42 or later leaves B waiting.** The payout says `booked-with-lines-waiting`. The refund's amount stays in the processor's clearing account, such as **Stripe payouts**, until its line is settled. That balance is an open question, not an error to clear. Once B's credit was imported, sending the same payout again settled B on its own credit.
- **Pantry 0.3.41 used A's credit** and still said `booked` and `matched`. Importing B later and sending the payout again left it there. Pantry's notes name 0.3.25 to 0.3.41 as affected. Do not record a payout with refunds, or settle a waiting line, on those versions.
- **Updating Pantry mends no earlier match.** Compare each refund in payouts recorded on 0.3.41 or earlier once with the processor and the shop, and give every mismatch to the bookkeeper. A line that began to wait on an older version may have lost its first IDs and can go on waiting.

An equal payment ID, amount, date or net deposit, or a zero balance, does not show which refund was settled. Read [Pantry's notes for 0.3.42](https://github.com/just-every/run-pantry/blob/v0.3.42/CHANGELOG.md#0342--2026-12-27) for its other limits. They say that its independent bookkeeping comparison was stopped and never finished, so have your bookkeeper compare the first payouts line by line.

**For an already booked or rebooked payout**, read the current refund and linked credit in Pantry. Trace that credit back to the original invoice and seller. Use the seller’s records to link the payout transaction and processor refund ID to the shop refund ID on that credit. A replacement journal or a newly imported credit for B can leave the refund linked to A. If B’s credit is missing, points to another sale or cannot be distinguished from A’s, keep the original and current references for the bookkeeper. Do not repeat the transfer or refund, or send the payout again to test the link.

### Sales entered from Stall's export

1. **Collect all the days first.** With separate Stall access, read `stall.sales.export` for the sale and each refund day, even across periods. Keep the same dates and use `next` as `cursor` until null (25 records per page, including `leftOut`). Check `period.timeZone`. Compare with the original orders and processor records. Read again from the first page if the data is stale, a refund changed status or a day is incomplete. Investigate every relevant `leftOut`, pending, failed or unrecorded refund.
2. **Check what reached Pantry.** For sales [owned by the export](#who-enters-a-sale-after-a-switch), the sale must be there before its refunds. For each complete export-only page recorded through `pantry.sales.record`, check every `recorded`, `existing` and `refused` entry and any `remaining`. A page can succeed only in part. Account for every row and require zero remaining. Compare the actual invoice and credit notes even for `existing`. Pantry 0.3.42 refuses a refund sent again with another Stripe reference; 0.3.41 or earlier calls it `existing`. Keep the document numbers of the first import, because the same sale or refund under another number is entered again. If a day, page, sale or credit is missing, hold the payout and have the bookkeeper reconcile the gap first.
3. **Trace the IDs.** Keep each checkout refund's full Stall `id` and match its `saleId` to the sale's `id`. Match its own `payment.reference` (Stripe refund ID) to the processor refund and the sale's `payment.reference` to the original payment. On an expanded Stripe refund transaction these are `source.id` and `source.payment_intent`. Check any Stall IDs in its metadata too. Keep a copy of the original transaction ID and its source. Pantry 0.3.42 repeats the refund and payment IDs on each line as `processorRefundId` and `paymentIntent`; 0.3.41 or earlier omits them. If the payout's IDs name a Stripe account (`stripe:ACCOUNT:ID`), the shop's records have to name it too, or the line waits. Compare dates, currency and amounts in minor units.
4. **Verify both documents.** Use `number` and `saleNumber` to find the credit and invoice. Checkout numbers use only the first 18 characters of the ID, with `R-` on credits. Confirm the full IDs and payment references in the Pantry notes and check the credit names that very invoice. Save the Pantry document IDs. If any link is uncertain, stop. Do not rely on a short number or a shared payment ID.
5. **Check the result line by line.** Only for an unbooked, fully verified export payout under your usual manual process, use the complete processor report once with `pantry.payout.record`. This writes to the books. Compare each refund line's `id` with the original transaction and its `record.creditId`, `credit`, `invoiceId` and `invoice` with the pair above. `record.refundId` identifies Pantry's refund. With separate Pantry invoice and refund read access, follow the refund link on `pantry://invoice/<invoice ID>` and check its `credit_id` and `credit_number`. The refund alone does not show the original Stripe ID. Check all fees and the actual bank deposit too.
6. **Settle a waiting line only with its own credit.** On Pantry 0.3.42 or later, read the line's `reason` and `references`. If the shop's refund is confirmed and its credit is missing, import that refund once, check the credit as in step 4 and send the same payout again. The transfer is not booked twice. `sameAmount` lists candidates, not matches. If an ID disagrees, leave the line waiting for the bookkeeper: an ID it has named cannot be taken back.

### Sales entered by Pier

Look for **all** `PIER-INV-…` parcel invoices. The card payment on each uses `stripe:<payment ID>:<invoice number>`. Follow the Stall refund ID in the Pantry credit line **Paid back on …** to every `PIER-CR-…` for it and verify each linked parcel invoice. The owner's **Books → Download CSV** also pairs the refund ID in **Description** with each credit **Reference**. It cannot confirm posting. One refund can span several credits. For example, on two $14 parcels, refund A of $10 can use the first invoice and B of $10 can use $4 on the first and $6 on the second. Check each share once. Check the original shop record for the link to the Stripe refund. A stock return, an open credit or an invoice marked **Reconciled** does not prove cash went back.

For a verified Pier-only payout with no other booking or automatic Stripe posting, keep the existing manual clearing process. For example, a fully shipped $97 sale with $70.50 actually refunded and no fees leaves a $26.50 deposit.

1. Check for earlier applications and refund records first. For each verified, still unrecorded share of money already paid back, use **Record a refund made outside Pantry** on the exact open credit (`pantry.refund.record`), with its amount, actual day and Stripe account. This records history only. If the day precedes the credit or the available amount differs, stop.
2. Record the payout once with the usual journal (`pantry.journal.record`). Debit the bank for $26.50 and credit the Stripe account for $26.50. With fees, debit the actual deposit and the fee expense and credit the Stripe account for their sum. Do not also use `pantry.payout.record` for these entries.

**Cash, checks and bank transfers.** Pier leaves the invoice owed until you record the confirmed receipt once in the account it reached. Check what the credit already reduced. For an already paid invoice verify the actual refund from the account it left as in step 1.

### When to stop

**Stop for the bookkeeper** on missing or ambiguous links, partial or refused imports, duplicate or reversed postings, mixed payouts, automatic Stripe booking, or a payout already booked differently. Preserve the original sale and refund IDs, dates, pages and refusals, invoices, credits, payments, payout and transaction IDs, matched records, journals and bank evidence. Mark exactly which link is missing or wrong, including earlier corrections. If a credited refund later failed, check the failed ID and any replacement separately. Never assume the earlier credit belongs to the replacement. Have the owner verify the books before resuming.

**Never send money, repeat a refund, transfer a balance, add a balancing journal, re-enter a sale or send a payout again to make the figures agree.** Sending it again is only for a waiting line on Pantry 0.3.42 or later whose missing credit you have imported and checked. Leave disputed entries in place. An empty [Pier agent queue](agent-access.md#the-books) cannot clear them.

## Books in another currency

Pier's amounts are in USD, and it converts nothing. Before each sale, credit or payment is sent, Pier asks Pantry which currency its books are in, also when the connection or the books behind it changed since the goods left. In any currency but USD, or when Pantry does not say, nothing is sent and the entry waits in **Books → Review queue** with the reason. Once the books are in USD again, Pier enters what waits by itself, once.

- If your books are kept in the currency your shop sells in, choose **Entered from Stall's sales export** under **Paid Stall sales**.
- **A sale can be missing without a line in Pier.** If Stall's export enters your sales and one was paid in another currency than your books, Pantry refuses it and Pier only notes that the export enters it. Pantry's answer to the export lists it under `refused` with its number. Give the bookkeeper the refused sale number and every linked refund to check before any manual entry. Never guess a conversion. Pier posts what the goods cost in any case.
- If Pantry does not say its currency, finish its business setup, update it to 0.3.25 or later and give Pier a credential with every permission listed above.
- Versions up to 0.1.11 did not ask. In books in another currency their invoices and credits stand at the USD figure, 26.95 for USD 26.95. Pier leaves them as they are. Correct each once with your accountant.
- What the goods cost, supplier bills and supplier credits still go in at their USD figure. Connect only books kept in USD if Pier shall enter those.

## When the connection breaks

If you revoke or replace the credential in Pantry, Pier's next sync stops at the first refusal and Books shows **Connection broken** with the fix: create a new credential in Pantry and choose **Reconnect Pantry**. Nothing is sent while the connection is broken, and nothing is lost: pending documents wait in the queue and resume after reconnecting. To rotate a credential, create the replacement, reconnect Pier with it, then revoke the old one. **Disconnect** stops Pier sending without touching Pantry.

## What posts

- Item versions become exact item-definition evidence attachments. Pantry has no native item catalogue. Pier remains the quantity and cost subledger.
- A buyer records the actual supplier invoice against a committed PO, with billed quantities, unit prices and explicit quantity/price percentage tolerances. Pier names receipt shortfalls, cumulative invoicing above the PO, PO price differences and receipt price differences. Hold records a reason; approval checks the exact current evidence and permits only differences within the reviewed tolerances. Each line needs unused, valued USD receipt evidence. Partial invoices allocate receipts once, in approval order. A later receipt completes earlier approvals first.
- An approved invoice posts one Pantry payable, debiting the mapped inventory account for its actual invoiced amount. Its immutable invoice, PO, tolerances and approval evidence attach to the bill. New receipts alone create no payable. Already-sent receipt-generated bills retain their original identity and payment readback, and their receipts cannot be billed again. Unsent receipt-generated proposals are replaced by this invoice review. Price/quantity variances may leave a visible inventory-account reconciliation difference; Pier does not invent an adjusting journal.
- If the supplier credits a shortage before approval, open **Books → Supplier invoices → Review invoice**. **Release matched payable** shows the required credit at the original invoice price and the remaining receipt-backed payable. Enter the actual supplier memo reference, amount and evidence, then choose **Record credit and release payable**. A connected Pantry receives one bill for the net amount with the original invoice, approval, credit memo and receipt-match evidence attached. The credit leaves the outstanding PO quantity available to receive and invoice separately.
- Buyers with purchasing cost access can review invoices and record the memo in Books. Owners manage the Pantry connection, payment balances and accounting exports.
- Freight and duty you enter on a receipt are spread over its lines in whole cents (largest remainder, so the parts add up exactly to what you entered) and post one journal: debit inventory, credit the freight-and-duty account you picked, which is where the carrier and customs bills are entered in Pantry. Until that account is picked, the journal waits in review with that reason. Receipts landed before cents were whole are re-split once, the next time Pier syncs.
- An invoice you write in Pier is entered once you authorize it; see [Invoices you write in Pier](#invoices-you-write-in-pier). For eligible sales that Pier enters, each shipment creates one sales invoice for its shipped lines, due by the payment terms agreed on the customer in Pier (without agreed terms, Pantry's own default applies), and every shipment posts one balanced cost-of-goods journal: debit cost of goods, credit inventory. Shipment quantities and original references stay in the descriptions. Freight and handling entered on the order are on the invoice of its first shipment. When that invoice reached Pantry before Pier did this, add the freight in Pantry. A customer PO saved on the order is printed on the invoice. Pier fills in the customer's email in Pantry only when Pantry has none, and never changes the terms or the email saved there. Stock cost layers are kept in whole cents, so a partial shipment's cost is rounded to the cent and the last unit out of a layer takes the remainder; the layers always add up to the receipt's landed total. Amounts with fractions of a cent from the source (a sales price such as 0.125 each), missing prices, unknown USD costs and zero-cost/zero-price financial documents wait for review rather than silently rounding or inventing values.
- Each stock change sends an inventory valuation evidence attachment. Pier also compares its current valuation to Pantry's posted inventory account balance through the latest source-document date (shown on the reconciliation row). A supplier invoice dated today in your time zone is included even before UTC reaches that day. A difference stays in the same review queue, including unsupported returns, receipt reversals and other adjustments until the accountant reconciles them. Valuation snapshots do not post inventory a second time.
- Payments and allocations recorded in Pantry return to Pier's Books view, order details and receipt/bill details. Reversed payments reopen the balance. Cash payments are shown separately from the open balance, which may also include credits.

When an approved supplier invoice's receipts are complete and within tolerance, Pier marks the Pantry bill **received** and **ready to pay** with Pantry's native bill readiness, and attaches the receipt-state evidence to the bill. Receipt reversals or later discrepancies set readiness back. Readiness records no payment: a bill becomes reconciled in Pier only when Pantry's payment readback shows its open balance is zero. No payment is fabricated by receiving stock.

**Receipt follow-through** in Books lists every receipt, including goods that have no supplier invoice yet. Its next action opens invoice entry with the purchase order selected. The receipt shows its quantities not yet allocated to an approved invoice, waits for remaining goods and confirmed Pantry readiness, then directs you to **Pantry Sales & bills → Bills / Payments**. Only confirmed zero open balances close the receipt; freight-and-duty journals must also be posted. The same status appears beside the receipt in Purchasing. Choose **Sync now** after recording a payment or reversal in Pantry; the scheduled books check also refreshes these states. A disconnected, missing or revoked credential asks for reconnection instead of claiming a current closure. The supplier invoice list distinguishes Pier's local matching from Pantry's confirmed ready-to-pay state.

## Invoices you write in Pier

When you write the invoices of an order in Pier yourself ([Business documents and invoices](business-documents.md)), Pier makes no invoice of its own for its shipments. It enters yours, once, after you authorize it:

- **The invoice** goes in under a number starting with `PIER-SALE-`, with your own number (such as `INV-00012`) and the customer's PO in its note, and with its own dates and total. Pantry takes no line below zero, so a discount is spread over the lines in whole cents and named in the note. A prepay invoice goes in when you authorize it, before the goods leave.
- **What the goods cost** posts with each shipment, as for any other order.
- **A void** goes in as a full credit on the same invoice. An invoice voided before Pier sent it is not entered at all.
- **Credit notes** go in once authorized, each against its invoice.
- **Payments** go in with their invoice: Stripe payments to the account under **Stripe payments**, and bank transfers, checks and cash you record in Pier to the account under **Payments you record**. Until that account is picked in Books settings, the payment waits in the review queue. Do not enter the same payment in Pantry yourself. If you withdraw an entry that is already in Pantry, reverse the payment there; Books asks you to and checks it.

Some documents Pier does not enter. They stand in the review queue with the reason, and you enter them in Pantry by hand and choose **Skip**:

- an invoice with sales tax, or in another currency than USD, with its credit notes and payments;
- a payment on an unpaid invoice you brought from an older system, because Pantry holds that debt in its opening balance.

The queue also names goods that left without an authorized invoice, and returned goods that no credit note covers: Pantry has their cost, but not the sale or the credit. Write the missing document, or choose **Skip** and say why.

**Invoices from before Pier did this.** An invoice you authorized before the update that brought this is not sent by itself. It waits in the review queue, with its credit notes and payments. Choose **Enter in Pantry** if Pantry does not have it yet, or **Skip** if you entered it there by hand. **Enter all in Pantry** and **Skip all** decide for every waiting record at once. If Pantry already has an invoice under your own number with the same total, Pier finds it and does not enter it again, even when the customer is spelled differently there: the review queue names it, and you decide. An invoice you entered by hand under another number cannot be recognized, so check those before you choose **Enter in Pantry**.

An invoice dated in a month you locked in Pantry is refused and stays in the queue. Pier never moves it to another month.

## One review queue

The review queue covers Pier’s own blocked and uncertain documents. It cannot confirm an export or a payout. For a shop sale first [check the recorder and refund IDs](#when-the-money-moves). Open its source, resolve the issue or reconnect with a new Pantry credential, then retry. An owner may skip a source that has never been sent, recording a reason. A request that may have reached Pantry cannot be skipped. When Pantry shows no record of it (**Outcome unknown**), choose **Check Pantry**: Pier looks again and, if there is still no record, re-sends the same request as the same original request, so a request that did arrive is never recorded twice. Pier never re-sends an unknown outcome on its own.

Pier saves what it intends to send before contacting Pantry and sends one batch at a time. Stable invoice numbers, bill references, journal memos and evidence names identify the immutable source. Pantry recognizes repeat requests for the same source, so a replay after a lost response returns the record it already saved. Successful remote records are checked for matching dates, amounts, accounts and parties, by exact reference lookups. If Pantry cannot show the outcome, it stays uncertain until the owner chooses **Check Pantry**; there is no automatic create retry.

Sync runs after Pier writes, on the minute schedule and with **Sync now**. Pantry answers 120 requests a minute. Pier sends what Pantry does not have yet first and then checks older records again, the longest unchecked first. When Pantry's minute is used up, the rest simply waits for the next sync. So does a document whose order changed, or whose lookup got no answer, before anything was sent. Approval belongs to the still-active connecting Pier owner; disconnecting or revoking that owner stops future sends. Restored archives retain jobs and source identities but exclude credentials and temporary send locks; reconnect before resuming.

## QuickBooks and Xero

Direct QBO and Xero connections remain unavailable until the owner supplies authorized apps and real company accounts. Both use the same document adapter interface; their HTTP requests, payment readback and receipt attachments are exercised against authored synthetic examples recorded from their documented API shapes. These are protocol fixtures, not captured account traffic or provider acceptance. [Fixture provenance](https://github.com/just-every/run-pier/blob/main/tests/fixtures/books/README.md) names the official sources and remaining mapping/OAuth boundaries.

**Download CSV** exports real source documents, mapped debit/credit lines and review reasons. It is an accountant handoff that must be mapped to the destination's import shape. **Download QuickBooks Desktop IIF** exports balanced invoice, bill and general-journal entries; it refuses unpriced or unvalued documents. Both contain the invoices and credit notes you wrote in Pier, but no payments. What Pier cannot enter itself, such as an invoice with sales tax or goods without an invoice, is listed with its reason in the CSV and left out of the IIF. The IIF names `Inventory Asset`, `Cost of Goods Sold`, `Sales`, `Accounts Receivable` and `Accounts Payable`; review the account/customer/vendor lists and tax treatment in a backup QuickBooks company before importing. IIF is a Desktop format, not a QuickBooks Online import. Export is a separate manual posting workflow, never confirmation that the connected ledger posted; do not import the same documents twice.

Technical transport and testing details live in [Books developer notes](books-developer.md).

## Direct shipments and supplier returns

These credit flows use the scoped posting surface documented by Pantry v0.2.6.

A dropship credit stays retained and unposted until the owner chooses **Post customer credit to Pantry**. Pier posts the direct shipment invoice and its linked customer credit note, then reads back their amounts and identity. It makes no warehouse receipt, stock movement or cash refund.

For supplier returns, give the Pantry credential both **Vendor credits read** and **Vendor credits write**, plus **Post approved sibling records**. Retain the supplier's credit evidence, select its **Matched supplier payable**, and choose **Post supplier credit to Pantry** as owner. Pier checks the payable's approved original receipt allocation, posts one native vendor credit and reads back its allocation and zero unapplied amount. An insufficient open balance waits for accountant review; no payment is fabricated. Lost responses recover by the same source identity; **Check Pantry** remains the explicit action for an unknown create.

Dispatched supplier returns move their exact cost from Inventory to the mapped Cost of goods expense account as return clearing. Supplier credits reverse that clearing expense. Replacement receipts move the original unit cost and retained cumulative whole-cent freight and duty shares back from clearing to Inventory. They create no second payable and leave the original receipt and PO unchanged. Any remaining expense represents cost the supplier did not credit.

Newer Pantry installations may flag the separate invoice and receipt-state attachments as possible duplicates. Pier retains the refusal and names it in Books. In Pantry **Documents**, review those exact files and choose **Keep both** only when they are distinct supporting evidence, then sync again. Pier never overrides Pantry's duplicate guard or decides that consent for the owner.
