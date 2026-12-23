# Connect Stall

You need a running Stall shop and owner access to both Stall and Pier. No Stall yet? Follow [Run Stall and Pantry beside Pier](run-beside.md). Open **Channels → Connect Stall** in Pier. Create the warehouse bins and a Pier customer for the shop's orders first; the card can also add that customer later.

## Let Pier read the shop

In **Stall → Settings → Agent access**, enter a long life, such as 365, under **Personal credential lifetime in days** and choose **Create agent credential**. Copy that credential into Pier's **Access token**. Copy Stall's address from its browser tab into **Store API address**, for example `http://localhost:8791`. Name the connection, select the Pier warehouse and, if you want to hold some stock back from the shop, a **Stock buffer (base units)**, then choose **Connect store**.

Stall's agent credential lasts seven days unless you enter another number of days before creating it. When it runs out, Pier says so on the shop's connection and to your agent. Stall keeps reserving stock in Pier for each paid order, but Pier stops linking those orders to the shop's own records and checking the stock the shop shows. Create a new credential in Stall and use **Pier → Channels → Connection setup → Manage → Replace credentials**; Pier then reads what it missed.

## Let Stall read and reserve Pier stock

On the Stall card in Pier, select **Customer for Stall's orders**. Use **Add “Online shop (Stall)”** if needed, then choose **Create Stall's key to Pier**. Copy the Pier address and key before leaving the page; Pier shows the key once and keeps only its fingerprint.

In Stall, open **Settings → Provider connections**, at the shop address followed by `/app#settings`. Paste the Pier address and key into **Connect Pier** and choose **Connect Pier**. Stall checks the key and shows **Connected**. Both apps may be on this computer or online, provided their servers can reach one another.

The key permits shop stock reads and that customer's own order reservations and dispatches. It can also cancel an order the shop entered, as long as nothing on it has left, which frees its stock at once. If the order is being picked, its open lines leave the pick list; put back what was already picked. It cannot touch any other order. Creating a new key stops the old one immediately; paste the replacement in Stall. **Remove Stall's key** stops its access.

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

## Check a paid order

Stall takes payments through the owner's Stripe account. In **Stall → Settings → Provider connections → Connect Stripe**, enter your test key first. The form explains its online webhook setup. Publish a Stall product whose SKU exactly matches a Pier item, then check its available quantity and complete a Stripe test payment.

A paid checkout reserves in Pier. The connector links the existing reservation; it does not reserve again. Find the order at **Pier → Channels → Channel orders**, open it and inspect its reservations. For a local Stall that cannot receive Stripe webhooks, open the order in Stall and choose **Reconcile** after the payment.

Stall reads the warehouses this connection may sell from, net of reservations, holds and its stock buffer. Without a routing rule, that is the warehouse you chose. A stock read-back that differs from Pier's published quantity remains a visible error. Payment, shipping approval and native sign-in requirements still apply. See [Sales channels](channels.md) for shared behavior and remaining integration limits.
