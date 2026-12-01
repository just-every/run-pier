import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { installation } from './harness.mjs';

const segments = raw => raw.split('~').map(s => s.trim().split('*')).filter(s => s[0]);
function validate(raw, kind) {
  const s = segments(raw), st = s.findIndex(r => r[0] === 'ST'), se = s.findIndex(r => r[0] === 'SE');
  assert.equal(s[st][1], kind);
  assert.equal(Number(s[se][1]), se - st + 1);
  assert.equal(s[se][2], s[st][2]);
  assert.equal(s.at(-1)[2], s[0][13]);
  assert.equal(s.at(-2)[2], s[1][6]);
  assert.equal(s[0].join('*').length, 105);
  return s;
}
const ssccDigit = value => {
  let sum = 0;
  [...value.slice(0,17)].reverse().forEach((n,i) => sum += Number(n) * (i % 2 ? 1 : 3));
  return String((10-sum%10)%10);
};

test('retailer 850 through line decisions, packed SSCC ASN and shipped invoice over the EDI edge', async t => {
  await verifyBridgeDelivery(t);
  await verifyExternalSends(t);
});

async function verifyBridgeDelivery(t) {
  const traffic = [];
  let loseResponse = false;
  const h = await installation({ bindings: { EDI_BRIDGE_URL: 'https://edi-edge.example.test/documents', EDI_BRIDGE_TOKEN: 'synthetic-network-edge-token' }, outboundService: async request => {
    assert.equal(request.url, 'https://edi-edge.example.test/documents');
    const body = await request.json();
    assert.equal(request.headers.get('idempotency-key'), body.documentId);
    validate(body.x12, body.kind);
    traffic.push(body);
    if (loseResponse) throw new Error("Synthetic bridge response loss");
    const receipt = JSON.parse(await readFile('tests/fixtures/edi/bridge-accepted.json', 'utf8'));
    return Response.json({ ...receipt, documentId: body.documentId });
  } });
  t.after(() => h.close());
  const mug = await h.command('item.save', { sku:'MUG-BLUE', name:'Blue mug', unit:'each', barcode:'036000291452', packSize:'1' });
  const towel = await h.command('item.save', { sku:'TOWEL', name:'Tea towel', unit:'each', barcode:'4006381333931', packSize:'1' });
  const bin = await h.command('location.save', { name:'A-14', warehouse:'West', kind:'bin', barcode:'BIN-A14' });
  const customer = await h.command('party.save', { name:'Synthetic retailer DC 0593', kind:'customer' });
  const supplier = await h.command('party.save', { name:'Synthetic ceramics supplier', kind:'supplier' });
  let po = await h.command('po.draft', {supplierId:supplier.id,promiseDate:'2026-11-01',reason:'EDI stock',lines:[{itemId:mug.id,quantity:'20',price:'1'},{itemId:towel.id,quantity:'20',price:'0.5'}]});
  await h.command('po.approve',{poId:po.id,version:po.version});
  po = await h.command('po.commit',{poId:po.id,version:po.version});
  await h.command('receipt.create',{poId:po.id,supplierReference:'EDI-RECEIPT',lines:po.lines.map(l=>({poLineId:l.id,locationId:bin.id,quantity:'20',cost:'1'}))});
  await h.command('location.save',{name:'synthetic-pier-East',warehouse:'East',kind:'bin'});
  const partner = await h.command('edi.partner.save',{name:'Synthetic retailer',customerId:customer.id,warehouse:'East',senderId:'PIER',receiverId:'RETAILER',gs1Prefix:'0614141',ackMinutes:1440,asnBeforeArrivalMinutes:120,invoiceMinutes:1440,transport:'pending'});
  let route=await h.command('routing.save',{source:`edi:${partner.id}`,mode:'rules',shortage:'hold',zones:[{name:'Oregon DC',zipPrefixes:[],states:['OR'],countries:[],eligible:['West','East']}],defaultEligible:['East','West']});route=await h.command('routing.preview',{ruleId:route.id,version:route.version});await h.command('routing.activate',{ruleId:route.id,version:route.version});
  await h.command('edi.mapping.save',{partnerId:partner.id,buyerCode:'MUG-BLUE',upc:'036000291452',itemId:mug.id,unit:'EA',packQuantity:'1'});
  const x12 = await readFile('tests/fixtures/edi/850-synthetic.x12','utf8');
  await h.command('edi.receive',{partnerId:partner.id,x12:x12.replace('SE*','SE*999')},{error:'EDI_850'});
  let incoming = await h.command('edi.receive',{partnerId:partner.id,x12});
  assert.equal(incoming.status,'blocked');
  assert.ok(incoming.lines.some(l=>l.blocker && l.identifiers.some(i=>i.value==='TOWEL')));
  assert.equal((await h.state()).orders.length,0);
  assert.ok((await h.state()).edi.due.some(d=>d.kind==='855'&&d.status==='required'));
  assert.equal(traffic.length,1); // syntax acknowledgment sent despite unresolved business items
  const fa=validate(traffic[0].x12,'997');
  assert.deepEqual(fa.find(r=>r[0]==='AK1').slice(1),['PO',incoming.groupControl]);
  assert.deepEqual(fa.find(r=>r[0]==='AK5').slice(1),['A']);
  await h.command('edi.mapping.save',{partnerId:partner.id,buyerCode:'TOWEL',upc:'4006381333931',itemId:towel.id,unit:'EA',packQuantity:'1'});
  incoming = await h.command('edi.acknowledge',{ediOrderId:incoming.id,version:incoming.version,lines:incoming.lines.map((l,i)=>({lineId:l.id,decision:['accept','change','reject'][i],quantity:['4','2','0'][i],reason:i?'Retailer approved short / unavailable item':''}))});
  const ack = validate(incoming.x12,'855');
  assert.deepEqual(ack.filter(r=>r[0]==='ACK').map(r=>r.slice(1,4)),[['IA','4','EA'],['IQ','2','EA'],['IR','0','EA']]);
  await h.command('edi.send',{documentId:incoming.id,version:incoming.version});
  let state=await h.state(), ediOrder=state.ediOrders[0], order=state.orders[0];
  assert.equal(order.channel,'edi');assert.equal(order.channelReference,ediOrder.poNumber);
  assert.equal(order.warehouse,'West');assert.equal(order.routing.zone,'Oregon DC');assert.equal(order.routing.source,`edi:${partner.id}`);assert.equal(order.lines.length,2);
  assert.equal(order.lines[1].cancelled,'1');
  await h.command('edi.receive',{partnerId:partner.id,x12});
  assert.equal((await h.state()).orders.length,1);
  assert.equal(traffic.filter(d=>d.kind==='997').length,1);
  await h.command('edi.invoice.prepare',{ediOrderId:ediOrder.id,shipmentId:'absent'},{error:'NOT_FOUND'});
  const carrier=await h.command('carrier.save',{name:'Retailer routing',warehouse:'West',dock:'Dock A',cutoff:'23:59',timeZone:'America/Chicago'});
  await h.command('order.carrier',{orderId:order.id,carrierId:carrier.id});
  let wave=await h.command('wave.release',{carrierId:carrier.id,orderIds:[order.id]});
  for(const line of wave.lines) wave=await h.command('pick.scan',{waveId:wave.id,lineId:line.id,binCode:'BIN-A14',itemCode:line.itemId===mug.id?'036000291452':'4006381333931',quantity:line.quantity});
  let pack;
  for (const [code,count] of [['036000291452',4],['4006381333931',2]]) {
    if(pack) await h.command('pack.carton',{waveId:wave.id,orderId:order.id});
    for(let i=0;i<count;i++) pack=await h.command('pack.scan',{waveId:wave.id,orderId:order.id,code});
  }
  for(const carton of pack.cartons) pack=await h.command('pack.measure',{waveId:wave.id,orderId:order.id,carton:carton.number,weight:'3',length:'12',width:'10',height:'8'});
  pack=await h.command('pack.close',{waveId:wave.id,orderId:order.id});
  const asn=await h.command('edi.asn.prepare',{ediOrderId:ediOrder.id,packId:pack.id,pickupAt:new Date(Date.now()+3600000).toISOString(),arrivalAt:new Date(Date.now()+86400000).toISOString(),shipmentReference:'EDI-SHIP-1'});
  const sh=validate(asn.x12,'856');
  assert.deepEqual(sh.filter(r=>r[0]==='HL').map(r=>r[3]),['S','O','P','I','P','I']);
  assert.equal(sh.find(r=>r[0]==='PRF')[1],ediOrder.poNumber);
  assert.deepEqual(sh.filter(r=>r[0]==='SN1').map(r=>r.slice(2,4)),[['4','EA'],['2','EA']]);
  for(const carton of asn.cartons){
    assert.equal(carton.sscc[17],ssccDigit(carton.sscc));
    assert.ok(sh.some(r=>r[0]==='MAN'&&r[1]==='GM'&&r[2]==='00'+carton.sscc));
    const print=await h.command('edi.label.print',{documentId:asn.id,sscc:carton.sscc,reason:'Initial carton'});
    assert.match(print.svg,new RegExp(carton.sscc));assert.match(print.zpl,new RegExp('>800'+carton.sscc));
    const html=await h.request(`/api/pier/edi/labels/${asn.id}/${carton.sscc}`);assert.equal(html.status,200);assert.ok((await html.text()).includes(carton.sscc));
  }
  await h.command('edi.send',{documentId:asn.id,version:asn.version});
  const reprint=await h.command('edi.label.reprint',{documentId:asn.id,sscc:asn.cartons[0].sscc,reason:'Damaged label'});
  assert.equal(reprint.sscc,asn.cartons[0].sscc);
  assert.equal((await h.state()).ediDocuments.find(d=>d.id===asn.id).x12,asn.x12);
  pack=await h.command('pack.dispatch',{waveId:wave.id,orderId:order.id,shipmentReference:'EDI-SHIP-1'});
  const invoice=await h.command('edi.invoice.prepare',{ediOrderId:ediOrder.id,shipmentId:pack.shipmentId});
  const inv=validate(invoice.x12,'810');assert.equal(inv.find(r=>r[0]==='TDS')[1],'1200');
  assert.deepEqual(inv.filter(r=>r[0]==='IT1').map(r=>r.slice(2,5)),[['4','EA','2.50'],['2','EA','1.00']]);
  await h.command('edi.send',{documentId:invoice.id,version:invoice.version});
  state=await h.invariant();
  assert.deepEqual(traffic.map(d=>d.kind),['997','855','856','810']);
  assert.ok(state.ediDocuments.filter(d=>d.direction==='outbound'&&d.kind!=='997').every(d=>d.status==='sent'&&d.onTime));
  assert.equal(state.ediDocuments.find(d=>d.kind==='856').cartons.length,2);
  const reject = (await readFile('tests/fixtures/edi/997-rejected.x12','utf8')).replace('AK1*PR*103','AK1*PR*2').replace('AK2*855*000000103','AK2*855*000000002');
  await h.command('edi.997.receive',{partnerId:partner.id,x12:reject});
  assert.ok((await h.state()).edi.exceptions.some(e=>e.kind==='functional acknowledgment rejected'));
  loseResponse=true;
  const second=x12.replaceAll('000000101','000000102').replaceAll('*101*','*102*').replaceAll('*101~','*102~').replaceAll('0101','0102').replaceAll('PO-SYN-101','PO-SYN-102');
  const waiting=await h.command('edi.receive',{partnerId:partner.id,x12:second});
  state=await h.state();const uncertain=state.ediDocuments.find(d=>d.id===waiting.acknowledgmentDocumentId);
  assert.equal(uncertain.status,'uncertain');
  await h.restart();
  let ediHealth = (await (await h.request('/api/pier/integrations')).json()).connectors.find(row => row.id === partner.id);
  assert.equal(ediHealth.uncertain, 1);
  assert.equal(ediHealth.lastSuccessfulSync, state.ediDocuments.find(doc => doc.id === invoice.id).sentAt);
  assert.ok(ediHealth.effects.some(row => row.id === uncertain.id && row.state === 'uncertain'));
  assert.ok(ediHealth.attempts.some(row => row.operation === 'provider.edi.send' && row.outcome === 'uncertain'));
  assert.ok(!JSON.stringify(ediHealth).includes('synthetic-network-edge-token'));
  assert.ok(!JSON.stringify(ediHealth).includes(x12));
  const attempts=traffic.length;
  await h.command('edi.send',{documentId:uncertain.id,version:uncertain.version});
  assert.equal(traffic.length,attempts,'uncertain sends require reconciliation instead of a blind repeat');
  await h.command('edi.send.result',{documentId:uncertain.id,version:uncertain.version,status:'accepted'},{error:'EDI_INTERNAL'});
  await h.command('edi.send.reconcile',{documentId:uncertain.id,version:uncertain.version,outcome:'accepted',providerId:'synthetic-pier-8911',sentAt:new Date().toISOString(),reason:'Verified retained bridge intake for the exact document identity'});
  ediHealth = (await (await h.request('/api/pier/integrations')).json()).connectors.find(row => row.id === partner.id);
  assert.equal(ediHealth.uncertain, 0);
  assert.ok(ediHealth.effects.find(row => row.id === uncertain.id).mapping.includes('synthetic-pier-8911'));
  const waitingAck = await h.command('edi.acknowledge', {
    ediOrderId: waiting.id, version: waiting.version,
    lines: waiting.lines.map(line => ({ lineId: line.id, decision: line.blocker ? 'reject' : 'accept', quantity: line.blocker ? '0' : line.quantity, reason: 'Item unavailable' })),
  });
  const uncertainAck = await h.command('edi.send', { documentId: waitingAck.id, version: waitingAck.version });
  assert.equal(uncertainAck.status, 'uncertain');
  const external = { documentId: waitingAck.id, version: uncertainAck.version, sentAt: uncertainAck.createdAt, receiptReference: 'PORTAL-VERIFIED' };
  await h.command('edi.send.record', external, { error: 'EDI_EXTERNAL_SEND' });
  const verified = await h.command('edi.send.reconcile', { documentId: waitingAck.id, version: uncertainAck.version, outcome: 'not_received', reason: 'Verified absence at the bridge' });
  const recorded = await h.command('edi.send.record', { ...external, version: verified.version });
  assert.equal(recorded.externalSend.receiptReference, external.receiptReference);
  assert.deepEqual(recorded.attempts, uncertainAck.attempts);
  const currentPartner=(await h.state()).ediPartners.find(row => row.id === partner.id);
  await h.command('edi.partner.save',{...currentPartner,enabled:false});
  await h.restart();
  assert.equal((await (await h.request('/api/pier/integrations')).json()).connectors.find(row => row.id === partner.id).status,'paused');
  assert.equal(traffic.length,attempts + 1);

  const managed=await installation({bindings:{RER_MANAGEMENT_ORIGIN:'https://runeditrun.com',EDI_BRIDGE_URL:'https://edi-edge.example.test/documents',EDI_BRIDGE_TOKEN:'synthetic-token'},outboundService:()=>{throw new Error('Managed must never make provider egress');}});
  try {
    const cust=await managed.command('party.save',{name:'Managed synthetic retailer',kind:'customer'});
    await managed.command('location.save',{name:'D-01',warehouse:'West',kind:'bin'});
    const retail=await managed.command('edi.partner.save',{name:'Managed retailer',customerId:cust.id,warehouse:'West',senderId:'PIER',receiverId:'RETAILER',gs1Prefix:'0614141',ackMinutes:1440,asnBeforeArrivalMinutes:120,invoiceMinutes:1440,transport:'pending'});
    await managed.command('edi.receive',{partnerId:retail.id,x12});
    const queued=(await managed.state()).ediDocuments.find(d=>d.kind==='997');
    assert.equal(queued.status,'unavailable');assert.equal(queued.attempted,undefined);assert.match(queued.problem,/not available yet/);
  } finally {await managed.close();}

}

