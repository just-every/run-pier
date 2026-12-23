import { fail, fresh, get, id, movementFrontier, requireRole, text, type Context, type Row } from './model';
import { amount, money } from './money';
import { landReceipt } from './landed-cost';
import { valuationLedger } from './valuation-ledger';
import { planBooks } from './books/planning';
import { writeOffAccount } from './books/return-planning';

type Ledger = ReturnType<typeof valuationLedger>;
const value = (layers: any[]): bigint => layers.reduce<bigint>((n: bigint, layer: any) => n + (layer.value ?? 0n), 0n);
const inventory = (ledger: Ledger) => value(ledger.positions.flatMap(p => p.layers));
/** Postings that take their amount from the stock one shipment or return moved. */
const issueCost = /^(cogs|return-cogs|return-writeoff|supplier-return):/;
function issued(ledger: Ledger, jobKey: string) {
  const id = jobKey.slice(jobKey.indexOf(':') + 1);
  return value([...[...ledger.consumed].filter(([key]) => key.startsWith(`${id}:`)).flatMap(([, layers]) => layers), ...ledger.returnedLayers.get(id) ?? [], ...ledger.adjustmentLayers.get(id) ?? []]);
}

/** Supplemental cost evidence never replaces the original receipt or its movements. */
export function lateLandedCost(c: Context, type: string, p: any): Row | undefined {
  if (type !== 'receipt.landed') return;
  requireRole(c, []);
  const receipt = get(c.s, 'receipts', p.receiptId);
  fresh(receipt, p.version);
  if (receipt.status !== 'posted' || receipt.replacementFor) fail('RECEIPT_STATE', 'Use an original posted receipt for a late landed-cost bill.');
  const connection = c.s.bookConnections.find(b => b.enabled);
  // A company that has never had books here only corrects its stock cost. Books
  // that were connected before may hold the original cost, so they come back first.
  if (!connection && (c.s.bookConnections.length || c.s.bookJobs.length)) fail('BOOK_CONNECTION', 'Reconnect Pantry before approving a late landed-cost bill, so the ledger that holds the original cost receives it too.');
  const supplier = get(c.s, 'parties', p.supplierId || get(c.s, 'purchaseOrders', receipt.poId).supplierId);
  if (supplier.kind !== 'supplier') fail('SUPPLIER', 'Choose the supplier that issued the late bill.');
  const reference = text(p.reference, 'Late supplier bill reference');
  if (c.s.receipts.some(r => r.lateBills?.some((b: Row) => b.supplierId === supplier.id && b.reference.toLowerCase() === reference.toLowerCase()))) fail('DUPLICATE', 'This late bill reference is already retained.');
  const reason = text(p.reason, 'Late bill approval reason');
  const before = valuationLedger(c.s, c.now);
  // Stock of unknown cost elsewhere is no reason to refuse a known bill for these goods.
  const landed = new Set(receipt.lines.map((line: Row) => line.itemId));
  const unvalued = [...before.positions.filter(p => landed.has(p.itemId)).flatMap(p => p.layers), ...[...before.consumed].filter(([key]) => landed.has(key.split(':')[1])).flatMap(([, layers]) => layers)].some(layer => layer.quantity > 0n && layer.value === null);
  if (unvalued) fail('COST_UNVALUED', 'This receipt’s items include stock of unknown cost, so a late cost cannot be spread exactly.');
  const allocated = landReceipt(structuredClone(receipt), p.landedCost);
  const shares = allocated.lines.map((line: Row) => ({ receiptLineId: line.id, amount: money(amount(line.freight) + amount(line.duty) + amount(line.insurance) + amount(line.otherLandedCost)) }));
  const total = shares.reduce((n: bigint, line: Row) => n + amount(line.amount), 0n);
  if (total <= 0n) fail('LANDED_COST', 'Enter a positive late freight or duty amount.');
  // Pending original documents retain their baseline too: a later plan must not
  // silently absorb this separate bill and also post its adjustment a second time.
  planBooks(c);
  const unbuilt = c.s.bookJobs.filter(j => j.kind === 'journal' && !j.document);
  for (const job of c.s.bookJobs.filter(j => j.kind === 'journal' && j.document)) job.costBasisPinned = true;
  const bill = { id: id(), version: 1, reference, reason, supplierId: supplier.id, createdAt: c.now, approvedBy: c.actor.id, ledgerFrontier: movementFrontier(c.s), ledgerVersion: c.s.version, total: money(total), landedCost: { ...allocated.landedCost, total: money(total) }, shares, ...(connection ? {} : { beforeBooks: true }) } as Row;
  receipt.lateBills ??= [];
  receipt.lateBills.push(bill);
  receipt.version++;
  const after = valuationLedger(c.s, c.now);
  // A posting that waits for the cost of other goods stays as it was. One this bill
  // would change, or one that waits for an account, is resolved first.
  if (unbuilt.some(job => !issueCost.test(job.key) || issued(after, job.key) !== issued(before, job.key))) fail('COST_REVIEW', 'Resolve the original cost posting reviews before approving a supplemental bill.');
  const inventoryDelta = inventory(after) - inventory(before);
  const cogsDelta = after.totals.cogs - before.totals.cogs - after.totals.returns + before.totals.returns;
  const expenseDelta = before.totals.adjustments - after.totals.adjustments;
  if (inventoryDelta + cogsDelta + expenseDelta !== total) fail('COST_REVIEW', 'The late bill does not reconcile to inventory, cost of goods and removed stock. Review its dependencies.');
  bill.impacts = { inventory: money(inventoryDelta), cogs: money(cogsDelta), expense: money(expenseDelta) };
  if (!connection) return bill;
  const expenseImpacts: { accountId: string; amount: string }[] = [];
  for (const [documentId, layers] of after.adjustmentLayers) {
    const delta = value(layers) - value(before.adjustmentLayers.get(documentId) ?? []);
    if (!delta) continue;
    const returned = c.s.returns.find(r => r.id === documentId);
    const supplierReturn = c.s.supplierReturns.find(r => r.id === documentId);
    const accountId = (returned?.status === 'writtenoff' ? writeOffAccount(returned, connection) : null) ?? (supplierReturn ? connection.cogsAccountId : null);
    if (!accountId) fail('COST_REVIEW', 'This late bill affects a prior stock adjustment without a mapped expense account. Review its reason mapping first.');
    expenseImpacts.push({ accountId, amount: money(delta) });
  }
  if (expenseImpacts.reduce((n, impact) => n + amount(impact.amount), 0n) !== expenseDelta) fail('COST_REVIEW', 'Removed-stock costs do not reconcile to the mapped expenses.');
  bill.expenseImpacts = expenseImpacts;
  return bill;
}
