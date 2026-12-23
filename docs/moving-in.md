# Moving in from CSV

Bring your items, bins, customers and suppliers, opening stock and open orders into Pier from CSV files. Pier keeps your original files, shows exactly what each row became, and posts opening stock once, only after you have reviewed it.

If Pier says imports are closed, the owner of the linked Business opens them again on [Agents, under Records coming in](agent-access.md#records-coming-in).

## Prepare the files

Export from your current system and arrange each file in Pier's own CSV shape. There are six kinds of file: `items`, `locations`, `parties` (customers and suppliers), `positions` (opening stock by bin), `orders` (open sales order lines) and `purchaseOrders` (open purchase order lines), plus an optional `reservations` file that keeps exactly which bin each open order line is reserved from. The exact headers and rules are in the [Native CSV contract](../IMPORT.md).

A few rules matter most:

- Every row has a stable `key` that stays the same if you import a corrected file later.
- Every quantity names its unit, and it must be the item's base unit.
- Include only what is still open: remaining order and purchase order lines, not ones already shipped or received.
- Large moves go in several complete batches: each order with all of its lines in the same batch.

## Stage and review

Open **Imports**, then open **Import Pier native CSV instead** and use the form **Capture native CSV files**:

1. Fill in where the files came from:
   - **Source namespace** is a name you choose for the company or system the files come from, for example `old-warehouse`. Pier recognises a row it already has by this name and the row's `key`. Use the same name every time you import from that source. Under another name Pier cannot tell that it already has a row, so it refuses a corrected file as a duplicate instead of comparing it.
   - **Source version** says which export this is, in your own words, for example `Stock export 1` or the version of the old program. Pier only keeps it with the files, so you can tell your exports apart later.
   - **Mapping revision** says which way of arranging the columns you used. Start with `1` and raise it when you decide that a column means something else. A corrected quantity or name is not a new revision.
   - **Exported at (ISO timestamp)** is when you saved the export, for example `2026-10-13T08:00:00Z`. **Export filters / scope** says what you left out, or `All active records`. **Cutoff timezone** is where that day counts, for example `America/Chicago`.
2. Choose the files under **Original CSV files** and set each one's **Native record type**.
3. Choose **Stage files without changing live stock**. Nothing in your stock changes yet. Pier checks every header, key, unit and reference, and lists any error by file and row. Fix errors in your original CSV and stage it again.

The batch then appears on the same page. Review it in four steps with **Review the next migration stage**. Each time, choose the next **Review stage**, fill in **Review reason / evidence** and choose **Record review**. The stages go in this order: **Mapped** (identities and units checked), **Reconciled** (totals and references checked), **Shadow** (the proposed result checked) and **Frozen** (the exact cutover version approved). The owner then chooses **Commit frozen version …**, which posts the opening stock and open documents once.

## Keep the originals

Every batch keeps the files you staged, byte for byte, with their digests. Open **Inspect mappings, originals and source rows** on the batch; **Download retained original CSV** gives each one back. Each imported record links to the file and row it came from, and its movements say which import posted them.

## Undo a batch

Until anything uses the imported records, **Undo accepted batch** restores the state from before the commit: enter an **Undo reason** and choose **Check dependencies and undo**. Once orders, dispatches or counts depend on it, correct with the normal linked operations instead.

If you edited an imported item, bin, customer, supplier or order since, undo is refused and Pier names the record. General prices from a move from another system are the exception: undo takes them back even if you changed them since. The form names the changed ones, so you can note them before you undo.

## Your history from the old system

Pier starts its movement history at your cutover: opening stock arrives as reviewed import movements linked to your retained files. Keep your old system's exports for the history before that date. **Export native cutover snapshot** on the Imports view writes Pier's current state back out in the same CSV shape.
