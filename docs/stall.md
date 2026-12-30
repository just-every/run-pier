# Connect Stall

You need a running Stall shop and owner access to both Stall and Pier. No Stall yet? Follow [Run Stall and Pantry beside Pier](run-beside.md). Open **Channels → Connect Stall** in Pier. Create the warehouse bins and a Pier customer for the shop's orders first; the card can also add that customer later.

## Let Pier read the shop

In **Stall → Settings → Agent access**, enter a long life, such as 365, under **Personal credential lifetime in days** and choose **Create agent credential**. Copy that credential into Pier's **Access token**. Copy Stall's address from its browser tab into **Store API address**, for example `http://localhost:8791`. Name the connection, select the Pier warehouse and, if you want to hold some stock back from the shop, a **Stock buffer (base units)**, then choose **Connect store**.

Stall's agent credential lasts seven days unless you enter another number of days before creating it. When it runs out, Pier says so on the shop's connection and to your agent. Stall keeps reserving stock in Pier for each paid order, but Pier stops linking those orders to the shop's own records and checking the stock the shop shows. Create a new credential in Stall and use **Pier → Channels → Connection setup → Manage → Replace credentials**; Pier then reads what it missed.

## Let Stall read and reserve Pier stock

On the Stall card in Pier, select **Customer for Stall's orders**. Use **Add “Online shop (Stall)”** if needed, then choose **Create Stall's key to Pier**. Copy the Pier address and key before leaving the page; Pier shows the key once and keeps only its fingerprint.

In Stall, open **Settings → Provider connections**, at the shop address followed by `/app#settings`. Paste the Pier address and key into **Connect Pier** and choose **Connect Pier**. Stall checks the key and shows **Connected**. Both apps may be on this computer or online, provided their servers can reach one another.

