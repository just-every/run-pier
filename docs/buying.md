# Buy and receive

Purchasing in Pier runs from supplier terms to an approved order to receipts into named bins. Ordered stock shows as **Expected** until it is on the shelf; it is never available to promise.

## From terms to receipt

In **Purchasing**:

1. Keep each supplier's terms for an item in **Supplier-item terms**: supplier code, pack size, unit price, minimum quantity and lead time. **Demand and replenishment** shows open demand, stock on hand and expected purchases to buy against.
2. **Draft supplier purchase order**, then **Save draft for exact review**. A draft changes nothing.
3. Choose **Review** on the order. A buyer approves that exact version (**Approve exact version …**), then **Commit approved order**. Committed quantities appear as **Expected**, never as available. Changing the order with **Revise purchase order** needs a fresh approval.
4. As goods arrive, **Partial receipt into bins**: pick the destination bin and the quantity and cost received for each line, add freight and duty, choose under **Allocate landed costs by** whether to spread them by receipt value, received quantity or received weight, then **Record receipt**. The rest stays expected. Each receipt shows its original unit cost, allocated charges and landed total. **Reports** reconciles those values with shipped cost and remaining inventory.

When a freight, duty or broker's bill comes after the goods, open **Receipts and linked corrections** and use **Approve a late landed-cost bill** on that receipt. The receipt's own table keeps the cost as first recorded, and the late shares are listed below it. **Reports** shows the stock and the shipped goods at the full cost.

To undo a receipt, **Reverse receipt with compensating movements** works while nothing later depends on it. Once stock from it has been reserved, dispatched or moved, count the bin instead and use **Correct receipt from a physical bin count**; the original receipt and later history stay intact.
