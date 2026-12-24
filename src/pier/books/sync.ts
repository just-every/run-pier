import type { Bindings } from '../../auth.server';
import { withReceiptState } from './receipt-state';
import { execute } from '../api';
import { activeAutomationActors, load } from '../storage';
import { credentials } from '../channels/secrets';
import { createPantryAdapter } from './adapters/pantry';
import { withdrawnOutcome } from './adapters/pantry-received';
import { bookDocument } from './jobs';
import { stallSaleInBooks } from './stall-sales';
import { readBookCurrency } from './book-currency';
import { pantryClient, PantryRefusal, PANTRY_CREDENTIAL } from './adapters/pantry-client';

const BROKEN='Pantry no longer accepts Pier\'s credential: it was revoked or replaced in Pantry. Nothing more is sent until you reconnect. In Pantry open People & settings → Integration credentials, create a new credential for Pier, then choose Reconnect Pantry here and paste it.';
// No readable credential is held: a restored backup never carries one, and nothing was revoked.
const MISSING='Pier holds no Pantry credential. A restored backup never carries one, so this is expected after a restore. In Pantry open People & settings → Integration credentials, create a new credential for Pier, then choose Reconnect Pantry here and paste it.';
import type { BookDocument } from './adapters/types';
import { valuationLedger } from '../valuation-ledger';
import { amount, money } from '../money';
import { withShopPayment, reconciliationDate } from './shop-payment';
import { withPartyEmail } from './party-email';
import { providerOperation, type ProviderAudit } from '../provider-audit';
import type { Row, State } from '../model';
import { movementFrontier } from '../model';

