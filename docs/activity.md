# Activity and proposals

## Find where a number came from

**Activity** lists every movement with its signed quantity, source document, person, reason and command. Choose **History** on a Stock row, or filter by item, and follow the source link to the order, receipt, transfer, count or import that made it. **Export records, costs and provenance** downloads it all.

Decision history includes accepted and refused scans, safe before and after business values, approval identities and provider attempts. The attempt is retained before the request leaves Pier. Its outcome is appended separately, so an interrupted request remains uncertain. Expand **Recorded change details** for source versions, external identities and command links. Filter by item, document, person or any recorded connector; exported history uses the same entries.

## Resolve a bin count discrepancy

In **Activity → Settings → Case settings**, choose the default owner, escalation owner and hours before escalation, then enable **Check for cases every minute**. A recorded bin count that differs from the captured stock opens one assigned case with a due date and next action. **Check for cases** runs the same check immediately. An open count case escalates once when it reaches its due date, even if reassigned. Turning off case checks pauses new count cases and count escalations.

Open the original count from the case and choose **Capture a recount**. Record the physical quantity for every discrepant position, including zero if stock is absent, and approve the recount. Pier checks the bin's movement frontier before posting any adjustment. Approval closes the case and keeps the original discrepancy, approved recount and any adjustment movement IDs in **Closure and case history**.

## Proposals from an agent

An agent, or anyone preparing work for review, uses **Prepare evidence-backed proposal** in Activity: a replenishment with minimum, recommended and stretch quantities, a shortage reallocation, a count investigation or a migration step, with its evidence. A person with the right role approves the exact version before anything is applied, through the same commands as everyone else. Agents never approve their own work.

A waiting proposal, and the approval you gave it, stay good while other work goes on: orders arriving from a shop, receipts of other items, an agent that keeps working. Pier compares only the records the proposal was prepared from. For a reallocation those are both orders, the units set aside for them, their picking and the item's free stock; for a count, the bin's counts and stock; for a replenishment, the purchase order and the item's stock, demand and supplier terms; for a migration step, the staged import. Records it cites count too, and so does the access of the people behind it. When one of them changes, Pier applies nothing, names what changed, and asks for the proposal to be prepared and approved again. A proposal still waiting from version 0.1.7 or earlier has to be prepared again once.

A connected agent's routine stock work, such as a dispatch or a receipt, is listed as "Shop agent for Ada Weaver", with whoever approved it when the company's policy asked for that ([Agent access](agent-access.md)). Item checks and bulk plans have their own exact-action review; they do not appear as migration proposals.

## Ask current records

**Live operational questions** offers stock availability, order shortages, late purchases, goods margin and comparisons of supplier, purchase date or reservation allocation. Answers cite current records, quantities, the committed version, the observation time and missing evidence. No paid model is needed.

A restricted warehouse reader gets granted-bin stock. An order explanation requires access to every bin in that order's warehouse and excludes outside allocations. It exposes only operational order identity, demand, hard reservations and permitted stock; customer identity, costs and outside stock stay private. A partial-bin grant cannot infer the warehouse's whole demand. Revocation removes the answer's underlying authority.

Margin uses the same retained shipment and reservation cost layers as Reports. Unpriced or unvalued demand remains unknown; it is never assigned zero cost. This operational goods comparison does not reconcile credits, tax or shipping revenue. Supplier comparisons validate an ordinary purchase revision on an isolated copy, including current supplier prices and terms. A draft is not committed inbound supply, so changing it does not change customer promises. Allocation comparisons show the donor's lost reservations and the recipient's gain, together with recalculated supply estimates; no live stock, reservation or message changes.

## Review bulk work

Select draft purchases, enter a proposed date and reason, then preview exact before and after rows, USD cash changes, affected customer promises and quantities by item. Update the plan date before approval if needed. A buyer or owner approves each row separately; it becomes an ordinary purchase revision and still needs separate purchase approval and commitment.

**Review customer promises** selects the exact backordered lines, their calculated dates and each recipient. Explicitly approve the recipients and dates before preview. Edit recipients or selected lines and update the plan before approving each order. Applying a row queues its exact reviewed customer message; reserved units keep their original promise. Customer promise approval follows the ordinary buyer, operator or owner authority.

A row stays good while other work goes on. When its order, items, supplier, terms or the promises it affects changed since the preview, Pier refuses that row and names what changed; update the plan or prepare a fresh preview. Applying one row leaves the other unchanged rows ready to review. Applied rows retain their command identity and Activity link. Preview and edit never change stock, purchase records or outgoing work.

## Inspect retention and erasure

Owners expand **Retention and erasure** in Activity, select a recorded subject and inspect its dependencies and holds. A legal or accounting hold blocks erasure. An unfinished remote request or uncertain mail must be reconciled first. Unsupported import, customer file, channel and EDI custody is listed explicitly and refuses subject erasure.

For supported dependencies, explicit irreversible confirmation removes private originals and derived copies, anonymizes retained business snapshots, cancels local correspondence and pauses affected policies. Operator erasure revokes local access and replaces the personal label with **Anonymous operator**. Opaque identities, stock movements, reservations and financial facts remain attributable without retaining the erased identity. Every operation records a content-free receipt and advances the older-archive redaction fence.

This conservative owner-only default awaits policy approval under DATA-002 and AUDIT-001. There is no automatic destructive sweep. Unlinked originals require explicit association before they can be attributed to a subject. Offline copies, downloaded documents, physical labels, already delivered messages and provider-held data remain outside local deletion.