async function verifyExternalSends(t) {
  const start = Date.now();
  const at = minutes => new Date(start + minutes * 60_000).toISOString();
  const outbound = [];
  const h = await installation({
    now: at(0),
    outboundService: request => { outbound.push(request.url); return new Response(null, { status: 500 }); },
  });
  t.after(() => h.close());
  const afterDeadline = { headers: { 'x-pier-test-now': at(5) } };
  const item = await h.command('item.save', { sku: 'MUG-BLUE', name: 'Blue mug', unit: 'each', barcode: '036000291452', packSize: '1' });
  const bin = await h.command('location.save', { name: 'A-14', warehouse: 'West', kind: 'bin', barcode: 'BIN-A14' });
  const customer = await h.command('party.save', { name: 'Synthetic retailer', kind: 'customer' });
  const supplier = await h.command('party.save', { name: 'Synthetic supplier', kind: 'supplier' });
  let po = await h.command('po.draft', { supplierId: supplier.id, promiseDate: at(0).slice(0, 10), reason: 'External EDI stock', lines: [{ itemId: item.id, quantity: '4', price: '1' }] });
  await h.command('po.approve', { poId: po.id, version: po.version });
  po = await h.command('po.commit', { poId: po.id, version: po.version });
  await h.command('receipt.create', { poId: po.id, supplierReference: 'EXTERNAL-EDI-STOCK', lines: [{ poLineId: po.lines[0].id, locationId: bin.id, quantity: '4', cost: '1' }] });
  const partner = await h.command('edi.partner.save', { name: customer.name, customerId: customer.id, warehouse: 'West', senderId: 'PIER', receiverId: 'RETAILER', gs1Prefix: '0614141', ackMinutes: 1, asnBeforeArrivalMinutes: 1, invoiceMinutes: 60, transport: 'pending' });
  await h.command('edi.mapping.save', { partnerId: partner.id, buyerCode: 'MUG-BLUE', upc: '036000291452', itemId: item.id, unit: 'EA', packQuantity: '1' });
  const x12 = await readFile('tests/fixtures/edi/850-synthetic.x12', 'utf8');
  const incoming = await h.command('edi.receive', { partnerId: partner.id, x12 });
  const ack = await h.command('edi.acknowledge', {
    ediOrderId: incoming.id,
    version: incoming.version,
    lines: incoming.lines.map((line, i) => ({ lineId: line.id, decision: i ? 'reject' : 'accept', quantity: i ? '0' : line.quantity, reason: 'Item unavailable' })),
  });
  const download = await h.request(`/api/pier/edi/documents/${ack.id}`);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), ack.x12);
  const currentDoc = async id => (await h.state()).ediDocuments.find(doc => doc.id === id);
  assert.deepEqual(await currentDoc(ack.id), ack, 'downloading must leave the 855 prepared and unsent');
  assert.equal(ack.sentAt, null);
  const unavailable = await h.command('edi.send', { documentId: ack.id, version: ack.version });
  assert.equal(unavailable.status, 'unavailable');
  const payload = { documentId: ack.id, version: unavailable.version, sentAt: at(2), receiptReference: 'PORTAL-855-202' };
  const entered = await fetch(`${h.origin}/auth/dev/enter?as=member`, { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const member = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const session = await (await h.request('/auth/session', { as: member })).json();
  await h.command('role.set', { operatorId: session.operator.id, role: 'operator' });
  await h.command('edi.send.record', payload, { ...afterDeadline, as: member, error: 'FORBIDDEN' });
  assert.equal((await h.request(`/api/pier/edi/documents/${ack.id}`, { as: member })).status, 403);
  await h.command('edi.send.record', { ...payload, version: ack.version }, { ...afterDeadline, error: 'STALE' });
  await h.command('edi.send.record', { ...payload, sentAt: at(-1) }, { ...afterDeadline, error: 'EDI_EXTERNAL_SEND' });
  await h.command('edi.send.record', { ...payload, sentAt: at(6) }, { ...afterDeadline, error: 'EDI_EXTERNAL_SEND' });
  await h.command('edi.send.record', { ...payload, receiptReference: ' ' }, { ...afterDeadline, error: 'INPUT' });
  assert.deepEqual(await currentDoc(ack.id), unavailable);
  const commandId = 'record-external-855';
  const sent = await h.command('edi.send.record', payload, { ...afterDeadline, commandId });
  assert.equal(sent.status, 'sent');
  assert.equal(sent.sentAt, at(2));
  assert.equal(sent.onTime, false);
  assert.equal(sent.functionalAcknowledgment, null);
  assert.equal(sent.x12, ack.x12);
  assert.deepEqual(sent.externalSend, { receiptReference: payload.receiptReference, actorId: ack.preparedBy, recordedAt: at(5), commandId });
  assert.deepEqual(await h.command('edi.send.record', payload, { ...afterDeadline, commandId }), sent);
  await h.command('edi.send.record', { ...payload, version: sent.version }, { ...afterDeadline, error: 'EDI_EXTERNAL_SEND' });
  assert.deepEqual(await h.command('edi.send', { documentId: sent.id, version: sent.version }), sent);

  const reject = (await readFile('tests/fixtures/edi/997-rejected.x12', 'utf8'))
    .replace('AK1*PR*103', `AK1*PR*${ack.groupControl}`).replace('AK2*855*000000103', `AK2*855*${ack.transactionControl}`);
  for (const [control, x12] of [
    ['000000204', reject.replace('AK1*PR*', 'AK1*SH*')],
    ['000000205', reject.replace('AK2*855*', 'AK2*856*')],
  ]) {
    const unmatched = await h.command('edi.997.receive', { partnerId: partner.id, x12: x12.replaceAll('000000202', control) }, afterDeadline);
    assert.equal(unmatched.status, 'unmatched');
    assert.equal(unmatched.sourceDocumentId, null);
  }
  assert.deepEqual(await currentDoc(ack.id), sent);
  const acknowledgment = await h.command('edi.997.receive', { partnerId: partner.id, x12: reject }, afterDeadline);
  assert.equal(acknowledgment.sourceDocumentId, ack.id);
  await h.restart();
  assert.deepEqual(await h.command('edi.997.receive', { partnerId: partner.id, x12: reject }, afterDeadline), acknowledgment);
  let state = await h.state();
  assert.equal(state.ediDocuments.filter(doc => doc.kind === '997' && doc.sourceDocumentId === ack.id).length, 1);
  assert.equal(state.ediDocuments.filter(doc => doc.kind === '997' && doc.direction === 'inbound').length, 3);
  assert.deepEqual(await currentDoc(ack.id), { ...sent, version: sent.version + 1, functionalAcknowledgment: { documentId: acknowledgment.id, status: 'R', receivedAt: at(5) } });
  assert.equal(state.edi.exceptions.filter(exception => exception.documentId === ack.id && exception.kind === 'missed deadline').length, 1);
  assert.equal(state.edi.exceptions.filter(exception => exception.documentId === ack.id && exception.kind === 'functional acknowledgment rejected').length, 1);

  const orderId = state.ediOrders.find(order => order.id === incoming.id).orderId;
  const carrier = await h.command('carrier.save', { name: 'Retailer routing', warehouse: 'West', dock: 'Dock A', cutoff: '23:59', timeZone: 'America/Chicago' });
  await h.command('order.carrier', { orderId, carrierId: carrier.id });
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [orderId] });
  const line = wave.lines[0];
  await h.command('pick.scan', { waveId: wave.id, lineId: line.id, binCode: 'BIN-A14', itemCode: item.barcode, quantity: line.quantity });
  for (let i = 0; i < Number(line.quantity); i++) await h.command('pack.scan', { waveId: wave.id, orderId, code: item.barcode });
  await h.command('pack.measure', { waveId: wave.id, orderId, carton: 1, weight: '3', length: '12', width: '10', height: '8' });
  const pack = await h.command('pack.close', { waveId: wave.id, orderId });
  const asn = await h.command('edi.asn.prepare', { ediOrderId: incoming.id, packId: pack.id, pickupAt: at(10), arrivalAt: at(20), shipmentReference: 'EXTERNAL-EDI-SHIP' });
  const asnDownload = await h.request(`/api/pier/edi/documents/${asn.id}`);
  assert.equal(asnDownload.status, 200);
  assert.equal(await asnDownload.text(), asn.x12);
  assert.deepEqual(await currentDoc(asn.id), asn);
  const sentAsn = await h.command('edi.send.record', { documentId: asn.id, version: asn.version, sentAt: at(4), receiptReference: 'PORTAL-856-203' }, afterDeadline);
  assert.equal(sentAsn.onTime, true);
  assert.equal(sentAsn.status, 'sent');
  assert.equal(sentAsn.sentAt, at(4));
  state = await h.state();
  assert.equal(state.shipments.length, 0, 'recording an ASN transmission must not dispatch stock');
  assert.equal(state.packs.find(row => row.id === pack.id).status, 'packed');
  assert.deepEqual(outbound, []);

  const health = (await (await h.request('/api/pier/integrations')).json()).connectors.find(row => row.id === partner.id);
  assert.equal(health.lastSuccessfulRequest, null);
  assert.equal(health.lastSuccessfulSync, null);
  for (const doc of [sent, sentAsn]) assert.equal(health.effects.find(effect => effect.id === doc.id).state, 'resolved');

  const exported = await (await h.request('/api/pier/export')).json();
  assert.deepEqual(exported.ediDocuments, state.ediDocuments);
  const other = await installation();
  t.after(() => other.close());
  const missing = await other.request(`/api/pier/edi/documents/${ack.id}`);
  assert.equal((await missing.json()).error.code, 'NOT_FOUND');
  await other.command('edi.send.record', payload, { ...afterDeadline, error: 'NOT_FOUND' });
  assert.deepEqual((await other.state()).ediDocuments, []);
}
