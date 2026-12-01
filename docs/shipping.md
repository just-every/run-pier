# Shipping packed orders

Open **Floor → Shipping** (`/app#floor/shipping`) for parcel labels or manual pallet freight.

## Parcels labelled outside Pier

In **Floor → Pack**, mark the order packed, then save the carrier and tracking
number from the external label on each applicable carton. Use the name printed
on the label and keep any leading zeros in the tracking number. To remove an
entry before dispatch, clear both fields and save. External tracking is available
on packs without EasyPost shipping records.

After staff confirm physical dispatch, the carton tracking appears under
**Shipped from the pack station** and in **Shipments and returns** on the sales
order. **Copy tracking notice** gives staff a customer-ready message for that
shipment, including when the order ships in parts. Staff can paste it into their
own message to the customer.

The dispatch board shows an order as labeled once its remaining units are packed
and each carton has a label. Recording external tracking does not confirm delivery.
The full installation archive preserves the carton tracking. Native CSV cutover
files carry remaining orders and omit shipment history, including carton tracking.

## Parcel labels

Parcel setup works on an empty install.
The owner saves the ship-from address and an EasyPost **Test API key** (`EZTK…`).
No EasyPost account or carrier credentials are included with Pier. Activate UPS
and FedEx carrier accounts in EasyPost to receive those services. When ready for
paid postage, switch to production and paste the **Production API key** (`EZAK…`).
Keys and the optional webhook secret are encrypted server-side with the install
session secret, excluded from business exports/archives and never sent back to the
browser. Reconnect after restoring an install whose credentials were excluded.
Saving a key does not establish that EasyPost accepted it; the first provider
request checks it. ShipStation is not implemented.

1. Pick and pack an order in Floor. Scan each carton, weigh it in pounds and
   measure its length, width and height in inches. Mark it packed.
2. In Shipping, select the pack and prepare a destination and customer tracking
   email for each carton. Pier verifies delivery through EasyPost before rating.
   An undeliverable address blocks rates and purchase. The original and suggested
   street, ZIP+4 and residential/commercial flag appear together. A warehouse
   operator or owner explicitly accepts the suggestion or keeps the original;
   the decision and both addresses stay on the order/shipping record.
3. Compare returned UPS, FedEx and USPS services. Pier marks the cheapest USD
   rate and fastest known delivery estimate. A carrier that returns no rate is
   not invented. Each request uses that carton's actual measurements (pounds
   converted to EasyPost ounces), the saved origin and approved destination.
4. Select a rate and buy its label. Test labels are clearly marked and are not
   postage. Production purchase charges the connected EasyPost account. Open the
   PDF to print in the browser, or download the printer file (ZPL) if your label printer uses it. Pier requests
   4×6; only formats the carrier returns or converts are offered. UPS may require
   account enablement for 4×6 formats; universal UPS PDF and physical printers
   remain unaccepted. A download failure stays visible and does not buy again.
5. The tracking number stays on the carton and is submitted once through the
   explicitly configured installation mail provider to the exact approved
   customer address. `sent` means provider acceptance, not delivery. Explicit
   refusals may be retried; unconfirmed mail is never automatically repeated.
   Without mail setup the record says so. No local mail inbox is created.
6. Confirm physical dispatch at Pack. Label purchase alone consumes no stock.
   When using carrier shipping, every carton needs a confirmed label. Dispatch
   consumes the order's own reservations and attaches its carton tracking numbers
   to the native shipment. Existing manual-reference dispatch remains available
   for packs without carrier shipping records.
7. Check tracking or configure the EasyPost webhook below. Canonical carrier
   events update the order and shipment. Delivery of every carton closes the
   shipment; an old or duplicate notification cannot reopen a delivered carton.

## Manual pallet freight

1. Mark the order packed in Floor → Pack. In Shipping, select the packed order
   and open **Set up pallet freight** before creating any parcel shipping records.
2. Assign each carton to a pallet. Enter each loaded pallet’s weight in pounds
   and dimensions in inches. Warehouse staff can save this manifest for the owner.
   The owner saves the carrier’s USD quote, SCAC, PRO number, scheduled pickup
   date, addresses, commodity, NMFC number and freight class, plus any agreed
   accessorials.
3. The owner chooses **Open VICS bill of lading** and prints the saved PDF from
   the browser. It shows the carton and pallet counts, weights, and a pallet
   manifest supplement.
   The carrier and shipper sign at handoff.
4. Select **Confirm carrier pickup** after handing over the pallets. Pier
   dispatches the packed cartons against their existing reservations and records
   one shipment under the PRO number. The pallet record remains in Previous
   pallet freight. Saving a quote or opening the PDF leaves the stock reserved.

Warehouse staff can prepare pallets and confirm pickup within their warehouse
grants. The freight quote, addresses and full bill of lading stay with the owner.
Use **Discard pallet draft** to return an unquoted pack to parcel shipping.
Arrange the quote and pickup with the carrier directly. This workflow works
without EasyPost.

A purchase intent is committed before sending the paid request. If its response
is lost, **Reconcile label purchase** reads the same EasyPost shipment. Pier never
repeats an uncertain purchase automatically. If EasyPost cannot confirm it, check
that shipment in EasyPost before further action; no fallback label is generated.

## Automatic tracking

In EasyPost, open **Account → Webhooks**, add your Pier address followed by `/api/pier/shipping/webhook`, and copy the same signing secret into Pier Shipping setup. Enable tracker-created and tracker-updated notifications. Pier verifies them and asks EasyPost for the latest tracking status before changing the shipment.

On **RER Managed**, provider calls say: “Shipping provider calls are not available
yet on RER Managed.” Setup and native records remain usable. Managed has no seed
integration egress relay yet; self-hosted installs use their own EasyPost and mail
connections.

## Current limits

EasyPost live labels, carrier charges and physical printers still need acceptance with your own account and equipment. ShipStation, parcel label void/refund, connected freight quoting and booking, pallet SSCC labels, automated freight tracking and freight-invoice reconciliation remain pending. [Shipping developer notes](shipping-developer.md) list transport and test details.

The owner can pause EasyPost from Channels → Integration health → EasyPost
shipping → Pause shipping. Pier clears its saved carrier credentials and stops
future carrier requests and webhook processing; retained jobs and uncertain
purchases remain visible. Reconnect with fresh credentials before reconciling an
existing purchase. Pausing does not void a carrier label or repeat a purchase.
