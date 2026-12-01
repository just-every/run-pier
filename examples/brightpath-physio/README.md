# Brightpath Physio

Brightpath is a fictional Leeds physiotherapy group with 30 practitioners across City Centre (9), Headingley (8), Chapel Allerton (7) and Horsforth (6). The central supplies lead owns the Pier installation and orders disposables and exercise equipment. Each clinic keeps its own stockroom. Use Pier for stock and replenishment.

## Apply the example

1. In a clean local checkout, [install Pier](../../RUN-LOCALLY.md#run-an-existing-checkout). Before setup, copy the example brand from the checkout root with `cp examples/brightpath-physio/branding.json src/branding.json`. If using an existing local installation, stop dev before copying, then restart it. The Lobby, sign-in and workspace show **Brightpath Physio** and a teal primary action. In the workspace, open **Clinic supplies**.
2. Sign in as owner. Open **Activity → Settings → Custom fields** and define an **item** field with key `point_of_use`, label **Point of use**, and type **choice**. Enter `Treatment rooms`, `Rehab gym` and `Reception` on separate lines. The field tells the central buyer where supplies are used.
3. In **Clinic supplies → Bulk import or edit catalogue CSV**, upload [catalogue.csv](catalogue.csv), preview it, and expand **Inspect proposed item** for each row. Approve the exact preview to create both SKUs with their values. Select **Echo gel 250 mL** in the list and expand **Catalogue details** to confirm **Point of use → Treatment rooms**.
4. Under **Custom fields**, choose the item record type and filter **Point of use** by **Treatment rooms**. The result should list `BP-GEL-250`. Select **Download field records** to see the values of both items. **Activity → Export records, costs and provenance** downloads the full business JSON, including the field definition and values.
5. Before receiving any gel, open **Settings → Stock tracking** and select `BP-GEL-250`. Choose **Lot**, **FEFO · earliest expiry first** and **Require expiry → Yes**. Enter the reason `Brightpath issues dated gel in earliest-expiry order across clinic stockrooms` and save. This changes the new policy's optional expiry to required for the gel. The resistance bands are undated and need no tracking policy.

If you want to model all four stockrooms, use **Add warehouse bin or transit location** under **Clinic supplies**. Use the clinic names as warehouses and distinct bin names such as `CC-STOCK`, `HE-STOCK`, `CA-STOCK` and `HO-STOCK`. The example CSV defines the catalogue only. Receive representative stock through a PO or follow the [reviewed opening-stock process](../../IMPORT.md) for real balances.

For an allocation check, receive two future-dated gel lots into the same clinic, the later-expiring lot first. A one-bottle order drawing from that clinic should reserve the earlier-expiring lot. View the retained approval in Stock tracking and the reserved lot under **Reserved sources** on the order. A new gel lot without expiry should be refused.
