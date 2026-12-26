import { type Context, type Row } from '../model';
import { amount, extended, money } from '../money';
import { returnCost } from '../returns-cost';
import { valuationLedger } from '../valuation-ledger';
import { dollars } from './dollars';
import { isCheckout } from './checkout-sales';
import { bookReference as reference, Held, type JobPlanner } from './jobs';
import { heldReturn, planShopReturn } from './outside-sales';
import { enteredFromStall } from './stall-sales';
import { parcelInvoiceSent, writtenInPier } from './written-in-pier';

/** A write-off approved without books names no account; the owner's damaged-stock account takes it once books are connected. */
export const writeOffAccount = (returned: Row, connection: Row): string | null => returned.writeOffAccountId ?? connection.writeOffAccountId ?? null;
function removedCost(c: Context, returnId: string): string | null {
  const layers = valuationLedger(c.s, c.now).adjustmentLayers.get(returnId);
  return !layers?.length || layers.some(layer => layer.value === null) ? null : money(layers.reduce((n, layer) => n + layer.value!, 0n));
}

export function planReturnBooks(c: Context, connection: Row, planner: JobPlanner) {
  const { add, leave } = planner;
  // Only a retained credit's explicit owner authorization opens this financial door.
  for (const drop of c.s.dropships) {
    const order = c.s.orders.find(o => o.id === drop.orderId)!, billed = c.s.invoices.find(i => i.orderId === order.id && i.status === 'authorized');
    const once = () => { if (billed) throw new Held(`${billed.reference} already bills this direct supplier shipment.`, `Open Sales → Customer invoices and credits, prepare a linked credit on ${billed.reference}, then choose Skip here.`, 'notice'); };
    for (const shipment of drop.shipments) {
      const credits = c.s.customerCredits.filter(credit => credit.dropshipId === drop.id && credit.shipmentId === shipment.id && credit.postingAuthorizedAt);
      if (!credits.length) continue;
      const party = { id: order.customerId, name: credits[0].customerName, kind: 'customer' as const };
      add(`dropship-invoice:${shipment.id}`, 'invoice', { ...shipment, orderId: order.id }, 'order', reference('DSINV', shipment.id), () => {
        once();
        const lines = shipment.lines.map((line: Row) => {
          const total = dollars(line.salesTotal);
          return { itemId: line.itemId, description: `Direct supplier shipment ${shipment.reference} · ${line.quantity}`, quantity: '1', unitPrice: total, amount: total, account: connection.revenueAccountId };
        });
        return { key: `dropship-invoice:${shipment.id}`, kind: 'invoice', date: shipment.shipDate, reference: reference('DSINV', shipment.id), party, lines, total: dollars(money(lines.reduce((n: bigint, line: Row) => n + amount(line.amount), 0n))) };
      });
      for (const credit of credits) add(`dropship-credit:${credit.id}`, 'credit', credit, 'customerCredit', reference('DSCR', credit.id), () => {
        once();
        const total = dollars(credit.amount);
        if (!amount(total)) throw new Error('A zero-value dropship credit needs accountant review.');
        return { key: `dropship-credit:${credit.id}`, kind: 'credit', date: credit.authorizedAt.slice(0, 10), reference: reference('DSCR', credit.id), creditForReference: reference('DSINV', shipment.id), party: { ...party, name: credit.customerName }, total, lines: [{ description: `${credit.reference} · ${credit.quantity} · ${credit.reason}`, quantity: '1', unitPrice: total, amount: total, account: connection.revenueAccountId }] };
      });
    }
  }
  for (const returned of c.s.returns) {
    const shipment = c.s.shipments.find(sh => sh.id === returned.shipmentId)!;
    const order = c.s.orders.find(o => o.id === shipment.orderId)!;
    const line = shipment.lines.find((l: any) => l.id === returned.shipmentLineId)!;
    const customer = c.s.parties.find(p => p.id === order.customerId)!;
    // A sale entered from Stall takes its refund from there too.
    if (enteredFromStall(c.s, connection, order, shipment.id)) leave(`credit:${returned.id}`, 'credit', returned, 'return', reference('CR', returned.id), 'Left to Stall’s sales export. Check the sale and each refund in Pantry.', 'stall');
    else if (order.outsideSale || isCheckout(c, order) && order.total !== null) { if (!writtenInPier(c, order) || parcelInvoiceSent(c, connection, shipment.id)) planShopReturn(c, order, returned, reference('CR', returned.id), planner); }
    else if (!writtenInPier(c, order) || parcelInvoiceSent(c, connection, shipment.id)) add(`credit:${returned.id}`,'credit', returned, 'return', reference('CR', returned.id), () => {
      heldReturn(c, order);
      const orderLine = order.lines.find((l: any) => l.id === line.orderLineId);
      if ((order.currency ?? 'USD') !== 'USD') throw new Error(`This order is in ${order.currency}; Pier posts only USD credits to the ledger. Enter it there yourself.`);
      if (typeof orderLine?.price !== 'string') throw new Error('The dispatched line has no reviewed USD sales price. Review its pricing before issuing a credit.');
      const total = dollars(money(extended(returned.quantity, orderLine.price)));
      if (!amount(total)) throw new Error('A zero-value return credit needs an accountant decision.');
      return { key: `credit:${returned.id}`, kind: 'credit', date: returned.createdAt.slice(0, 10), reference: reference('CR', returned.id), creditForReference: reference('INV', shipment.id), party: { id: customer.id, name: customer.name, kind: 'customer' }, total, lines: [{ itemId: returned.itemId, description: `${c.s.items.find(i => i.id === returned.itemId)?.sku} · returned ${returned.quantity} · ${returned.reason}`, quantity: '1', unitPrice: total, amount: total, account: connection.revenueAccountId }] };
    });
    add(`return-cogs:${returned.id}`, 'journal', returned, 'return', reference('RETCOST', returned.id), () => {
      const cost = returnCost(c.s, returned, c.now);
      if (cost === null) throw new Error('The original dispatch has no reviewed USD cost. Resolve its valuation before reversing return cost.');
      const total = dollars(cost);
      if (!amount(total)) throw new Error('A zero-cost return needs an accountant decision.');
      return { key: `return-cogs:${returned.id}`, kind: 'journal', date: returned.createdAt.slice(0, 10), reference: reference('RETCOST', returned.id), total, lines: [{ description: 'Inventory returned from customer', quantity: '1', amount: total, account: connection.inventoryAccountId, debit: total }, { description: 'Reverse cost of returned goods', quantity: '1', amount: total, account: connection.cogsAccountId, credit: total }] };
    });
    if (returned.status === 'writtenoff') add(`return-writeoff:${returned.id}`, 'journal', returned, 'return', reference('WRITEOFF', returned.id), () => {
      const account = writeOffAccount(returned, connection);
      if (!account) throw new Error('Map the damaged-stock expense account before posting this write-off.');
      // Without an account of its own it was approved before the books: a duty bill
      // since then is in its cost, as it is in every other cost this plan posts.
      const cost = returned.writeOffAccountId ? returned.writeOffCostTotal : removedCost(c, returned.id);
      if (cost === null || cost === undefined) throw new Error('The written-off units have no reviewed USD cost. Resolve their valuation before posting.');
      const total = dollars(cost);
      if (!amount(total)) throw new Error('A zero-cost write-off needs an accountant decision.');
      return { key: `return-writeoff:${returned.id}`, kind: 'journal', date: returned.dispositionAt.slice(0, 10), reference: reference('WRITEOFF', returned.id), total, lines: [{ description: `Damaged stock ${returned.writeOffReason?.code ?? "legacy"}: ${returned.inspectionReason}`, quantity: '1', amount: total, account, debit: total }, { description: 'Inventory written off', quantity: '1', amount: total, account: connection.inventoryAccountId, credit: total }] };
    });
  }
}
