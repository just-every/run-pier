# Adapt a Pier checkout

Start with [Run Pier locally](../RUN-LOCALLY.md#from-a-git-checkout). Use a separate checkout or worktree and sign in as its owner with a private local link. A new Pier install starts with an empty catalogue and no routing rules.

## Name, colour and customer wording

In the checkout, create a private JSON file (mode 0600) with your setup answers:

```json
{
  "APP_NAME": "Example Wholesale",
  "PRIMARY_COLOR": "#663c32",
  "OWNER_EMAIL": "owner@example.test",
  "company": {
    "name": "Example Wholesale",
    "about": "Bakery packaging for food service teams.",
    "offers": [{ "name": "Bread bags" }],
    "email": "trade@example.test"
  }
}
```

Run `rer setup --answers PATH --non-interactive` with a checkout-relative path. If changing a running install, stop it with `rer dev --stop` first. Setup stores the name and six-digit hex accent in `src/branding.json` and rebuilds. The name appears in the installed Lobby, sign-in and the app. The accent applies to primary actions in those views. This is build-time branding. To commit the branding in your own edition, stage `src/branding.json`, run `pnpm run source:lock`, and include the refreshed lock. Keep the answer file and local sign-in URL private.

The optional `company` object initializes the public wholesale page at `/`
and shows its introduction and offerings in the empty staff workbench. Use
public contact details and customer-approved wording. Owners can update or
unpublish the page in **Settings → Wholesale page**. The profile travels
in the full installation archive.

Set the business name and address in **Purchasing → Your business**. Under **Sales orders → Business documents and templates**, select a document kind, open **Edit this document and email template**, and save the new title, terms and footer. Generate a PDF from an order to see the name and wording as the customer will see them. A saved template affects newly generated documents. Reprinting a retained PDF returns its original bytes. See [Business documents and invoices](business-documents.md).

## Classify records and find them again

For categories staff need to see during stock work, use **Category** on the item form or the `category` column of the reviewed catalogue CSV. The [catalogue guide](catalogue.md) shows the create, list, search and export paths. Choose stable category names and spell them consistently.

Use **Activity → Settings → Custom fields** for owner-only typed data. Those values have their own filters and export, and current owner authority governs their use in documents. Choose the item category when staff need a shared operational label.

## Set a default for new orders

Set a warehouse and shortage policy for each relevant order source. Follow [Choose warehouses before reservation](orders.md#choose-warehouses-before-reservation) to draft, dry-run and activate a version as owner. Verify with a new order that leaves the warehouse blank. Check its routing decision, reserved quantity and any backorder before using the policy with live orders.

For a coding agent driving these changes through authenticated commands, [Pier API integration](../API.md) lists the item, document and routing payloads.

Use the complete `rer export` archive to carry business details, templates and routing policies to a fresh installation. The [native CSV snapshot](../IMPORT.md#native-exit-snapshot) carries catalogue categories and current allocations. Reapply the checkout's branding through setup.
