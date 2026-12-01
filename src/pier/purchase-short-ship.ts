import { noticePromiseImpact } from './backorders';
import { mapSupplierNotice } from './floor/receiving';
import { canonicalJson } from './import-kit';
import { decimal, fail, format, fresh, get, id, requireRole, text, type Context, type Row } from './model';
import { purchaseSpend } from './purchase-approval';
import { purchaseChanges } from './purchase-changes';
import { purchasing } from './purchasing';

type Notice = ReturnType<typeof mapSupplierNotice>;
type Review = ReturnType<typeof reviewDetails>;
export type ShortShipReview = Review & {
  id: string;
  kind: 'supplier-short-ship';
  notice: Notice;
  originalX12: string;
  preparedBy: string;
  preparedAt: string;
  approval?: { poId: string; reference: string; actorId: string; at: string };
};

function reviewDetails(c: Context, po: Row, notice: Notice, promiseDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(promiseDate) || !Number.isFinite(Date.parse(promiseDate)) ||
      new Date(promiseDate).toISOString().slice(0, 10) !== promiseDate || promiseDate < c.now.slice(0, 10))
    fail('DATE', 'Choose a valid follow-on delivery date from today onward.');

  // A pallet and an inner carton can list the very same source line.
  const unique = new Map(notice.cartons.flatMap(carton => carton.lines.map(line => [line.sourceLine, line] as const)));
  const shipped = new Map<string, bigint>();
  for (const line of unique.values())
    shipped.set(line.poLineId, (shipped.get(line.poLineId) ?? 0n) + decimal(line.quantity));

  const receipts = c.s.receipts.filter(receipt => receipt.poId === po.id && receipt.status === 'posted' &&
    receipt.supplierReference === notice.shipmentReference && receipt.advanceNotice?.senderId === notice.senderId &&
    receipt.advanceNotice?.receiverId === notice.receiverId && receipt.advanceNotice?.interchangeControl === notice.interchangeControl &&
    receipt.advanceNotice?.transactionControl === notice.transactionControl);
  const lines = po.lines.filter((line: Row) => shipped.has(line.id)).map((line: Row) => {
    const alreadyReceived = receipts.flatMap(receipt => receipt.lines).filter(entry => entry.poLineId === line.id)
      .reduce((sum, entry) => sum + decimal(entry.quantity), 0n);
    const expected = decimal(line.quantity) - decimal(line.received);
    const shipping = shipped.get(line.id)! - alreadyReceived;
    if (shipping < 0n || shipping > expected)
      fail('ASN_QUANTITY', 'The notice quantity does not reconcile with the remaining PO quantity and its linked receipts.');
    return { poLineId: line.id as string, itemId: line.itemId as string, expected: format(expected),
      noticed: format(shipped.get(line.id)!), alreadyReceived: format(alreadyReceived), shipping: format(shipping),
      short: format(expected - shipping), price: line.price as string };
  });
  const affected = lines.filter((line: ReviewLine) => decimal(line.short) > 0n);
  const arrivalDate = po.confirmation?.promiseDate ?? po.promiseDate;
  const linesToBuy = affected.map((line: ReviewLine) => ({ itemId: line.itemId, quantity: line.short, price: line.price }));
  const draft = linesToBuy.length ? purchasing({ ...c, s: { ...c.s, purchaseOrders: [...c.s.purchaseOrders] } }, 'po.draft', {
    supplierId: po.supplierId, destinationWarehouse: po.destinationWarehouse, promiseDate, lines: linesToBuy,
    reason: 'Short shipment on ' + po.reference,
  })! : null;
  return {
    promiseDate, arrivalDate: arrivalDate as string, warehouse: (po.destinationWarehouse ?? null) as string | null,
    lines: lines as ReviewLine[],
    promises: noticePromiseImpact(c, po, arrivalDate, lines),
    purchase: draft && {
      supplierVersion: draft.supplierSnapshot.version as number,
      terms: draft.lines.map((line: Row) => line.terms ? {
        id: line.terms.id as string, version: line.terms.version as number,
      } : null),
      spend: purchaseSpend(draft), minimumOrderValueUnmet: draft.minimumOrderValueUnmet as boolean, lines: linesToBuy,
    },
  };
}

