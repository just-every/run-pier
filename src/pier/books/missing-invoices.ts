import type { Context, Row } from '../model';
import { bookReference, Held, type JobPlanner } from './jobs';
import { follows } from './native-invoices';
import { invoiceFor, parcelInvoiceSent, parcelInvoiceSkipped, writtenInPier } from './written-in-pier';

const WORKBENCH = 'Open Sales → Customer invoices and credits';

/** Goods that left, or came back, on an order whose invoices are written in Pier, without the document that says so. */
export function planMissingInvoices(c: Context, connection: Row, { add }: JobPlanner) {
  const byHand = (shipment: Row) => writtenInPier(c, c.s.orders.find(o => o.id === shipment.orderId)!) && !parcelInvoiceSent(c, connection, shipment.id);
  for (const shipment of c.s.shipments) {
    if (!byHand(shipment) || parcelInvoiceSkipped(c, shipment.id) || invoiceFor(c, shipment)) continue;
    const order = c.s.orders.find(o => o.id === shipment.orderId)!;
    const own = c.s.invoices.filter(i => i.orderId === order.id && (i.policy === 'prepay' || i.shipmentId === shipment.id)), draft = own.find(i => ['draft', 'reviewed'].includes(i.status)), last = own.at(-1);
    add(`unbilled:${shipment.id}`, 'invoice', shipment, 'shipment', shipment.reference, () => {
      const left = `Goods of ${order.reference} left with ${shipment.reference}, but`, cost = 'Pantry gets their cost and no sale.';
      if (draft) throw new Held(`${left} their invoice ${draft.reference} is not authorized yet. ${cost}`, `${WORKBENCH}, then review and authorize ${draft.reference}. Pier enters it on the next sync.`, 'notice');
      throw new Held(`${left} ${last ? `their invoice ${last.reference} was ${last.status}` : 'they have no invoice'}. ${cost}`, `${WORKBENCH} and prepare the invoice. If none is due, choose Skip and say why.`, 'notice');
    });
  }
  for (const returned of c.s.returns) {
    const shipment = c.s.shipments.find(sh => sh.id === returned.shipmentId)!, invoice = invoiceFor(c, shipment);
    if (!invoice || !byHand(shipment) || !follows(c, invoice, returned.createdAt) || c.s.invoiceCredits.some(r => r.returnId === returned.id && r.status === 'authorized')) continue;
    add(`uncredited:${returned.id}`, 'credit', returned, 'return', bookReference('CR', returned.id), () => {
      throw new Held(`Goods billed on ${invoice.reference} came back, but no credit note is authorized for them. Pantry gets their cost back while the sale stays whole.`, `${WORKBENCH} and prepare a linked credit for this return. If none is due, choose Skip and say why.`, 'notice');
    });
  }
}
