import type { Context } from '../model';
import { amount, money } from '../money';
import { valuationLedger } from '../valuation-ledger';
import { bookReference as ref, jobPlanner } from './jobs';
import { enteredFromStall } from './stall-sales';
import { planSupplierBills } from './supplier-bills';
import { planSupplierReturns } from './supplier-return-planning';
import { planReturnBooks } from './return-planning';
import { repairLandedCents } from '../landed-cost';
import { dollars } from './dollars';
import { planMissingInvoices } from './missing-invoices';
import { planNativeInvoices } from './native-invoices';
import { nothingPaid, planShopRefunds } from './outside-sales';
import { shipmentInvoice } from './shipment-invoices';
import { parcelInvoiceSent, writtenInPier } from './written-in-pier';

export function planBooks(c: Context) {
  const connection = c.s.bookConnections.find(r => r.enabled);
  if (!connection) return;
  // Receipts landed before freight and duty were split in whole cents are re-split once.
  repairLandedCents(c.s.receipts);
  // Unsent receipt-generated proposals are replaced by reviewed supplier invoices.
  // Already-attempted obligations retain their immutable identity and readback.
  c.s.bookJobs = c.s.bookJobs.filter(j => !(j.sourceKind === 'receipt' && j.key === `bill:${j.sourceId}` && j.kind === 'bill' && !j.attempted));
  const planner = jobPlanner(c, connection), { add, leave } = planner;
  for (const i of c.s.items) add(`item:${i.id}:${i.version}`,'item',i,'item',ref('ITEM',i.id),() => ({ key:`item:${i.id}:${i.version}`,kind:'item',date:c.now.slice(0,10),reference:ref('ITEM',i.id),lines:[{itemId:i.id,description:`${i.sku} · ${i.name}`,quantity:'1',amount:'0.00',account:''}],total:'0.00',attachment:{name:`${ref('ITEM',i.id)}-v${i.version}.txt`,content:JSON.stringify({sku:i.sku,name:i.name,unit:i.unit,packSize:i.packSize,barcode:i.barcode,archived:i.archived??false},null,2)} }));
  // Keep already-sent receipt obligations readable; all new bills require invoice matching.
  for (const receipt of c.s.receipts.filter(r => r.status === 'posted' && c.s.bookJobs.some(j => j.key === `bill:${r.id}` && j.attempted))) {
    const po = c.s.purchaseOrders.find(p => p.id === receipt.poId)!;
    const supplier = c.s.parties.find(p => p.id === po.supplierId)!;
    add(`bill:${receipt.id}`,'bill',receipt,'receipt',ref('BILL',receipt.id),() => {
      if (receipt.currency !== 'USD') throw new Error('This receipt has no reviewed USD valuation. Review the receipt cost first.');
      const lines = receipt.lines.map((l:any) => ({itemId:l.itemId,description:`${c.s.items.find(i=>i.id===l.itemId)?.sku} · received ${l.quantity} · ${receipt.supplierReference}`,quantity:l.quantity,amount:dollars(l.landedTotal ?? l.costTotal),account:connection.inventoryAccountId}));
      return {key:`bill:${receipt.id}`,kind:'bill',date:receipt.createdAt.slice(0,10),reference:ref('BILL',receipt.id),party:{id:supplier.id,name:supplier.name,kind:'supplier'},lines,total:dollars(money(lines.reduce((n:bigint,l:any)=>n+amount(l.amount),0n))),attachment:{name:`${ref('BILL',receipt.id)}-receipt.txt`,content:JSON.stringify({purchaseOrder:po.reference,supplierReference:receipt.supplierReference,receiptId:receipt.id,receivedAt:receipt.createdAt,lines:receipt.lines},null,2)}};
    });
  }
  planSupplierBills(c, connection, add, dollars);
  // Freight and duty enter Pantry's inventory from the account their carrier and
  // customs bills are entered in, so Pantry's stock value matches Pier's landed cost.
  for (const receipt of c.s.receipts.filter(r => r.status === 'posted' && r.currency === 'USD' && r.landedCost && !r.replacementFor)) {
    const extra = receipt.lines.reduce((n: bigint, l: any) => n + amount(l.freight ?? '0') + amount(l.duty ?? '0') + amount(l.insurance ?? '0') + amount(l.otherLandedCost ?? '0'), 0n);
    if (!extra) continue;
    add(`landed:${receipt.id}`,'journal',receipt,'receipt',ref('LAND',receipt.id),() => {
      if (!connection.landedCostAccountId) throw new Error('This receipt carries freight or duty. Choose the Freight and duty account in Books settings so Pier can move it into inventory.');
      const total = dollars(money(extra));
      return {key:`landed:${receipt.id}`,kind:'journal',date:receipt.createdAt.slice(0,10),reference:ref('LAND',receipt.id),total,lines:[{description:`Freight and duty on receipt ${receipt.supplierReference}`,quantity:'1',amount:total,account:connection.inventoryAccountId,debit:total},{description:'Freight and duty moved into inventory',quantity:'1',amount:total,account:connection.landedCostAccountId,credit:total}]};
    });
  }

  for (const receipt of c.s.receipts) for (const bill of receipt.lateBills ?? []) {
    const supplier = c.s.parties.find(p => p.id === bill.supplierId)!;
    add(`late-bill:${bill.id}`, 'bill', receipt, 'receipt', ref('LATEBILL', bill.id), () => {
      if (!connection.landedCostAccountId) throw new Error('Choose the Freight and duty account in Books settings before posting a late bill.');
      const total = dollars(bill.total);
      return { key: `late-bill:${bill.id}`, kind: 'bill', date: bill.createdAt.slice(0, 10), reference: ref('LATEBILL', bill.id), party: { id: supplier.id, name: supplier.name, kind: 'supplier' }, total,
        lines: [{ description: `Late landed cost ${bill.reference}`, quantity: '1', amount: total, account: connection.landedCostAccountId }],
        attachment: { name: `${ref('LATEBILL', bill.id)}.txt`, content: JSON.stringify({ receiptId: receipt.id, ...bill }, null, 2) } };
    });
    add(`late-cost:${bill.id}`, 'journal', receipt, 'receipt', ref('LATECOST', bill.id), () => {
      if (!connection.landedCostAccountId) throw new Error('Choose the Freight and duty account in Books settings before posting a late allocation.');
      // A bill approved before the books were connected is already inside every
      // cost this plan posts, so the whole amount enters inventory once.
      const impacts = bill.beforeBooks ? { inventory: bill.total, cogs: '0' } : bill.impacts;
      const lines = [['inventory', connection.inventoryAccountId], ['cogs', connection.cogsAccountId]].flatMap(([key, account]) => {
        const n = amount(impacts[key]);
        if (!n) return [];
        const total = dollars(money(n < 0n ? -n : n));
        return [{ description: `Late ${key}: ${bill.reference}`, quantity: '1', amount: total, account, ...(n < 0n ? { credit: total } : { debit: total }) }];
      });
      for (const impact of bill.expenseImpacts ?? []) {
        const n = amount(impact.amount), total = dollars(money(n < 0n ? -n : n));
        lines.push({ description: `Late removed-stock cost: ${bill.reference}`, quantity: '1', amount: total, account: impact.accountId, ...(n < 0n ? { credit: total } : { debit: total }) });
      }
      const total = dollars(bill.total);
      lines.push({ description: 'Late freight and duty capitalized', quantity: '1', amount: total, account: connection.landedCostAccountId, credit: total });
      return { key: `late-cost:${bill.id}`, kind: 'journal', date: bill.createdAt.slice(0, 10), reference: ref('LATECOST', bill.id), total, lines };
    });
  }
  const ledger = valuationLedger(c.s,c.now);
  for (const shipment of c.s.shipments) {
    const order = c.s.orders.find(o => o.id === shipment.orderId)!;
    if (enteredFromStall(c.s, connection, order, shipment.id)) leave(`invoice:${shipment.id}`, 'invoice', shipment, 'order', ref('INV', shipment.id), 'Left to Stall’s sales export. Check the sale and each refund in Pantry.', 'stall');
    else if (nothingPaid(c, order, shipment)) leave(`invoice:${shipment.id}`, 'invoice', shipment, 'order', ref('INV', shipment.id), 'Nothing was paid for these goods.');
    else if (!writtenInPier(c, order) || parcelInvoiceSent(c, connection, shipment.id)) add(`invoice:${shipment.id}`, 'invoice', shipment, 'order', ref('INV', shipment.id), () => shipmentInvoice(c, connection, order, shipment));
    add(`cogs:${shipment.id}`,'journal',shipment,'order',ref('COGS',shipment.id),() => {
      const layers = [...new Set<string>(shipment.lines.flatMap((l:any)=>(l.components ?? [{ itemId:l.itemId }]).map((part:any)=>part.itemId)))].flatMap(itemId => ledger.consumed.get(`${shipment.id}:${itemId}`) ?? []);
      if (!layers.length || layers.some(l=>l.value===null)) throw new Error('This shipment contains stock without a reviewed USD cost. Resolve the stock valuation before posting cost of goods.');
      const total=dollars(money(layers.reduce((n,l)=>n+l.value!,0n)));
      if (!amount(total)) throw new Error('A zero-cost shipment needs an accountant decision before posting cost of goods.');
      return {key:`cogs:${shipment.id}`,kind:'journal',date:shipment.createdAt.slice(0,10),reference:ref('COGS',shipment.id),total,lines:[{description:'Cost of goods shipped',quantity:'1',amount:total,account:connection.cogsAccountId,debit:total},{description:'Inventory shipped',quantity:'1',amount:total,account:connection.inventoryAccountId,credit:total}]};
    });
  }
  planNativeInvoices(c, connection, planner);
  planReturnBooks(c, connection, planner);
  planShopRefunds(c, connection, planner);
  planMissingInvoices(c, connection, planner);
  planner.sweep(['invoice:', 'credit:', 'native-', 'unbilled:', 'uncredited:', 'failed:']);
  planSupplierReturns(c, connection, add, dollars);
  const frontier = c.s.movements.at(-1)?.sequence;
  const costRevision = c.s.receipts.reduce((n, r) => n + (r.lateBills?.length ?? 0), 0);
  const valuationKey = `${frontier}${costRevision ? `-cost-${costRevision}` : ''}`;
  if (frontier) {
    const source={id:`valuation-${frontier}`,version:1};
    add(`valuation:${valuationKey}`,'valuation',source,'valuation',`PIER-VALUE-${valuationKey}`,() => {
      const layers=ledger.positions.flatMap(p=>p.layers).filter(l=>l.quantity>0n);
      if(layers.some(l=>l.value===null)) throw new Error('Some stock has no reviewed USD cost. Resolve that valuation before sending the inventory-value evidence.');
      const value=money(layers.reduce((n,l)=>n+l.value!,0n));
      return {key:`valuation:${valuationKey}`,kind:'item',date:c.now.slice(0,10),reference:`PIER-VALUE-${valuationKey}`,total:dollars(value),lines:[],attachment:{name:`PIER-VALUE-${frontier}.txt`,content:JSON.stringify({asOf:c.now,movementFrontier:frontier,method:ledger.method,inventoryValueUSD:value,positions:ledger.positions.map(p=>({...p,layers:p.layers.map(l=>({...l,quantity:l.quantity.toString(),value:l.value===null?null:money(l.value)}))}))},null,2)}};
    });
  }
}
