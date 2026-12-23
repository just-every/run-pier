import { sha256 } from '../../import-kit';
import type { BookDocument, BooksAdapterConfig } from './types';
export class PantryRefusal extends Error {
  safeCreationRefusal=false;
  /** Set when Pantry already holds this sale from another record, so Pier sent nothing. */
  enteredBy?: string;
  /** Set when somebody has to decide first. The job then keeps no document, so an earlier Pier cannot send it either. */
  withheld=false;
  readback?: { paid?: string; open?: string };
  constructor(message:string,public status:number,readonly fix?:string){super(message);}
}
export const PANTRY_CREDENTIAL=/^pantry_integration_[A-Za-z0-9_-]+$/;
/** Pantry's scoped integration API: a revocable bearer credential, never a person's session. */
export function pantryClient(config: BooksAdapterConfig) {
  const origin=new URL(config.baseUrl).origin;
  /** True once Pantry holds something this client created, other than the contact. */
  let sent=false;
  const request=async(path:string,body?:unknown,idempotencyKey?:string) => {
    const response=await (config.fetch ?? fetch)(origin+'/api/pantry/integration/v1/'+path,{method:body===undefined?'GET':'POST',redirect:'manual',headers:{authorization:`Bearer ${config.credentials.integrationToken}`,origin,'content-type':'application/json',...(idempotencyKey?{'idempotency-key':idempotencyKey}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
    const value:any=await response.json().catch(()=>({}));
    if(response.status===429) throw Object.assign(new PantryRefusal('Pantry takes a limited number of requests a minute. Pier goes on with the rest on its next sync.',429),{safeCreationRefusal:!sent});
    if(!response.ok) throw new PantryRefusal(`Pantry refused this request (HTTP ${response.status}). Check its business setup and permissions.`,response.status);
    if(body!==undefined&&path!=='contacts')sent=true;
    return value;
  };
  const post=async(path:string,body:unknown,doc:BookDocument,operation:string)=>{
    // Bound the key independently of source-key length; each source operation
    // keeps the same identity after response loss, reconnect or restore.
    const key=`pier:${sha256(doc.key)}:${operation}`;
    try{return await request(path,body,key);}catch(error){
      if(error instanceof PantryRefusal&&error.status===409)error.message=`Pantry refused this entry dated ${doc.date} (HTTP 409). Its month may be locked there, or the entry conflicts with one Pantry already has.`;
      if(error instanceof PantryRefusal&&error.status!==429&&['contacts','invoices','bills','journals','documents','vendor-credits'].includes(path))error.safeCreationRefusal=true;
      throw error;
    }
  };
  const matching=(rows:any[],predicate:(r:any)=>boolean) => {
    const matches=rows.filter(predicate);
    if(matches.length>1) throw new PantryRefusal('More than one Pantry record has this Pier reference. Review the duplicates in Pantry before continuing.',409);
    return matches[0]??null;
  };
  const attachment=async(doc:BookDocument,linkedId?:string) => {
    if(!doc.attachment) return null;
    const rows=(await request('documents?name='+encodeURIComponent(doc.attachment.name))).documents;
    const found=matching(rows,r=>r.name===doc.attachment!.name);
    if(found && found.sha256!==sha256(doc.attachment.content)) throw new PantryRefusal('The evidence bytes with this Pier reference differ in Pantry. Review the retained source and attached document.',409);
    if(found && linkedId && found.linked_id!==linkedId && found.duplicate_of && !found.duplicate_decision) throw new PantryRefusal('Pantry flagged this evidence as a possible duplicate. In Pantry Documents, review the original invoice and receipt-state evidence and choose Keep both if they are distinct, then sync again.',409);
    if(found && linkedId && found.linked_id!==linkedId) throw new PantryRefusal('The evidence with this Pier reference is linked to a different Pantry bill. Review its document link before continuing.',409);
    return found;
  };
  const upload=async(doc:BookDocument,linkedId?:string) => {
    const old=await attachment(doc,linkedId); if(old)return old;
    const bytes=new TextEncoder().encode(doc.attachment!.content);
    return post('documents',{name:doc.attachment!.name,mediaType:'text/plain',base64:btoa(String.fromCharCode(...bytes)),linkedKind:linkedId?'bill':'none',...(linkedId?{linkedId}:{}),note:`Pier source ${doc.key}. Goods receipt evidence; payment remains separate.`},doc,'evidence:'+sha256(doc.attachment!.name).slice(0,16));
  };
  const contact=async(doc:BookDocument) => {
    const {id,name,email}=doc.party!,kind=doc.party!.kind==='supplier'?'vendor':'customer';
    // Pantry keeps its own terms and any billing email it already has; Pier only fills in a missing address.
    const known=email&&matching((await request('contacts?'+new URLSearchParams({kind,name}))).contacts,r=>r.kind===kind&&r.name===name);
    const body={externalId:id,kind,name,...(email&&!known?.email?{email}:{})};
    return post('contacts',body,doc,'contact:'+sha256(JSON.stringify(body)).slice(0,24));
  };
  const payments=async(kind:'bill'|'invoice',id:string) => {
    const rows:any[]=[],seen=new Set<string>();
    let cursor:string|null=null;
    do {
      const query:URLSearchParams=new URLSearchParams({[kind+'Id']:id,...(cursor?{cursor}:{})});
      const page=await request('payments?'+query);
      if(!Array.isArray(page.payments)||(page.nextCursor!==null&&typeof page.nextCursor!=='string'))throw new PantryRefusal('Pantry returned an incomplete payment page. Restore payment visibility before reconciling.',502);
      rows.push(...page.payments);
      cursor=page.nextCursor;
      if(cursor){
        if(seen.has(cursor))throw new PantryRefusal('Pantry repeated a payment cursor. Restore payment visibility before reconciling.',502);
        seen.add(cursor);
      }
    }while(cursor);
    return rows;
  };
  const journals=async(canRead:()=>boolean)=>{
    const rows:any[]=[],seen=new Set<string>();
    let cursor:string|null=null;
    do {
      if(!canRead())throw new PantryRefusal('Pantry journal readback did not finish in this sync. Sync again before accepting current ledger evidence.',502);
      const page=await request('journals?'+new URLSearchParams({limit:'100',...(cursor?{cursor}:{})}));
      if(!Array.isArray(page.entries)||(page.nextCursor!==null&&typeof page.nextCursor!=='string'))throw new PantryRefusal('Pantry returned an incomplete journal page. Restore journal visibility before reconciling.',502);
      rows.push(...page.entries);
      cursor=page.nextCursor;
      if(cursor){
        if(seen.has(cursor))throw new PantryRefusal('Pantry repeated a journal cursor. Restore journal visibility before reconciling.',502);
        seen.add(cursor);
      }
    }while(cursor);
    return rows;
  };
  return {request,post,matching,attachment,upload,contact,payments,journals};
}
