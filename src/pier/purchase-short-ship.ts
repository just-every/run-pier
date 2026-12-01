import { noticePromiseImpact } from './backorders';
import { codeOwners } from './catalogue-fields';
import { mapSupplierNotice, sameSupplierNotice } from './floor/receiving';
import { canonicalJson, sha256 } from './import-kit';
import { decimal, fail, format, fresh, get, id, Problem, requireRole, text, type Context, type Row } from './model';
import { purchaseSpend } from './purchase-approval';
import { purchaseChanges } from './purchase-changes';
import { purchasing } from './purchasing';
import { policyFor } from './trace-core';

type Notice = ReturnType<typeof mapSupplierNotice>;
type Review = ReturnType<typeof reviewDetails>;
export type ShortShipReview = Review & {
  id: string;
  kind: 'supplier-short-ship';
  poVersion: number;
  notice: Notice;
  originalX12: string;
  sha256: string;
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
    receipt.supplierReference === notice.shipmentReference && sameSupplierNotice(receipt.advanceNotice, notice));
  const lines = po.lines.filter((line: Row) => shipped.has(line.id)).map((line: Row) => {
    if ((line.destinationWarehouse ?? po.destinationWarehouse) !== po.destinationWarehouse)
      fail('WAREHOUSE', 'The notice must cover purchase lines destined for the selected receiving warehouse.');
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
  const revisedLines = reducedLines(po, lines);
  let draft: Row | undefined;
  let purchaseBlock: { code: string; message: string } | null = null;
  if (linesToBuy.length) {
    try {
      draft = purchasing({ ...c, s: { ...c.s, purchaseOrders: [...c.s.purchaseOrders] } }, 'po.draft', {
        supplierId: po.supplierId, destinationWarehouse: po.destinationWarehouse, promiseDate, lines: linesToBuy,
        reason: 'Short shipment on ' + po.reference,
      });
    } catch (error) {
      if (!(error instanceof Problem) || !['MINIMUM', 'ARCHIVED'].includes(error.code)) throw error;
      purchaseBlock = { code: error.code, message: error.message };
    }
  }
  return {
    promiseDate, arrivalDate: arrivalDate as string, warehouse: (po.destinationWarehouse ?? null) as string | null,
    lines: lines as ReviewLine[],
    promises: noticePromiseImpact(c, po, arrivalDate, lines),
    purchaseBlock,
    purchase: draft ? {
      supplierVersion: draft.supplierSnapshot.version as number,
      terms: draft.lines.map((line: Row) => line.terms ? {
        id: line.terms.id as string, version: line.terms.version as number,
      } : null),
      spend: purchaseSpend(draft), revisedSpend: purchaseSpend({ ...po, lines: revisedLines }),
      minimumOrderValueUnmet: draft.minimumOrderValueUnmet as boolean, lines: linesToBuy,
    } : null,
  };
}

type ReviewLine = { poLineId: string; itemId: string; expected: string; noticed: string; alreadyReceived: string; shipping: string; short: string; price: string };

function reducedLines(po: Row, lines: ReviewLine[]) {
  const shortfalls = new Map(lines.map(line => [line.poLineId, decimal(line.short)]));
  return po.lines.map((line: Row) => ({ ...line, quantity: format(decimal(line.quantity) - (shortfalls.get(line.id) ?? 0n)) }));
}

function reviewedNotice(c: Context, po: Row, p: { x12: string; senderId: string; receiverId: string }) {
  const notice = mapSupplierNotice(c, po, p);
  if (notice.cartons.some(carton => carton.lines.some(line => policyFor(c.s, line.itemId))))
    fail('ASN_TRACE', 'Tracked items require individually reviewed lot or serial details.');
  const registered = c.s.receivings.filter(receiving => receiving.poId === po.id && (receiving.notices ?? []).some((entry: Notice & { x12: string }) => {
    if (!sameSupplierNotice(entry, notice)) return false;
    if (entry.x12 !== p.x12) fail('ASN_CONFLICT', 'This notice identity was registered in Receiving with a different original.');
    return true;
  }));
  if (notice.cartons.some(carton => codeOwners(c.s, carton.sscc).some(owner => !registered.some(receiving => receiving.id === owner.id))))
    fail('DUPLICATE', 'A notice SSCC already belongs to another stock code or shipment.');
  return notice;
}

export function purchaseShortShip(c: Context, type: string, p: any): Row | undefined {
  if (!['po.shortShip.prepare', 'po.shortShip.approve'].includes(type)) return;
  requireRole(c, ['buyer']);
  const po = get(c.s, 'purchaseOrders', p.poId);
  const prior: ShortShipReview | undefined = po.shortShipReview;
  if (type === 'po.shortShip.approve') {
    if (p.confirm !== true) fail('APPROVAL', 'Approve the exact dated follow-on and reduction on the original PO.');
    if (prior?.approval && prior.id === p.reviewId && (prior.poVersion === undefined || prior.poVersion === p.version)) return po;
  }
  if (type === 'po.shortShip.prepare' && prior?.approval && p.x12 === prior.originalX12 &&
      text(p.promiseDate, 'Follow-on delivery date') === prior.promiseDate &&
      text(p.senderId, 'Supplier sender ID') === prior.notice.senderId &&
      text(p.receiverId, 'Pier receiver ID') === prior.notice.receiverId) return po;

  fresh(po, p.version);
  if (po.status !== 'committed' || po.dropshipId) fail('PO_STATE', 'Choose a committed warehouse purchase order.');
  if (po.pendingSupplierChange) fail('SUPPLIER_CHANGE', 'Resolve the pending supplier change before reviewing this shipment.');
  if (prior?.approval) fail('ASN_REVIEW', 'This purchase order already has an approved short-shipment review.');
  if (!po.destinationWarehouse) fail('WAREHOUSE', 'Assign a receiving warehouse to this purchase order before reviewing a short shipment.');

  if (type === 'po.shortShip.prepare') {
    const notice = reviewedNotice(c, po, p);
    const details = reviewDetails(c, po, notice, text(p.promiseDate, 'Follow-on delivery date'));
    po.version++;
    po.shortShipReview = { ...details, id: id(), kind: 'supplier-short-ship', poVersion: po.version, notice,
      originalX12: p.x12, sha256: sha256(p.x12), preparedBy: c.actor.id, preparedAt: c.now } satisfies ShortShipReview;
    return po;
  }

  if (!prior || prior.id !== p.reviewId || prior.poVersion !== po.version)
    return fail('STALE', 'The purchase or its review changed. Prepare the supplier notice again.');
  if (prior.purchaseBlock) fail(prior.purchaseBlock.code, prior.purchaseBlock.message);
  if (!prior.purchase) return fail('ASN_SHORTFALL', 'The reviewed notice has no shortfall to buy.');
  const notice = reviewedNotice(c, po, { x12: prior.originalX12,
    senderId: prior.notice.senderId, receiverId: prior.notice.receiverId });
  const details = reviewDetails(c, po, notice, prior.promiseDate);
  const atReview = { promiseDate: prior.promiseDate, arrivalDate: prior.arrivalDate, warehouse: prior.warehouse,
    lines: prior.lines, promises: prior.promises, purchase: prior.purchase, purchaseBlock: prior.purchaseBlock };
  if (canonicalJson(atReview) !== canonicalJson(details)) fail('STALE', 'Supply, customer promises or supplier terms changed. Prepare the review again.');

  const followOn = purchasing(c, 'po.draft', {
    supplierId: po.supplierId, destinationWarehouse: po.destinationWarehouse, promiseDate: prior.promiseDate,
    lines: prior.purchase.lines, reason: 'Short shipment on ' + po.reference,
  })!;
  purchasing(c, 'po.approve', { poId: followOn.id, version: followOn.version });
  purchasing(c, 'po.commit', { poId: followOn.id, version: followOn.version });
  followOn.shortShipSource = { poId: po.id, reference: po.reference, reviewId: prior.id };

  purchaseChanges(c, 'po.supplierChange', {
    poId: po.id, version: po.version, promiseDate: prior.arrivalDate, source: prior.notice.shipmentReference,
    body: 'Reviewed X12 856 short shipment. Remaining commitment moved to ' + followOn.reference + '.',
    lines: reducedLines(po, prior.lines).map((line: Row) => ({ poLineId: line.id, price: line.price, quantity: line.quantity })),
  });
  purchaseChanges(c, 'po.reviewSupplierChange', { poId: po.id, version: po.version, confirm: true });
  prior.approval = { poId: followOn.id, reference: followOn.reference, actorId: c.actor.id, at: c.now };
  return po;
}