type ReviewLine = { poLineId: string; itemId: string; expected: string; noticed: string; alreadyReceived: string; shipping: string; short: string; price: string };

export function purchaseShortShip(c: Context, type: string, p: any): Row | undefined {
  if (!['po.shortShip.prepare', 'po.shortShip.approve'].includes(type)) return;
  requireRole(c, ['buyer']);
  const po = get(c.s, 'purchaseOrders', p.poId);
  const prior: ShortShipReview | undefined = po.shortShipReview;
  if (type === 'po.shortShip.approve') {
    if (p.confirm !== true) fail('APPROVAL', 'Approve the exact dated follow-on and reduction on the original PO.');
    if (prior?.approval && prior.id === p.reviewId) return po;
  }
  if (type === 'po.shortShip.prepare' && prior?.approval && p.x12 === prior.originalX12 &&
      text(p.promiseDate, 'Follow-on delivery date') === prior.promiseDate &&
      text(p.senderId, 'Supplier sender ID') === prior.notice.senderId &&
      text(p.receiverId, 'Pier receiver ID') === prior.notice.receiverId) return po;

  fresh(po, p.version);
  if (po.status !== 'committed' || po.dropshipId) fail('PO_STATE', 'Choose a committed warehouse purchase order.');
  if (po.pendingSupplierChange) fail('SUPPLIER_CHANGE', 'Resolve the pending supplier change before reviewing this shipment.');
  if (prior?.approval) fail('ASN_REVIEW', 'This purchase order already has an approved short-shipment review.');

  if (type === 'po.shortShip.prepare') {
    const notice = mapSupplierNotice(c, po, p);
    const details = reviewDetails(c, po, notice, text(p.promiseDate, 'Follow-on delivery date'));
    po.shortShipReview = { ...details, id: id(), kind: 'supplier-short-ship', notice, originalX12: p.x12, preparedBy: c.actor.id, preparedAt: c.now } satisfies ShortShipReview;
    po.version++;
    return po;
  }

  if (!prior || prior.id !== p.reviewId) return fail('STALE', 'Review the current supplier notice before approving it.');
  if (!prior.purchase) return fail('ASN_SHORTFALL', 'The reviewed notice has no shortfall to buy.');
  const notice = mapSupplierNotice(c, po, { x12: prior.originalX12,
    senderId: prior.notice.senderId, receiverId: prior.notice.receiverId });
  const details = reviewDetails(c, po, notice, prior.promiseDate);
  const atReview = { promiseDate: prior.promiseDate, arrivalDate: prior.arrivalDate, warehouse: prior.warehouse,
    lines: prior.lines, promises: prior.promises, purchase: prior.purchase };
  if (canonicalJson(atReview) !== canonicalJson(details)) fail('STALE', 'Supply, customer promises or supplier terms changed. Prepare the review again.');

  const followOn = purchasing(c, 'po.draft', {
    supplierId: po.supplierId, destinationWarehouse: po.destinationWarehouse, promiseDate: prior.promiseDate,
    lines: prior.purchase.lines, reason: 'Short shipment on ' + po.reference,
  })!;
  purchasing(c, 'po.approve', { poId: followOn.id, version: followOn.version });
  purchasing(c, 'po.commit', { poId: followOn.id, version: followOn.version });
  followOn.shortShipSource = { poId: po.id, reference: po.reference, reviewId: prior.id };

  const quantities = new Map(prior.lines.map(line => [line.poLineId, decimal(line.short)]));
  purchaseChanges(c, 'po.supplierChange', {
    poId: po.id, version: po.version, promiseDate: prior.arrivalDate, source: prior.notice.shipmentReference,
    body: 'Reviewed X12 856 short shipment. Remaining commitment moved to ' + followOn.reference + '.',
    lines: po.lines.map((line: Row) => ({ poLineId: line.id, price: line.price,
      quantity: format(decimal(line.quantity) - (quantities.get(line.id) ?? 0n)) })),
  });
  purchaseChanges(c, 'po.reviewSupplierChange', { poId: po.id, version: po.version, confirm: true });
  prior.approval = { poId: followOn.id, reference: followOn.reference, actorId: c.actor.id, at: c.now };
  return po;
}
