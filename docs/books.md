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

For Stall orders and invoices paid through Stripe, also pick **Stripe payments**. In Pantry open **Bank → Statements → Add a bank or card account** and create the account holding the Stripe money: use Checking or a separate Asset chart account with the **Bank or card** role. Enter its actual last four digits, opening statement date and balance. Load accounts again in Pier and choose it. Pier records the payment already collected; it never charges a card or initiates a payout. Each partial shipment records only its invoiced share, with the original Stripe payment reference. An existing mismatched payment or reversal stays in review.

If you record bank transfers, checks or cash on your invoices in Pier, pick **Payments you record**: the Pantry bank account that money arrives in.

**Paid Stall sales** says who enters a shop sale in Pantry, so that each is there once:

- **Pier enters each sale when its parcel leaves** is the default. The invoices of all parcels together are what the buyer paid, postage and downloads included, and a refund is credited once Stall says that it went through. [When the money moves](#when-the-money-moves) says how you clear the Stripe account. See [Orders from the shop's own checkout](stall.md#orders-from-the-shops-own-checkout), also for the sales that wait for you, such as those with sales tax.
- **Entered from Stall's sales export** is for a company that records Stall's own export in Pantry, or whose agent does. The export carries the whole sale. Pier then posts only what the shipped and returned goods cost.

The day an order was paid decides who enters it. When you change the choice, **Books → Ledger connection** shows from which day the export enters the sales. Record the export from that day on, not from an earlier one: Pier has already sent the sales before it, or you settled them in the review queue, and the export would enter them a second time. The export can also bring a later refund of a sale that Pier entered. Pantry then refuses it and says to send the sale first. **Do not send that sale:** it is in your books already, and Pier credits the refund itself. Money that staff took in cash or by transfer counts on the day they received it. A shop sale from before that day that still waits there stays with you. If Pantry already holds a sale from Stall's export, Pier finds it there and leaves it out with that reason. If a sale that Pier sent earlier was also entered from the export, the review queue names both invoices, also for sales from before this was checked. To drop Pier's, first look in Pantry for credits that name Pier's invoice, used or not. Without any, reverse its payment and void it. **With one, never void it:** the credit would go on lowering your sales. Reverse the payment, apply the credit to the invoice and credit only what is still open. Pantry refuses such a void from 0.3.36 on; with an earlier Pantry, also after going back to one, you have to look yourself. Pier then leaves the sale to the export. Pier counts days in UTC and Stall in the shop's own time zone, so look at the orders paid around midnight on the day of a change.

**Sales a shop made in another place** follow the same choice, by the day they were entered in Pier. When Pier enters them, the invoice is what the buyer paid, with postage, and a refund is credited when the shop says money was paid back. A sale waits in the review queue while nobody has said what was paid, or when it was paid in another currency than USD. If goods came back and the shop has not said whether it paid anything back, a notice says so. An order from the shop's own checkout that was paid in another currency than USD waits there too. Before you enter such a sale yourself, look in Pantry for it, also under the export's invoice number that the queue names. See [Sales made in another place](stall.md#sales-made-in-another-place), also for what to do with [those that 0.1.11 or earlier entered at your list price](stall.md#outside-sales-from-pier-0111-or-earlier).

Pier encrypts the credential with the installation secret. Business exports, installation archives and pending browser commands never contain it. Pantry over plain HTTP is accepted only by a local Pier on the same computer; an online Pier needs Pantry's HTTPS address.

## When the money moves

This is for shop sales that Pier enters. With Stall's export, record the payout in Pantry with Stripe's own payment and refund numbers instead; its lines then settle the sales by themselves.

**A card payout from Stripe.** Pier enters each card payment in full in the account under **Stripe payments**, and each refund as a credit that stays open. Say a shop sold 97.00 and paid 70.50 back. The Stripe account then shows 97.00, credits of 70.50 are open, and Stripe pays out 26.50. Clear it in this order:

1. **Record each refund once.** For every open `PIER-CR-…` credit, record in Pantry that its amount went back, from the Stripe account. An agent calls `pantry.refund.record` with the credit, that account, the day and the amount. A person opens the credit, chooses **Refund customer balance** and **Record a refund made outside Pantry**. This moves no money. The Stripe account now shows 26.50 and no credit is open.
2. **Then enter one journal for the payout.** Debit the bank account it arrived in with 26.50 and credit the Stripe account with 26.50. An agent calls `pantry.journal.record`. If Stripe kept a fee, debit the bank account with what arrived and your card fee account with the fee, and credit the Stripe account with both together.

The Stripe account is then empty, apart from money that Stripe has not paid out yet. Do not also record that payout with `pantry.payout.record`: its lines name Stripe's numbers, Pier's entries have their own, so none match and the payout stands there a second time.

**If the payout was already recorded that way**, record the refunds as in step 1. Then enter one journal that debits **Stripe payouts** and credits the Stripe account, for the amount that **Stripe payouts** shows below zero. Leave the payout's own lines as they are.

**Cash, checks and bank transfers.** Pier enters an order that staff recorded as paid in Stall as an invoice that is still owed, because the shop does not say which account the money went to. Record the payment on that invoice in Pantry, in the account it arrived in: **Record a payment**, or `pantry.receipt.record` for an agent. A refund lowers what is owed. If the invoice was paid already, the credit stays open: record that the money went back, as in step 1, from the account it left.

## Books in another currency

Pier's amounts are in USD, and it converts nothing. Before each sale, credit or payment is sent, Pier asks Pantry which currency its books are in, also when the connection or the books behind it changed since the goods left. In any currency but USD, or when Pantry does not say, nothing is sent and the entry waits in **Books → Review queue** with the reason. Once the books are in USD again, Pier enters what waits by itself, once.

- If your books are kept in the currency your shop sells in, choose **Entered from Stall's sales export** under **Paid Stall sales**.
- **A sale can be missing without a line in Pier.** If Stall's export enters your sales and one was paid in another currency than your books, Pantry refuses it and Pier only notes that the export enters it. Pantry's answer to the export lists it under `refused` with its number. Enter each of these in Pantry once under that number, at what it came to in the currency of your books, such as the amount your bank received. Do the same with its refunds. Pier posts what the goods cost in any case.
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
- An invoice you write in Pier is entered once you authorize it; see [Invoices you write in Pier](#invoices-you-write-in-pier). Every other shipment creates one sales invoice for its shipped lines, due by the payment terms agreed on the customer in Pier (without agreed terms, Pantry's own default applies), and every shipment posts one balanced cost-of-goods journal: debit cost of goods, credit inventory. Shipment quantities and original references stay in the descriptions. Freight and handling entered on the order are on the invoice of its first shipment. When that invoice reached Pantry before Pier did this, add the freight in Pantry. A customer PO saved on the order is printed on the invoice. Pier fills in the customer's email in Pantry only when Pantry has none, and never changes the terms or the email saved there. Stock cost layers are kept in whole cents, so a partial shipment's cost is rounded to the cent and the last unit out of a layer takes the remainder; the layers always add up to the receipt's landed total. Amounts with fractions of a cent from the source (a sales price such as 0.125 each), missing prices, unknown USD costs and zero-cost/zero-price financial documents wait for review rather than silently rounding or inventing values.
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

Every refused, unpriced, unvalued, mismatched or uncertain document appears with a reason and next action. Open its source, resolve the issue or reconnect with a new Pantry credential, then retry. An owner may skip a source that has never been sent, recording a reason. A request that may have reached Pantry cannot be skipped. When Pantry shows no record of it (**Outcome unknown**), choose **Check Pantry**: Pier looks again and, if there is still no record, re-sends the same request as the same original request, so a request that did arrive is never recorded twice. Pier never re-sends an unknown outcome on its own.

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
