import type { Context, Row } from '../model';
import { invoicePolicy, usesChannelInvoicing } from '../invoices/draft';

/** The owner writes this order's invoices in Pier, so Pier makes none of its own for the parcels. */
export const writtenInPier = (c: Context, order: Row) => c.s.invoices.some(i => i.orderId === order.id)
  || (!usesChannelInvoicing(order) && Boolean(invoicePolicy(c, order)));

const parcelInvoice = (c: Context, shipmentId: string) => c.s.bookJobs.find(j => j.key === `invoice:${shipmentId}`);
/** The parcel's own invoice may be in the books already, so it stays the only one. */
export function parcelInvoiceSent(c: Context, connection: Row, shipmentId: string) {
  const job = parcelInvoice(c, shipmentId);
  return Boolean(job?.attempted || job?.enteredBy || connection.sentKeys?.includes(`invoice:${shipmentId}`));
}
export const parcelInvoiceSkipped = (c: Context, shipmentId: string) => Boolean(parcelInvoice(c, shipmentId)?.resolvedBy);

/** The authorized invoice that bills this parcel's goods. */
export const invoiceFor = (c: Context, shipment: Row) => c.s.invoices.find(i => i.status === 'authorized' && i.orderId === shipment.orderId && (i.policy === 'prepay' || i.shipmentId === shipment.id));