The key permits shop stock reads and that customer's own order reservations and dispatches. It can also cancel an order the shop entered, as long as nothing on it has left, which frees its stock at once. If the order is being picked, its open lines leave the pick list; put back what was already picked. It reads who enters the shop's sales in your books and which of its goods came back. With your separate yes it can also say what was paid, and paid back, for [goods the shop sold in another place](#sales-made-in-another-place). It cannot touch any other order. Creating a new key stops the old one immediately; paste the replacement in Stall. **Remove Stall's key** stops its access.

## Review buyer information

Several buyers can share the same Pier customer. Pier uses the reservation to link a paid order and leaves the buyer’s email out of new channel records. In **Retention and erasure**, both linked orders and orders still waiting to link block erasure of the corresponding Pier customer.

**Copies from Pier 0.1.12 or earlier stay.** Those versions stored the buyer's email with each Stall order, and could report a customer's erasure as complete while the copy was still there on a waiting order. Updating removes no copy and corrects no earlier receipt. Nor does sync, even if Stall stops sending the address or omits the order. To see what is left:

1. In **Activity**, choose **Export records, costs and provenance** and open the file. Each entry under `channelOrders` with an email address in `source.customer` is such a copy.
2. In **Activity → Retention and erasure**, choose **Customer** and inspect each **Anonymous customer**. If the review names an older Stall order that retains buyer contact data, the earlier receipt was wrong about that copy.
3. Look at the original order in Stall, and at exports and backups you made before.

Pier has no step yet that removes such a copy, erases an individual shop buyer or rewrites an archive. Do not tell a buyer that everything is deleted while one remains.

If Stall names another reservation for an older order that is still waiting, Pier keeps it waiting and says so under **Channel orders**, so that the copy does not move to another customer.

## Hold stock while a buyer pays

With the same key, a shop can set a whole basket aside for the minutes a checkout may take. Pier holds every line or none. While the hold lasts, its pieces show as **Held** in **Stock**, the basket is listed under **Channels → Checkout holds** with its end time, and nobody else can buy, reserve, move or promise them. A hold ends by itself at its stated time; nobody has to release it.

The shop sends commands to `POST /api/pier/commands`, each with its own `commandId`. The same `commandId` sent twice holds once, and the repeat answers how that hold stands now.

| When | Command and payload | Answer |
| --- | --- | --- |
| Checkout starts | `checkout.hold` with `minutes` (1 to 1440), `lines` (each an `itemId` and a `quantity`), and `shipTo` or `channelLocation` when your routing rule needs them | The hold's `id`, `status` `held` and `expiresAt`. `HOLD_SHORT` lists the lines with too little stock, and nothing is held |
| The buyer pays | `order.create` as before, plus `holdId` | The order reserves the held pieces in the same step, so nobody can buy them in between. `checkoutHold.kept` is `true` when the order has every piece it is for |
| The buyer leaves | `checkout.release` with `holdId` | The pieces are for sale again at once. Safe to repeat |

A payment that arrives after the hold ended is still entered as an order: `checkoutHold.kept` is `false`, and the order reserves what is free then and shows the rest as a backorder. The same goes for an order whose goods differ from the hold, or whose address sends it to another warehouse; name `shipTo` in the hold when a routing rule looks at it. Hold a few minutes longer than your payment page stays open, so that no payment meets the end of its hold. While a stocktake keeps the bins still, Pier refuses the hold, so nobody pays for goods that cannot be set aside. A hold becomes one order only; a second one is refused with `HOLD_USED`. A changed basket needs a new hold: release the old one first. The hold respects the connection's stock buffer and never reaches another shop's holds. Pier keeps the record of an ended hold for at least seven days and stores no buyer details with it.

Stall itself does not use these commands yet. It keeps its own checkout hold and reserves in Pier once a payment is confirmed.

## Sales made in another place

A shop also sells at a market or on another platform, and those goods leave the same shelf. With its key the shop enters such a sale in Pier. The sale is worth what the buyer paid, in the currency they paid in. As long as nobody has said what that was, the order says so and nothing of the sale goes to your books. Pier never puts your price list in its place and converts no currency. The order's page shows the sale under **Sold outside the shop**.

**Your yes comes first.** A key that moves stock says nothing about money until you allow it, also after an update. On the Stall card under **Channels**, select **Let Stall say what was paid**. **Stop Stall saying what was paid** takes it back, and what was told before stays. Without your yes the shop still takes the goods off your stock, and the amount stays unknown. A new key for the same connection keeps your choice; **Remove Stall's key** ends it. An older Stall that sends a price with an order, as it always could, needs no yes.

Keep the selling shop and its receipt with the sale ID. Two shops can use the same place and number, producing the same ID. Check [the original seller and any renumbered entries](books.md#who-enters-a-sale-after-a-switch) before matching a refund.

For that shop, the same ID follows the sale through Pier, your books and Stall's own sales export.

- The command that enters the sale is `stall-elsewhere-` and 64 characters, `0` to `9` and `a` to `f`, always the same for the same sale.
- The sale id is `E-` and the first 32 of those characters. Pantry's invoice shows the first 18 characters of that id as its number when the export enters it.
- Its refunds are `R-`, the sale id, `-` and `1`, `2`, `3` in order.

`GET /api/pier/state` tells the shop's key how to go on. `sales.contract` is `1` when Pier takes the commands below, and `sales.mayTellAmounts` says whether you allowed amounts. Without that, amounts and refunds are refused with `SALE_PERMISSION` and nothing is changed; a sale can still be entered with `amounts: null`. `sales.enteredBy` is `pier`, `stall-export`, or `null` without connected books. This is the current choice. Check `sales.exportDays` for the original sale day in every period (`from` and `until` inclusive, null for an open end), even after a switch back. Compare the order's own entry and all parcel invoices before [recording an export](books.md#who-enters-a-sale-after-a-switch). A later refund stays with the sale. These shop fields are separate from [a Pier agent's reads](agent-access.md#the-books). `returns` lists the goods that came back on this shop's own orders.

| When | Command and payload | Answer |
| --- | --- | --- |
| A sale is entered | `order.create` with the sale's command id, `customerId`, `channel` (the place), `lines` (each item once: `itemId`, `quantity`, `price: null`) and `outsideSale` with `id` and `amounts` | The order with its `outsideSale`. The same sale again is the same order. Other goods or another amount answer `SALE_CONFLICT` with the order and the amounts Pier holds |
| The amount becomes known, or was wrong | `order.outsideAmounts` with `orderId`, `saleId` and `amounts` | The order. `SALE_POSTED` once the sale has gone to the books: correct it there |
| Money is paid back | `order.outsideRefund` with `orderId`, `saleId` and `refund` (`id`, `amount`, `currency`) | The order. `REFUND_SEQUENCE` names the refund expected next |

`amounts` is `null` when nobody knows what was paid. Otherwise it has `currency`, `postage`, and `lines` with an `itemId` and what was `paid` for all pieces of that item together. Goods given away are `"0.00"`. The answer's `outsideSale.entry` says who enters the sale, how far it is, and in `correctable` whether the shop may still correct the amount.

When Pier enters a sale that leaves in several parcels, it makes one invoice for each billed parcel. Together they are the amount paid to the cent, and postage is on the first. Goods that come back return to your stock; the money counts as paid back only when the shop says so.

An older shop that gives no price and no currency with a sale's command id is treated as "amount unknown". One that sends prices tells no postage, so Pier's invoice covers the goods only. Without such a command id, an order is one from [the shop's own checkout](#orders-from-the-shops-own-checkout).

### Orders from the shop's own checkout

Stall itself says what the buyer paid for these, so they need no yes and none of the commands above. Pier regularly reads paid orders linked to its reservations. A USD checkout can include goods, discount, postage, downloads, tax and refunds. Check the shop itself for orders without a reservation. That includes orders that staff recorded as paid in cash, by check or by bank transfer. The order's page shows them under **Paid in the shop**.

When Pier enters the shop's sales, the invoices of all parcels together are what the buyer paid in USD, to the cent. Postage and downloads are on the first one. Goods that come back return to your stock with their cost, and the sale stays whole. Pier uses the successful refunds it reads from Stall, including those without goods. One refund can span several parcel credits. **Paid in the shop** shows amounts and dates. Do not identify equal refunds by their position in that list. Match the Stall refund ID in each Pantry credit line to the order and the original Stripe refund.

Pier records a card payment with each invoiced share. For cash, checks and transfers the invoice stays owed until the receipt is recorded. When Stall's export enters the sale, Pier posts stock costs and leaves the sale and its refunds to the export. Even a successful sync with no queue entries cannot confirm those documents. [When the money moves](books.md#when-the-money-moves) explains how to check each path and when to stop.

On the Pier path, check **Books → Review queue** for these exceptions.

- an order paid with sales tax, or with tax inside its prices. To have later sales entered with their tax, let Stall's export enter your sales, from the day that **Books → Ledger connection** shows;
- an order paid with store credit, an old order moved into Stall, a test order, and goods sent in exchange: no money came in for them;
- an order that Pier has not read from the shop yet. The line names the invoice number of Stall's export where Pier knows it, and says what to do if it stays;
- a refund that is still on its way or that nobody has recorded on the order in Stall;
- a refund that failed after Pier had credited it. Pantry still has that credit. Give the bookkeeper both records and any later refund before acting;
- an order that a buyer paid in another currency than USD. Stall sends it without a price. Pier takes the goods off your stock, leaves it unpriced and does not use your price list. If your books are kept in the currency your shop sells in, let Stall's export enter your sales: choose that under **Paid Stall sales** in Books settings, best before you enter any of them by hand. Check the original sale day and all earlier entries. If [the export cannot enter it](books.md#books-in-another-currency), stop for the bookkeeper. A refund without goods on a non-USD order can be absent from Pier too;
- every sale while [your books are not kept in USD](books.md#books-in-another-currency).

**From Pier 0.1.11 or earlier.** Those versions entered the goods alone, without postage or downloads, credited goods that came back even if no money did, and left out refunds without goods. Such entries stay as they are. Further parcels and refunds of such an order wait in the queue. Give the bookkeeper the order, all payments and the ID and credit of each refund to check before any correction.

### Settle a waiting sale once

For a shop sale waiting in **Books → Review queue**, check the order as a whole. There can be a line for each parcel.

1. Look for the whole order in Pantry, including every parcel, credits and entries made by hand. The export's invoice number in the queue may be shortened. Verify the seller, full sale ID and every refund against its linked credits. Leave any missing link for the bookkeeper.
2. Check [who enters that sale](books.md#who-enters-a-sale-after-a-switch). Read the sale and refund days even across a switch. Never record an export over a Pier or manual entry. If a parcel is pending, only part is present or a day mixes recorders, stop for the bookkeeper.
3. If the whole sale is confirmed once, the owner can choose **Skip** on the waiting entries with a reason. Use **Price this order** only for an unbooked USD sale that Pier will enter. If neither route will enter the sale, have the bookkeeper verify it and record it once before choosing **Skip**. Check each refund separately [against its own sale and credits](books.md#when-the-money-moves).

### Outside sales from Pier 0.1.11 or earlier

Those versions put your list price where the shop named none. Such an order carries the place and number of the sale as its customer PO. Before you change anything, look in Pantry whether somebody has corrected it already, and add up all invoices of the order: each parcel has its own.

- **Not sent by Pier yet.** After the update Pier holds the sale in **Books → Review queue** and sends nothing. Have the shop tell the amount, or [settle it once](#settle-a-waiting-sale-once).
- **Already in Pantry.** Pier leaves the invoice as it is, and the shop gets `SALE_POSTED`. Compare all invoices and credits with the original receipts and take any difference to the bookkeeper.
- **Also recorded from Stall's export.** The review queue can name both invoices when Pier recognizes the export. Check unpriced orders and entries under other numbers yourself. Take both references, all parcel payments and all linked credits to the bookkeeper. [Never void an invoice named by a credit](books.md#who-enters-a-sale-after-a-switch).
- **From the shop's own checkout, paid in another currency than USD.** Those versions put your list price on these orders too. One that Pier has not sent yet waits in the review queue. [Settle it once](#settle-a-waiting-sale-once). Compare all earlier invoices for the shop's customer against Stall's original orders. If both paths entered one, stop for the bookkeeper. Do not enter the sale again.

If goods come back from a sale that has your list price in Pier, Pier credits nothing by itself. If the buyer got money back, look in Pantry for the credit first, and [settle it once](#settle-a-waiting-sale-once).

Let one side enter these sales. While Pier enters them, do not record Stall's export for them as well.

### Going back to 0.1.11

**Empty the review queue first.** 0.1.11 enters what still waits there its own way: your list price for a sale that it priced itself, goods without postage or tax for an order from the shop's checkout, and USD figures in books kept in another currency. Have the shop tell the amount, or make sure that the sale is in Pantry once and choose **Skip**, before you go back.

Then use 0.1.11 on the same database; no record is lost. An amount that is known is still entered once, and a sale without a price keeps waiting. But 0.1.11 takes no amounts or refunds from the shop, puts your list price on new sales again when Stall names no price, and credits goods that come back at their price in Pier, also when this version has credited their refund already. It leaves out postage and refunds without goods. So tell the shop to wait with outside sales until you update again, check each sale and each return against its receipt, and do not use it for sales with books in another currency.

## Check a paid order

Stall takes payments through the owner's Stripe account. In **Stall → Settings → Provider connections → Connect Stripe**, enter your test key first. The form explains its online webhook setup. Publish a Stall product whose SKU exactly matches a Pier item, then check its available quantity and complete a Stripe test payment.

A paid checkout reserves in Pier. The connector links the existing reservation; it does not reserve again. Find the order at **Pier → Channels → Channel orders**, open it and inspect its reservations. For a local Stall that cannot receive Stripe webhooks, open the order in Stall and choose **Reconcile** after the payment.

Stall reads the warehouses this connection may sell from, net of reservations, holds and its stock buffer. Without a routing rule, that is the warehouse you chose. A stock read-back that differs from Pier's published quantity remains a visible error. Payment, shipping approval and native sign-in requirements still apply. See [Sales channels](channels.md) for shared behavior and remaining integration limits.