// A sync after a command runs under waitUntil, which Cloudflare ends about 30 s
// after the response. Work stops well inside that, and the lease outlives the
// work only briefly, so a cut-off run never blocks the next sync for long.
const BUDGET=20000,LEASE=60000;
// Pantry answers 120 requests a minute. Reading settled documents again stops
// here, so the next sync within the minute can still send a new one.
const REREADS=60;
/** Serialize dispatch, persist intent before sending, and never repeat an unknown create. */
export async function syncBooks(env:Bindings){
  const token=crypto.randomUUID(),start=Date.now();
  const lease=await env.DB.prepare('INSERT INTO pier_book_locks(id,token,expires_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE expires_at<?').bind(token,start+LEASE,start).run();
  if(!lease.meta.changes)return {busy:true};
  let processed=0, connectionProblem:string|null=null;
  try{
    const initial=await load(env.DB),connection=initial.bookConnections.find(r=>r.enabled);
    if(!connection||(await activeAutomationActors(env.DB))[connection.approvedBy]!=='owner')return {processed};
    const op=await env.DB.prepare('SELECT version,display_name FROM oa_operators WHERE id=?').bind(connection.approvedBy).first<any>();
    const actor={id:connection.approvedBy,role:'owner',name:op.display_name,operatorVersion:op.version,sessionId:'books-policy'};
    const policy={collection:'bookConnections' as const,id:connection.id,version:connection.version};
    const record=(type:string,payload:object)=>execute(env,actor,`book-${crypto.randomUUID()}`,type,payload,undefined,policy);
    let secret:Record<string,string>;
    try {
      secret=await credentials(env,'books:pantry');
      if(!PANTRY_CREDENTIAL.test(secret.integrationToken??''))throw new Error('Reconnect Pantry');
    } catch {
      await record('book.plan',{});
      await record('book.reconcile',{actual:null,expected:null,movementSequence:movementFrontier(initial),problem:'Reconnect Pantry with a Pantry integration credential. Restored backups never carry connection credentials.'});
      await record('book.checked',{problem:MISSING});
      return {processed};
    }
    const audit=(state:State,job:Row|undefined,operation:string,direction:ProviderAudit['direction'],requestId?:string):ProviderAudit=>{
      // The plan of this run may have changed the row, never its version. Every other change ends this run.
      const sources:ProviderAudit['sources']=[{collection:'bookConnections',row:state.bookConnections.find(row=>row.id===connection.id)??connection}];
      if(job){
        sources.push({collection:'bookJobs',row:job});
        for(const collection of ['items','orders','receipts','returns','supplierBills','invoices','invoiceCredits','invoicePayments'] as const){
          const source=state[collection].find(row=>row.id===job.sourceId);
          if(source)sources.push({collection,row:source});
          if(collection==='supplierBills'&&source){
            for(const receipt of state.receipts.filter(row=>row.poId===source.poId))sources.push({collection:'receipts',row:receipt});
          }
        }
      }
      return {actor,policy,commandId:`book-${crypto.randomUUID()}`,connectorId:connection.id,operation,direction,state,sources,
        itemIds:job?[...(job.sourceKind==='item'?[job.sourceId]:[]),...(job.document?.lines??[]).map((line:Row)=>line.itemId).filter(Boolean)]:state.items.map(row=>row.id),
        documentIds:job?[job.id,job.sourceId].filter(Boolean):[],externalIds:job?.remoteId?[job.remoteId]:[],requestId:requestId??(job&&bookDocument(job)?.key)};
    };
    // The adapter may make several effects per document. Admit each actual
    // request as well as retaining the final verified document outcome.
    let requests=0;
    // Documents that may have reached Pantry. A contact alone books nothing, and a request over the limit was not taken.
    let writes=0;
    const transport=(state:State,job?:Row):typeof fetch=>async(input,init)=>{
      requests++;
      const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
      const method=(init?.method??'GET').toUpperCase(),resource=url.pathname.split('/').filter(Boolean)[4];
      const kind=['contacts','invoices','bills','journals','documents','payments','reports'].includes(resource)?resource:'record';
      const key=new Headers(init?.headers).get('idempotency-key')??undefined;
      return providerOperation(env.DB,audit(state,job,`book.request.${kind}`,method==='GET'?'inbound':'outbound',key),async()=>{
        const write=method!=='GET'&&kind!=='contacts';
        if(write)writes++;
        const response=await fetch(input,init);
        if(write&&response.status===429)writes--;
        return response;
      },response=>({
        outcome:response.ok?'accepted':response.status>=400&&response.status<500?'refused':'uncertain',
      }));
    };
    // Without an answer the last known currency plans, and nothing is sent before Pantry says it.
    const bookCurrency=await readBookCurrency(pantryClient({baseUrl:connection.baseUrl,credentials:secret,fetch:transport(initial)})).catch(()=>undefined);
    await record('book.plan',bookCurrency===undefined?{}:{bookCurrency});
    // Stored rows with the same creation time have no insertion order. Credits
    // depend on their invoice or payable, which must be admitted first.
    // A payment comes last, once its invoice shows what the credits left open.
    const rank=(job:Row)=>['credit','payment'].indexOf(job.kind);
    const settled=(job:Row)=>['posted','reconciled'].includes(job.status),checked=(a:Row,b:Row)=>String(a.checkedAt??'').localeCompare(String(b.checkedAt??''));
    const jobs=(await load(env.DB)).bookJobs.filter(j=>j.status!=='skipped'&&bookDocument(j));
    // Pantry answers a limited number of requests a minute. What it does not hold yet goes first. Settled documents
    // are read again afterwards, the longest unread first: a reversal invalidates closure.
    const inReview=(job:Row)=>job.status==='review'&&job.attempted&&job.remoteId;
    const waiting=jobs.filter(j=>!settled(j)&&!inReview(j)).sort((a,b)=>rank(a)-rank(b)||checked(a,b));
    const known=jobs.filter(j=>inReview(j)||settled(j)&&(['invoice','bill','journal'].includes(j.kind)||j.kind==='credit'&&!j.document?.vendorCreditForReference)).sort(checked);
    let full=false;
    // Share a complete, current journal readback across jobs. One request per
    // posted journal on every command would exhaust Pantry's integration budget.
    let journalReadback:Promise<any[]>|undefined;
    const visit=async(list:Row[],limit=Infinity)=>{for(const snapshot of list){
      if(connectionProblem||full||requests>=limit||Date.now()-start>BUDGET)break;
      const state=await load(env.DB),current=state.bookConnections.find(c=>c.id===connection.id),job=state.bookJobs.find(j=>j.id===snapshot.id)!;
      if(!current?.enabled||current.version!==connection.version)break;
      // The shop corrected this sale since the plan was made. The next sync enters the new amount.
      if(!bookDocument(job))continue;
      let doc={...bookDocument(job),...(job.remoteId?{remoteId:job.remoteId}:{})} as BookDocument;
      if(job.sourceKind==='supplierBill')doc=withReceiptState(state,job.sourceId,doc);
      // Also for a sale sent before Pier kept this name: a double from that time is found too.
      const shopOrder=job.kind==='invoice'&&job.sourceKind==='order'&&state.orders.find(o=>o.id===job.sourceId);
      if(shopOrder)Object.assign(doc,stallSaleInBooks(state,shopOrder));
      let creating=false;
      const written=writes;
      try{
        doc=withPartyEmail(state,withShopPayment(state,job.sourceId,current,doc));
        const config={baseUrl:connection.baseUrl,credentials:secret,fetch:transport(state,job)};
        const remote=createPantryAdapter(config,()=>journalReadback??=pantryClient(config).journals(()=>Date.now()-start<BUDGET));
        let result=await providerOperation(env.DB,audit(state,job,'book.read','inbound'),()=>remote.read(doc),value=>({externalIds:[value?.id]}));
        if(doc.withdrawn){await record('book.record',{jobId:job.id,result:withdrawnOutcome(result)});continue;}
        // The owner's Check Pantry re-sends a request Pantry has no record of, under
        // its original idempotency keys, so a request that did arrive is never doubled.
        if(!result&&job.attempted&&!job.resend){
          await record('book.record',{jobId:job.id,result:{status:'uncertain',reason:'Pantry has not returned a matching record for a request already sent. Choose Check Pantry: Pier looks again and, if Pantry still has no record, re-sends the same request, which Pantry recognises if it already arrived.',fix:'Choose Check Pantry. Pier re-sends with the original request keys and never creates a second document.'}});continue;
        }
        if(!result||['draft','approved'].includes(result.status)||(job.kind==='bill'&&!(result.evidenceCurrent??result.received))||(doc.payment&&!result.paymentCurrent)){
          // A known remote ID resumes state transitions, never creates another financial document.
          if(result)doc.remoteId=result.id;
          const begun=await record('book.begin',{jobId:job.id});creating=true;
          const postingState={...state,version:begun.version},postingJob=begun.result as Row;
          const posting=createPantryAdapter({baseUrl:connection.baseUrl,credentials:secret,fetch:transport(postingState,postingJob)});
          result=await providerOperation(env.DB,audit(postingState,postingJob,'book.post','outbound'),()=>posting.post(doc),value=>({
            outcome:['issued','posted','attached'].includes(value.status)?'accepted':'uncertain',externalIds:[value.id],
          }));
        }
        const posted=['issued','posted','attached'].includes(result.status);
        const closed=['invoice','bill'].includes(job.kind)&&(result.open!==undefined?amount(result.open)===0n:result.paid!==undefined&&amount(result.paid)===amount(doc.total));
        await record('book.record',{jobId:job.id,result:{remoteId:result.id,status:closed?'reconciled':posted?'posted':'review',paid:result.paid??null,open:result.open??null,received:result.received??false,readyToPay:result.readyToPay??false,allocated:result.allocated??null,unallocated:result.unallocated??null,reason:posted?'':result.status==='reversed'?'This payment was reversed in Pantry. Pier does not enter it again.':'Pantry has not posted this document. Review its current approval state.',fix:'Open the matching record in Pantry, resolve its review, then check again.'}});processed++;
      }catch(error){
        if(error instanceof PantryRefusal&&error.enteredBy){
          await record('book.record',{jobId:job.id,result:{attempted:false,document:null,total:null,status:'skipped',reason:'',fix:'',resolution:error.message,enteredBy:error.enteredBy}});continue;
        }
        full=error instanceof PantryRefusal&&error.status===429;
        const refused=error instanceof PantryRefusal&&error.status>=400&&error.status<500;
        // Nothing left Pier for this document: the limit was reached, a lookup got no answer, or its source changed
        // just now. It simply waits for the next sync. One that may have been sent is looked up first.
        if(creating&&(full||!refused)&&writes===written&&!doc.remoteId&&!job.attempted){await record('book.record',{jobId:job.id,result:{attempted:false,status:'pending',reason:'',fix:''}});continue;}
        if(full)break;
        // Only a refusal of the first thing sent leaves nothing behind. A bill whose evidence was refused afterwards stands in Pantry.
        if(error instanceof PantryRefusal&&error.status===401)connectionProblem=BROKEN;
        if(error instanceof PantryRefusal&&error.status===403)connectionProblem=`Pantry refused part of Pier's work: ${error.message}. In Pantry, create a new integration credential for Pier with every permission listed in Books settings, then reconnect here.`;
        await record('book.record',{jobId:job.id,result:{...(error instanceof PantryRefusal?error.readback:{}),status:refused||(!creating&&!job.attempted)?'review':'uncertain',...(refused&&error.safeCreationRefusal&&creating&&writes-written<=1&&!doc.remoteId&&!job.attempted?{attempted:false,...(error.withheld?{document:null}:{})}:{}),reason:refused?error.message:'Pantry did not confirm the request. The connection may have stopped after it saved. Pier will check for the source reference before any further write.',fix:refused?error.fix??'Resolve this in Pantry or reconnect with a new integration credential, then retry.':'Check Pantry for the source reference, then check again. An uncertain create will never be repeated automatically.'}});
      }
      // A revoked or under-permitted credential refuses every job alike; the next turn stops rather than marking each one.
    }};
    await visit(waiting);
    await visit(known,REREADS);
    const state=await load(env.DB),movementSequence=movementFrontier(state),ledger=valuationLedger(state,new Date().toISOString());
    const layers=ledger.positions.flatMap(p=>p.layers).filter(l=>l.quantity>0n);
    const expected=layers.some(l=>l.value===null)?null:money(layers.reduce((n,l)=>n+l.value!,0n));
    try {
      const through=reconciliationDate(state,new Date().toISOString().slice(0,10));
      const tb=await pantryClient({baseUrl:connection.baseUrl,credentials:await credentials(env,'books:pantry'),fetch:transport(state)}).request('reports/trial-balance?to='+through);
      const actual=money(BigInt(tb.rows.find((r:any)=>r.id===connection.inventoryAccountId)?.net??0)*10000000000n);
      await record('book.reconcile',{actual,expected,through,movementSequence});
    } catch (error) { if(error instanceof PantryRefusal&&error.status===429){await record('book.reconcile',{actual:null,expected,movementSequence,problem:'Pantry takes a limited number of requests a minute, so Pier has not compared the inventory value yet. It does so on a later sync.'});}else{connectionProblem??=error instanceof PantryRefusal&&error.status===401?BROKEN:`Pier could not reach Pantry at ${connection.baseUrl}. Check that Pantry is running at that address, then choose Sync now.`; await record('book.reconcile',{actual:null,expected,movementSequence,problem:'Pantry inventory value could not be checked. Restore the connection, then sync again.'}); }}
    await record('book.checked',{problem:connectionProblem});return {processed};
  }finally{await env.DB.prepare('DELETE FROM pier_book_locks WHERE id=1 AND token=?').bind(token).run();}
}
