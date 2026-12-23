# Getting started

Pier runs on your own computer with one command and starts empty: no sample stock, no demo orders. This page takes you from nothing to your first stock you can promise.

## Start Pier

One line, the same as [run-pier.com/run](https://run-pier.com/run). It installs `rer`, the Run Edit Run command, gets Pier, installs everything, makes you the owner and prints a link that opens Pier signed in:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-pier
```

Git is required; rer brings Node and pnpm. Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-pier` does the same. Pier runs on macOS, Linux or Windows with WSL2.

If the installer prints a line that puts `rer` on your PATH, run that line too. To start it again later, run the same line from the same folder, or `cd run-pier && rer dev`. Keep the printed link private: it carries this computer's development sign-in key.

The local setup command claims your owner account. The private open link signs you in and opens Pier at `/app`. If you land on `/setup` with a confirmation form, check the name and email shown, tick **I confirm this owner account is ready to use.** and choose **Finish setup**. The page at `/` is the installation's front door, with **Sign in** for everyone you invite.

Stop Pier with `rer dev --stop`. Your records stay on this computer and are there the next time you run `rer dev`.

## Sign in again

When the printed link has expired or you signed out, run `rer dev` again and open the new link it prints: it signs you in with one click. Nothing is emailed from this computer.

## Set up your stock

Everything starts on the **Stock** view.

1. **Add a bin.** In **Add warehouse bin or transit location**, enter the bin name and its warehouse, and choose **Warehouse bin**. Add an **In transit (never sellable)** location too if you move stock between warehouses.
2. **Add customers and suppliers** in **Add customer or supplier**.
3. **Add an item** with **Add item**: SKU, product name, barcode, the base unit every quantity uses (for example `each`) and its exact pack conversion. Once stock or documents use an item, its unit and pack stay fixed, so choose them carefully.
4. **Put stock on the shelf.** Either import your opening stock (see [Moving in](moving-in.md)) or receive a purchase order into the bin (see [Buy and receive](buying.md)).

The stock list then shows each item by bin with **On hand** (sellable), **Reserved**, **Held**, **Available** and **Quarantine**. **Stock totals** above it adds them up by warehouse and also shows **Expected**. Available is what you can promise: sellable stock on hand less what open orders have reserved and what is held for a buyer who is paying or for a transfer. Quarantine, transit and expected receipts are never available.

## Invite your team

Open **Activity** and use **Invite an operator** with their name and email. A new person starts as **Viewer**; give them a role with **Set an invited operator’s role**:

- **Owner**: everything, including migration decisions.
- **Purchasing**: approves exact purchase orders.
- **Sales operations** or **Sales**: sales orders and reservation decisions. **Sales** can also be limited to customers you name.
- **Warehouse**: receipts, dispatches, transfers and counts.
- **Viewer** or **Finance**: sees physical stock, changes nothing.
- **Agent**: prepares evidence-backed proposals for a person to approve.

[Staff authority](permissions.md) lists what each role sees. If mail from Pier cannot reach the person, the form shows an **Invitation link** once: send it to them yourself. Locally, invitation mail is not sent; try roles with the dev personas instead.

## Next

- [Orders and dispatch](orders.md): take orders, reserve stock, dispatch in parts and handle returns.
- [Buy and receive](buying.md): supplier terms, approved purchase orders and receipts into bins.
- [Transfers and counts](warehouse.md): move stock between warehouses and count a bin.
- [Activity and proposals](activity.md): find where any number came from, and review an agent's proposals.
- [Moving in](moving-in.md): bring items, bins, stock and open orders from your current system.
- [Backup and restore](backup-and-restore.md): keep a complete copy and restore it.
