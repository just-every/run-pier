# Kettle & Crumb wholesale

Kettle & Crumb is a fictional independent bakehouse in Morningside, Auckland. It delivers to 40 cafés on weekday morning rounds. The Penrose retail stockroom supplies the bakery counter and pop-ups. Wholesale staff need to find same-day bakes quickly and reserve café orders only from the Morningside Bakehouse.

## Start a branded installation

Use a separate checkout or worktree with empty local data. Install Pier’s pinned tools and dependencies as described in [Run Pier locally](../../RUN-LOCALLY.md#from-a-git-checkout). Run these commands in that checkout from its root:

```sh
mkdir -p .rer
install -m 600 examples/kettle-and-crumb/setup-answers.json .rer/kettle-and-crumb.json
rer setup --answers .rer/kettle-and-crumb.json --non-interactive
rer dev --detach
```

Open the private link and check that the Lobby, sign-in and inventory workspace use **Kettle & Crumb** and terracotta (`#8d4630`) for primary actions. Setup writes `src/branding.json` in this checkout. The generic seed’s committed branding stays in its own checkout.

As owner, open **Purchasing → Your business** and save the name **Kettle & Crumb** and the fictional address **12 Hearth Lane, Morningside, Auckland 1022, New Zealand**. In **Sales orders → Business documents and templates**, choose **Sales order confirmation**. Open **Edit this document and email template** and save these values.

| Field | Value |
| --- | --- |
| Business document title | Wholesale order confirmation |
| Business document terms | Weekday café deliveries start at 06:00. Request quantity changes by 14:00 on the previous business day. |
| Business document footer | Baked in Morningside. For same-day bakes, serve on the day of delivery. |

Clear **Include company logo** for this template to print a text-only company header. The timing in the terms is customer copy. The workflow setting below governs stock allocation.

## Classify products

In **Stock → Add item**, enter SKU `KC-CROISSANT-ALMOND`, product **Almond croissant**, base unit `each`, exact pack conversion `6` and category **Same-day bake**. For a second item, create SKU `KC-BRIOCHE-FROZEN`, product **Plain brioche rolls (frozen)**, base unit `each`, pack conversion `12` and category **Frozen bake-off**. You can also preview and apply [catalogue.csv](catalogue.csv) under **Bulk import or edit catalogue CSV** to create the pair.

With the warehouse view set to **All**, both categories appear under their product names. Search for `same-day` or select **Same-day bake** in **Category filter**. Only the croissant matches. In **Imports**, download **Export complete business records** and find `"category":"Same-day bake"` on the croissant item. The **Export native cutover snapshot** includes the same category in the croissant’s `items.csv` metadata.

## Route café orders through the bakehouse

Under **Stock**, create warehouse bins **Café dispatch** at **Morningside Bakehouse** and **Retail reserve** at **Penrose retail stockroom**. Add **Fern & Tui Café** as a customer. Under **Sales orders → Settings → Warehouse routing rules**, save this draft as owner:

| Setting | Value |
| --- | --- |
| Routing order source | Manual orders |
| Routing mode | fixed |
| Shortage policy | Hold at routed warehouse |
| Fixed routing warehouse | Morningside Bakehouse |

Choose **Dry-run last 30 days**, review it, then choose **Activate reviewed rule**. Leave **Order warehouse** blank on a new manual order for Fern & Tui Café, set **Ship-to country** to `NZ`, and request 6 almond croissants. The order routes to Morningside Bakehouse. With no stock, all 6 are backordered. To verify the stock boundary, use Pier’s [purchase receipt flow](../../docs/buying.md#from-terms-to-receipt) to put 2 croissants into **Café dispatch** and 6 into **Retail reserve** in this disposable installation. A second order for 6 reserves 2 from the bakehouse and backorders 4. The retail bin still has 6 available.

Generate and open the second order’s **Sales order confirmation** under **Business documents and templates**. Check that the PDF names Kettle & Crumb and includes the delivery and freshness wording. This example covers local wholesale allocation and customer wording with Pier’s USD defaults.

Stop the example server with `rer dev --stop`.

From the source checkout, run the browser rehearsal in a fresh installation with `PIER_SETUP_ANSWERS=examples/kettle-and-crumb/setup-answers.json node tests/browser/run.mjs adaptation.spec.ts`.
