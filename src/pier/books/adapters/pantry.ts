import { sha256 } from '../../import-kit';
import { pantryClient, PantryRefusal } from './pantry-client';
import { shopPaymentCurrent, postShopPayment } from './pantry-payment';
import { postReceived, readReceived } from './pantry-received';
import { requireBookCurrency } from '../book-currency';
import type { BookDocument, BookResult, BooksAdapter, BooksAdapterConfig } from './types';
const cents=(value:string)=>BigInt(value.replace('.',''));
const dollars=(value:bigint)=>{
  const n=value<0n?-value:value;
  return `${value<0n?'-':''}${n/100n}.${String(n%100n).padStart(2,'0')}`;
};
const flag=(value:unknown)=>value===true||value===1;
export function createPantryAdapter(config:BooksAdapterConfig,journals?:()=>Promise<any[]>):BooksAdapter {
  const client=pantryClient(config);
  const lookup=async(path:string,collection:string,field:string,value:string) => {
    const rows=(await client.request(`${path}?${field}=${encodeURIComponent(value)}`))[collection];
    return client.matching(rows,r=>r[field]===value);
  };
  const invoice=(number:string)=>lookup('invoices','invoices','number',number);
  const paidOn=async(kind:'invoice'|'bill',id:string):Promise<bigint> => (await client.payments(kind,id)).filter(p=>!p.reversal_id).flatMap(p=>p.allocations)
    .filter(a=>a.target_id===id&&a.target_kind===kind).reduce((n:bigint,a:any)=>n+BigInt(a.amount_cents),0n);
  /** The sale of this shop order, when Stall's own export already stands in Pantry. */
  const fromExport=async(doc:BookDocument) => {
    const known=await invoice(doc.enteredAs!.number),memo=String(known?.memo??''),note=doc.enteredAs!.note!;
    return known?.status!=='void'&&(memo===note||memo.startsWith(note+' '));
  };
  const takenFromExport=() => Object.assign(new PantryRefusal('Pantry already holds this sale from Stall’s sales export.',409),{enteredBy:'stall'});
  const twoShops=(doc:BookDocument) => Object.assign(new PantryRefusal(`Two of your shops made a sale under the same place and number, and Pantry holds one of them as ${doc.enteredAs!.number}. Pier did not enter this one.`,409,'If it is this sale, choose Skip. If not, enter this sale in Pantry by hand under another number, then choose Skip.'),{safeCreationRefusal:true,withheld:true});
  const raw=async(doc:BookDocument) => {
    if(doc.vendorCreditForReference)return lookup('vendor-credits','vendorCredits',doc.remoteId?'id':'reference',doc.remoteId??doc.reference);
    if(doc.kind==='item')return client.attachment(doc);
    if(doc.kind==='journal')return journals?client.matching(await journals(),r=>doc.remoteId?r.id===doc.remoteId:r.memo===doc.reference):lookup('journals','entries',doc.remoteId?'id':'memo',doc.remoteId??doc.reference);
    const sales=['invoice','credit'].includes(doc.kind);
    return lookup(sales?'invoices':'bills',sales?'invoices':'bills',doc.remoteId?'id':sales?'number':'reference',doc.remoteId??doc.reference);
  };
  // Pier's receipt match decides readiness; Pantry records it natively on the bill.
  const wanted=(doc:BookDocument,open:bigint)=>{
    const received=doc.receiptState?.received??true;
    return {received,readyToPay:received&&(doc.receiptState?.readyToPay??true)&&open>0n};
  };
  const validate=(doc:BookDocument,r:any) => {
    const mismatch=()=>{throw new PantryRefusal('The Pantry record with this Pier reference has different amounts, accounts or lines. Review both records before continuing.',409);};
    if(doc.vendorCreditForReference){
      if(r.credit_date!==doc.date || r.vendor_name!==doc.party?.name || r.account_id!==doc.lines[0].account || BigInt(r.amount_cents)!==cents(doc.total))mismatch();
      return;
    }
    if(doc.kind==='item')return;
    if(doc.kind==='invoice'&&r.kind==='invoice'&&r.status==='void')throw new PantryRefusal(`Invoice ${doc.reference} was voided in Pantry. Pier does not enter this sale again.`,409,'If the sale is there under another number, or should not count, choose Skip. If it was voided by mistake, enter it in Pantry yourself, once, and choose Skip.');
    if((doc.kind==='journal'?r.entry_date:['invoice','credit'].includes(doc.kind)?r.issue_date:r.bill_date)!==doc.date || r.reversed_by_id) mismatch();
    if(doc.kind==='journal') {
      if(r.lines.length!==doc.lines.length)return mismatch();
      for(let i=0;i<doc.lines.length;i++){const l=doc.lines[i],rl=r.lines[i];if(rl.account_id!==l.account||BigInt(rl.debit_cents)!==cents(l.debit??'0.00')||BigInt(rl.credit_cents)!==cents(l.credit??'0.00'))mismatch();}
    } else {
      if(BigInt(r.total_cents)!==cents(doc.total)||r.lines.length!==doc.lines.length||r.status==='void'||(['invoice','credit'].includes(doc.kind)&&r.kind!==doc.kind))mismatch();
      for(let i=0;i<doc.lines.length;i++){const l=doc.lines[i],rl=r.lines[i];if(rl.account_id!==l.account||BigInt(rl.amount_cents)!==cents(l.amount)||rl.description!==l.description)mismatch();}
      if((['invoice','credit'].includes(doc.kind)?r.customer_name:r.vendor_name)!==doc.party?.name)mismatch();
    }
  };
  const result=async(doc:BookDocument,r:any):Promise<BookResult>=>{
    validate(doc,r);
    if(doc.vendorCreditForReference){
      const target=await lookup('bills','bills','reference',doc.vendorCreditForReference);
      const allocated=r.allocations.reduce((n:bigint,a:any)=>n+BigInt(a.amount_cents),0n);
      if(!target||r.vendor_id!==target.vendor_id||r.allocations.some((a:any)=>a.target_id!==target.id||a.target_kind!=='bill')||allocated!==cents(doc.total)||BigInt(r.unallocated_cents)!==0n)throw new PantryRefusal('The supplier credit is not fully allocated to its matched payable. Review it in Pantry.',409);
      return {id:r.id,status:'posted',allocated:dollars(allocated),unallocated:dollars(BigInt(r.unallocated_cents))};
    }
    if(doc.kind==='credit') {
      const target=await invoice(doc.creditForReference!);
      if(!target||target.kind!=='invoice'||r.credit_for!==target.id)throw new PantryRefusal('The return credit is linked to a different invoice. Review its dispatch reference in Pantry.',409);
      // Pantry before 0.3.36 let an invoice go whose credit was still unused: the sale is then taken off twice.
      if(target.status==='void'&&r.status==='issued'&&BigInt(r.open_cents)>0n)throw new PantryRefusal(`Invoice ${doc.creditForReference} is void in Pantry, but its credit ${doc.reference} still lowers your sales by ${dollars(BigInt(r.open_cents))}.`,409,
        `Compare the whole order with the shop first: any replacement sale, refunds, credits and tax. If this credit counts twice, issue one invoice in Pantry to the same customer for ${dollars(BigInt(r.open_cents))} with the same account and tax, name ${doc.creditForReference} and ${doc.reference} in it, and apply the credit to it. Move no money and enter the sale no second time. Then choose Sync now.`);
    }
    const balance=doc.kind==='invoice'||doc.kind==='bill'?{
      paid:dollars(await paidOn(doc.kind,r.id)),
      open:dollars(BigInt(r.open_cents)),
    }:{};
    let paymentCurrent: boolean | undefined;
    if(doc.payment) {
      try { paymentCurrent=await shopPaymentCurrent(client,doc,r); }
      catch(error) { if(error instanceof PantryRefusal) error.readback=balance; throw error; }
    }
    return {id:r.id,status:r.status??'posted',...balance,...(doc.kind==='bill'?await receiptResult(doc,r):{}),...(doc.payment?{paymentCurrent}:{})};
  };
  const receiptResult=async(doc:BookDocument,r:any)=>{
    const want=wanted(doc,BigInt(r.open_cents)),received=flag(r.received),readyToPay=flag(r.ready_to_pay);
    const evidence=!!await client.attachment(doc.receiptState?{...doc,attachment:doc.receiptState.attachment}:doc,r.id);
    return {evidenceCurrent:evidence&&received===want.received&&readyToPay===want.readyToPay,received,readyToPay};
  };
  return {
    async read(doc){
      if(doc.kind==='payment')return readReceived(client,doc);
      const r=await raw(doc);
      if(!r)return null;
      if(doc.enteredAs?.note&&!doc.enteredAs.shared&&await fromExport(doc)){
        // Void, or credited in full with no payment left on it: Pier's copy no longer counts.
        if(r.status==='void'||BigInt(r.open_cents)===0n&&await paidOn('invoice',r.id)===0n)throw takenFromExport();
        throw new PantryRefusal(`This shop sale stands in Pantry twice: as ${doc.reference} from Pier and as ${doc.enteredAs.number} from Stall’s sales export.`,409,
          `Keep one. To drop Pier’s, first look in Pantry for credits that name ${doc.reference}, used or not. Without any, reverse its payment and void it. With one, do not void it: reverse its payment, apply that credit to it and credit only what is still open. Then choose Sync now. If Stall’s export enters your sales, also choose that under Paid Stall sales in Books settings.`);
      }
      return result(doc,r);
    },
    async post(doc){
      if(doc.kind==='payment'){await requireBookCurrency(client,doc);return postReceived(client,doc);}
      if(doc.kind==='receipt')throw new PantryRefusal('Attach the goods receipt to its posted supplier bill. A receipt never records a payment.',400);
      if(doc.kind==='item'){const r=await client.upload(doc);return{id:r.id,status:'posted'};}
      let r=await raw(doc);
      if(r)validate(doc,r);
      if(doc.vendorCreditForReference){
        const target=await lookup('bills','bills','reference',doc.vendorCreditForReference);
        if(!target||target.status!=='posted'||target.vendor_name!==doc.party?.name)throw new PantryRefusal('Post the matched supplier payable in Pantry before its credit.',409);
        if(!r){
          if(BigInt(target.open_cents)<cents(doc.total)){
            const refusal=new PantryRefusal('The matched payable has insufficient open balance. Review the supplier credit with your accountant.',409);
            refusal.safeCreationRefusal=true;
            throw refusal;
          }
          r=await client.post('vendor-credits',{vendorId:target.vendor_id,reference:doc.reference,date:doc.date,amount:doc.total,accountId:doc.lines[0].account,allocations:[{targetId:target.id,amount:doc.total}]},doc,'vendor-credit');
        }
        return result(doc,r);
      }
      if(doc.kind==='invoice'||doc.kind==='credit'){
        let target:any;
        if(doc.kind==='credit') {
          target=await invoice(doc.creditForReference!);
          if(!target||target.kind!=='invoice'||target.status!=='issued'){
            // Refused before anything was sent: the credit can be created later without doubt.
            const waiting=target?.status==='void'?new PantryRefusal(`Invoice ${doc.creditForReference} was voided in Pantry, so Pier enters no credit on it.`,409,'Compare the whole order with the shop: what stands in Pantry for it, less what was paid back. Correct only the difference, once, and choose Skip.')
              :new PantryRefusal('The original dispatch invoice is not posted in Pantry yet. Pier posts the credit once that invoice is posted.',409);
            waiting.safeCreationRefusal=!r;throw waiting;
          }
          if(r&&r.credit_for!==target.id)throw new PantryRefusal('The return credit is linked to a different invoice. Review it in Pantry.',409);
        }
        if(!r&&doc.enteredAs?.note){if(await fromExport(doc))throw doc.enteredAs.shared?twoShops(doc):takenFromExport();}
        else if(!r&&doc.enteredAs){
          const known=await invoice(doc.enteredAs.number);
          if(known?.kind==='invoice'&&known.status!=='void'&&BigInt(known.total_cents)===cents(doc.total)){
            const byHand=new PantryRefusal(`Pantry already has an invoice ${doc.enteredAs.number} for this amount, made out to ${known.customer_name}, so Pier did not enter it again.`,409,'If it is the same sale, choose Skip. If not, enter this invoice in Pantry by hand under another number, then choose Skip.');
            throw Object.assign(byHand,{safeCreationRefusal:true,withheld:true});
          }
        }
        if(!r||doc.payment)await requireBookCurrency(client,doc);
        if(!r){const party=await client.contact(doc);r=await client.post('invoices',{kind:doc.kind,...(target?{creditFor:target.id}:{}),customerId:party.id,number:doc.reference,issueDate:doc.date,...(doc.dueDate?{dueDate:doc.dueDate}:{}),memo:doc.note??doc.key,post:true,lines:doc.lines.map(l=>({description:l.description,quantity:l.quantity,rate:l.unitPrice,accountId:l.account,taxCode:config.credentials.taxCode}))},doc,'invoice');}
        validate(doc,r);
        if(r.status!=='issued')throw new PantryRefusal('Issue the existing invoice in Pantry, then sync again. Pier will not create a replacement for its draft.',409);
        if(doc.payment){await postShopPayment(client,doc,r);r=await raw(doc);}
      } else if(doc.kind==='bill'){
        if(!r){const party=await client.contact(doc);r=await client.post('bills',{vendorId:party.id,reference:doc.reference,billDate:doc.date,memo:doc.key,post:true,lines:doc.lines.map(l=>({description:l.description,accountId:l.account,amount:l.amount}))},doc,'bill');}
        validate(doc,r);
        if(r.status!=='posted')throw new PantryRefusal('Post the existing bill in Pantry, then sync again. Pier will not create a replacement for its draft.',409);
        await client.upload(doc,r.id);
        if(doc.receiptState)await client.upload({...doc,attachment:doc.receiptState.attachment},r.id);
        // Receipt and payment readiness are native Pantry bill states; they record no payment.
        const want=wanted(doc,BigInt(r.open_cents)),state=doc.receiptState?.attachment.name??'receipt';
        if(flag(r.received)!==want.received||flag(r.ready_to_pay)!==want.readyToPay) {
          if(typeof r.revision!=='string'||!r.revision)throw new PantryRefusal('Pantry returned no current bill revision. Check the bill before changing its receipt readiness.',502);
          // A later reversal can need the same readiness again. Its current bill
          // revision makes that a new transition, while response-loss replay stays stable.
          r=await client.post(`bills/${encodeURIComponent(r.id)}/readiness`,want,doc,'readiness:'+sha256(`${state}:${r.revision}:${want.received}:${want.readyToPay}`).slice(0,24));
        }
      } else if(doc.kind==='journal'){
        if(!r)r=await client.post('journals',{date:doc.date,memo:doc.reference,post:true,lines:doc.lines.map(l=>({accountId:l.account,...(l.debit?{debit:l.debit}:{credit:l.credit}),memo:l.description}))},doc,'journal');
        if(r.status!=='posted')throw new PantryRefusal('Post the existing journal in Pantry, then sync again. Pier will not create a replacement for its draft.',409);
      }
      return result(doc,r);
    },
  };
}
