# Shipping developer notes

Register `https://YOUR-INSTALL/api/pier/shipping/webhook` in EasyPost with the
same signing secret saved in Shipping setup. The endpoint accepts signed
`tracker.created` and `tracker.updated` notifications, validates EasyPost HMAC
(including the timestamp/path-bound v2 form) and reads the canonical Tracker
using the encrypted key. Event IDs and tracking-detail identities are deduplicated.
The currently active owner who configured the connection must retain authority.

## What is proven

`tests/api/shipping.test.mjs` is one real Worker/D1 core flow through authenticated
HTTP: packed order → address rejection and both correction choices → UPS/FedEx/USPS
rates → lost purchase response recovered without a second buy → PDF/ZPL downloads
→ one tracking email → dispatch → signed delivered event closes the shipment.
Only the external network edge uses fixtures; their provenance and synthetic
4×6 files are documented in `tests/fixtures/shipping/README.md`. The local browser journey was exercised at desktop and phone widths; its real
tracking email was received by the fleet QA inbox with passing SPF, DKIM and
DMARC. Standalone setup was also exercised on an empty temporary hosted install
at both widths, including real email sign-in and encrypted settings. The temporary
Worker and D1 were removed; exact-resource readbacks confirmed both absent.
No EasyPost account
was available for this round. Real carrier rates, fees, live labels/webhooks,
physical printers, label void/refund, connected freight providers, channel fulfilment publication
and accounting freight reconciliation remain outside the proven subset.

Manual pallet freight uses the standard authenticated command endpoint.
`shipping.freight.pack` saves a draft manifest from the pack ID and version,
pallet-to-carton assignments and measurements. The owner's
`shipping.freight.save` adds the quote and BOL particulars and retains the PDF
rendered with that pack and template version. The owner can reprint it at
`GET /api/pier/packs/{packId}/bill-of-lading.pdf`. Physical warehouse views
include the manifest and pickup particulars. `shipping.freight.pickup` takes
the pack ID and version and returns the pack linked to its shipment.
Retrying a completed pickup returns the existing shipment link.
`shipping.freight.discardDraft` takes the pack ID and version and clears an
unquoted manifest. `tests/api/pallet-freight.test.mjs` covers the
authenticated Worker/D1 flow, warehouse access, the generated PDF and the
stock and reservation effects of repeated pickup.

API references: [EasyPost addresses](https://docs.easypost.com/docs/addresses),
[shipments](https://docs.easypost.com/docs/shipments),
[trackers](https://docs.easypost.com/docs/trackers), and
[label sizes](https://support.easypost.com/hc/en-us/articles/360044915671-Shipping-Label-Sizes).
