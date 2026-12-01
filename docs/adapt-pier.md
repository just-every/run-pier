# Adapt Pier to your business

Use [an existing checkout](../RUN-LOCALLY.md#run-an-existing-checkout) and sign in locally as its owner. The [Brightpath Physio example](../examples/brightpath-physio/README.md) applies the following settings to an inventory installation.

| Change | Where to make it | How to check it |
| --- | --- | --- |
| Installation name and action colour | Set `name` and `primaryColor` in `src/branding.json`. The setup answers `APP_NAME` and `PRIMARY_COLOR` also write these two values. | Restart dev. Check the Lobby, sign-in and workspace name and primary action. |
| Inventory wording | Add a short `stockLabel` in the same JSON file for the inventory tab and heading. Setup preserves it. | Follow the renamed tab to the matching page heading. Links still use `/app#stock`. |
| An item attribute | Define a field in **Activity → Settings → Custom fields** as owner. Supply its value at creation through catalogue CSV or `item.save`, or edit it after creation in **Custom fields**. | Review the preview and the saved item in **Catalogue details**, filter exact values under **Custom fields**, and download field records. |
| Earlier-expiring stock first | Set the SKU's tracking policy in **Settings → Stock tracking**. Give an approval reason. | Read back the approved policy and use representative dated lots to check allocation. |

Use a six-digit hex colour such as `#14675c`. Copy a branding file before setup or edit the existing one and restart dev. A production build reads the same file. The optional `stockLabel` defaults to “Stock”. The source project's documentation site is configured separately. For customer-facing PDFs and correspondence, set company details and the relevant template using the [business documents settings](business-documents.md).

For a field that will contain arbitrary content, keep the existing owner-only custody rules. The main Stock search is for identifiers and item names. The owner’s [typed filter and exports](catalogue.md#owner-custom-fields) are the routes for field values. Use the business JSON export to inspect owner records and the [native CSV snapshot](../IMPORT.md#native-exit-snapshot) for a reviewed cutover. Use the complete installation archive to carry tracking policies and lot history to a new installation.

Run `rer check` on the clean seed. For source edits you intend to commit to your own edition, stage new files before running the browser and portability checks. They create fresh installations from Git-tracked paths and can miss untracked imports. Refresh the source lock with `pnpm run source:lock`, run `pnpm run source:check`, then run `rer verify` for the declared local suite.
