import test from 'node:test';
import assert from 'node:assert/strict';
import { installation, basics, buy, receive } from './harness.mjs';

test('overdue cases deduplicate, retain assignment after restart, escalate unanswered work and require current owner cancellation', async t => {
  let submissions=0;
  const edge={now:'2026-11-02T12:00:00.000Z',bindings:{MAIL_PROVIDER:'resend',MAIL_FROM:'buyer@example.test',MAIL_API_KEY:'synthetic-pier-case-1'},async outboundService(request){assert.equal(new URL(request.url).hostname,'api.resend.com');submissions++;throw new Error('Synthetic uncertainty after submission');}};
  const h=await installation(edge); t.after(()=>h.close()); const b=await basics(h);
  const po=await buy(h,b,'4');
  const order=await h.command('order.create',{customerId:b.customer.id,promiseDate:'2026-11-01',lines:[{itemId:b.item.id,quantity:'2',price:'1'}]});
  const id=(await h.state()).actor.id;
  await h.command('exception.policy',{version:0,enabled:true,assigneeId:id,escalationOwnerId:id,dueHours:1});
  assert.equal((await(await h.mf.getWorker()).scheduled({scheduledTime:new Date(edge.now),cron:'* * * * *'})).outcome,'ok');
  assert.equal((await(await h.mf.getWorker()).scheduled({scheduledTime:new Date(Date.parse(edge.now)+60000),cron:'* * * * *'})).outcome,'ok');
  await h.command('exception.check',{}); await h.command('exception.check',{});
  let cases=(await h.state()).operationalExceptions;
  assert.deepEqual(cases.map(r=>[r.kind,r.sourceId]).sort(),[['late-customer-delivery',order.id],['overdue-po-confirmation',po.id]]);
  const purchase=cases.find(r=>r.sourceId===po.id), delivery=cases.find(r=>r.sourceId===order.id);
  assert.equal(purchase.assigneeId,id); assert.equal(purchase.dueAt,'2026-11-02T13:00:00.000Z');
  await h.command('exception.assign',{exceptionId:purchase.id,version:purchase.version,assigneeId:id,dueAt:'2026-11-02T12:30:00.000Z',nextAction:'Call the supplier with the retained PO reference.'});
  edge.now='2026-11-02T14:00:00.000Z';
  await h.command('exception.check',{}); await h.command('exception.check',{});
  await h.restartWithFreshSigningKey();
  cases=(await h.state()).operationalExceptions;
  assert.equal(cases.length,2);
  const retained=cases.find(r=>r.id===purchase.id);
  assert.equal(retained.assigneeId,id); assert.equal(retained.dueAt,'2026-11-02T12:30:00.000Z');
  assert.equal(retained.nextAction,'Call the supplier with the retained PO reference.');
  assert.equal(retained.escalatedTo,id); assert.equal(retained.history.filter(e=>e.kind==='escalated').length,1);
  assert.ok(cases.every(r=>r.status==='open')); assert.equal((await h.state()).correspondence.length,0,'internal checks never grant outbound authority');
  await h.command('exception.resolve',{exceptionId:retained.id,version:retained.version},{error:'EXCEPTION_EVIDENCE'});
  await h.command('exception.cancel',{exceptionId:retained.id,version:retained.version,reason:'Duplicate procurement was abandoned.'},{error:'APPROVAL'});
  const entered=await fetch(h.origin+'/auth/dev/enter?as=member',{redirect:'manual',headers:{'x-rer-dev-key':h.devKey}});
  const cookie=entered.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const member=await(await h.request('/auth/session',{as:cookie})).json();
  await h.command('role.set',{operatorId:member.operator.id,role:'owner'});
  await h.command('business.save',{name:'Harbor cases',address:'40 Pier Road'});
  const currentPo=(await h.state()).purchaseOrders.find(r=>r.id===po.id);
  await h.command('po.send',{poId:po.id,version:currentPo.version,recipient:'supplier@example.test',confirm:true,chaseEveryDays:1,maxChases:1},{as:cookie});
  assert.equal((await h.state()).deliveries.find(r=>r.phase==='uncertain')?.phase,'uncertain');
  await h.command('mail.process',{}); await h.command('exception.check',{});
  assert.equal(submissions,1,'uncertain delivery is never retried by case checks');
  assert.equal((await h.state()).operationalExceptions.find(r=>r.id===retained.id).status,'open');
  const prepared='synthetic-pier-case-pause';
  const pending=h.command('exception.cancel',{exceptionId:retained.id,version:retained.version,reason:'Unauthorized after revocation',confirm:true},{as:cookie,headers:{'x-pier-test-pause':prepared},error:'TRANSACTION'});
  try {
    for(let n=0;n<100;n++){if((await(await h.request('/__test/prepared/'+prepared)).json()).ready)break;await new Promise(r=>setTimeout(r,10));}
    assert.equal((await(await h.request('/__test/prepared/'+prepared)).json()).ready,true);
    await h.command('role.set',{operatorId:member.operator.id,role:'viewer'});
  } finally { await h.request('/__test/prepared/'+prepared,{method:'DELETE'}); }
  await pending;
  const privateState=await(await h.request('/api/pier/state',{as:cookie})).json();
  assert.deepEqual(privateState.operationalExceptions,[]);
  assert.equal((await h.state()).operationalExceptions.find(r=>r.id===retained.id).status,'open');
  await h.command('exception.cancel',{exceptionId:retained.id,version:retained.version,reason:'Duplicate procurement was abandoned.',confirm:true});
  await h.command('exception.check',{});
  cases=(await h.state()).operationalExceptions;
  assert.equal(cases.length,2); assert.equal(cases.find(r=>r.id===retained.id).status,'cancelled');
  assert.equal(cases.find(r=>r.id===retained.id).cancellation.actorId,id);
  assert.equal(cases.find(r=>r.id===delivery.id).status,'open');
  await h.command('role.set',{operatorId:member.operator.id,role:'owner'});
  const policy=(await h.state()).operationalExceptionPolicies[0];
  await h.command('exception.policy',{version:policy.version,enabled:true,assigneeId:member.operator.id,escalationOwnerId:member.operator.id,dueHours:1});
  const assigned=(await h.state()).operationalExceptions.find(r=>r.id===delivery.id);
  await h.command('exception.assign',{exceptionId:assigned.id,version:assigned.version,assigneeId:member.operator.id,dueAt:'2026-11-03T12:00:00.000Z',nextAction:'Review the original delivery promise.'});
  await h.command('role.set',{operatorId:member.operator.id,role:'viewer'});
  const unassigned=(await h.state()).operationalExceptions.find(r=>r.id===delivery.id);
  assert.equal(unassigned.assigneeId,null,'revoked case owners leave visibly unassigned work');
  assert.match(unassigned.assigneeProblem,/current owner/i);
  await h.command('supplierItem.save',{supplierId:b.supplier.id,itemId:b.item.id,code:'synthetic-pier-204',packSize:'1',price:'0.25',minimum:'1',leadDays:7});
  await receive(h,b,po,'1');
  let supply=(await h.state()).purchaseOrders.find(r=>r.id===po.id);
  await h.command('po.confirm',{poId:supply.id,version:supply.version,promiseDate:'2026-11-09',source:'Synthetic supplier confirmation',body:'Remaining goods arrive on November 9.',confirm:true});
  const mixed=await h.command('order.create',{customerId:b.customer.id,promiseDate:'2026-11-01',lines:[{itemId:b.item.id,quantity:'2',price:'1'}]});
  let mixedView=(await h.state()).orders.find(r=>r.id===mixed.id);
  assert.deepEqual([mixedView.lines[0].reserved,mixedView.lines[0].backorder],['1','1']);
  await h.command('order.repromise',{orderId:mixed.id,version:mixedView.version,fingerprint:mixedView.backorderPlan.fingerprint,recipient:edge.bindings.MAIL_FROM,confirm:true});
  mixedView=(await h.state()).orders.find(r=>r.id===mixed.id);
  assert.equal(mixedView.promiseDate,'2026-11-01');
  assert.deepEqual([mixedView.lines[0].backorderPromiseDate,mixedView.lines[0].backorderPromisedQuantity],['2026-11-09','1']);
  const future=await h.command('order.create',{customerId:b.customer.id,promiseDate:'2026-11-01',lines:[{itemId:b.item.id,quantity:'1',price:'1'}]});
  const futureView=(await h.state()).orders.find(r=>r.id===future.id);
  await h.command('order.repromise',{orderId:future.id,version:futureView.version,fingerprint:futureView.backorderPlan.fingerprint,recipient:edge.bindings.MAIL_FROM,confirm:true});
  const quote=await h.command('quote.create',{customerId:b.customer.id,promiseDate:'2026-11-01',validUntil:'2026-11-30',lines:[{itemId:b.item.id,quantity:'1',price:'1'}]});
  await h.command('exception.check',{}); await h.command('exception.check',{});
  cases=(await h.state()).operationalExceptions;
  assert.deepEqual(cases.filter(r=>r.kind==='late-customer-delivery').map(r=>r.sourceId).sort(),[order.id,mixed.id].sort(),'reserved overdue units stay late; future backorders and unaccepted quotes do not');
  assert.equal(cases.some(r=>r.sourceId===quote.id),false);
  assert.equal(cases.some(r=>r.sourceId===future.id),false);
  const mixedCase=cases.find(r=>r.sourceId===mixed.id);
  assert.equal(mixedCase.assigneeId,null,'new cases cannot inherit a revoked default owner');
  assert.match(mixedCase.assigneeProblem,/current owner/i);
  assert.equal(mixedCase.promise.date,'2026-11-01');
  assert.equal(mixedCase.promise.history.at(-1).lines[0].quantity,'1');
});

test('scheduled count discrepancy cases deduplicate, escalate once and retain approved recount evidence', async t => {
  const edge = { now: '2026-11-02T12:00:00.000Z' };
  const h = await installation(edge);
  t.after(() => h.close());
  const b = await basics(h);
  await receive(h, b, await buy(h, b, '4'), '4');
  const owner = (await h.state()).actor.id;
  await h.command('exception.policy', { version: 0, enabled: true, assigneeId: owner, escalationOwnerId: owner, dueHours: 1 });
  const schedule = async now => {
    edge.now = now;
    assert.equal((await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(now), cron: '* * * * *' })).outcome, 'ok');
  };
  const record = (count, quantity, reason) => h.command('count.record', {
    countId: count.id, version: count.version, reason,
    lines: [{ itemId: b.item.id, status: 'sellable', quantity }],
  });
  const approve = (count, options) => h.command('count.approve', { countId: count.id, version: count.version }, options);
  const cases = async () => (await h.state()).operationalExceptions.filter(row => row.kind === 'count-discrepancy');

  const matching = await record(await h.command('count.capture', { locationId: b.destination.id }), '0', 'Empty south bin matches expected stock.');
  await approve(matching);
  const original = await record(await h.command('count.capture', { locationId: b.source.id }), '2.5', 'First count found two and a half units.');
  await approve(original, { error: 'COUNT_RECOUNT' });
  assert.deepEqual(await cases(), [], 'the scheduler has yet to create a case');
  assert.equal((await h.state()).positions.find(row => row.locationId === b.source.id).quantity, '4');

  await schedule('2026-11-02T12:01:00.000Z');
  assert.equal((await cases()).length, 1);
  const [opened] = await cases();
  assert.equal(opened.sourceId, original.id);
  assert.equal(opened.assigneeId, owner);
  assert.equal(opened.dueAt, '2026-11-02T13:01:00.000Z');
  assert.equal(opened.status, 'open');
  assert.match(opened.nextAction, /recount the bin/i);
  assert.deepEqual(opened.count.lines, original.lines);
  assert.equal(opened.evidence.recountId, null);
  await h.command('exception.resolve', { exceptionId: opened.id, version: opened.version }, { error: 'EXCEPTION_EVIDENCE' });

  const capture = await h.command('count.recount', { countId: original.id });
  assert.equal((await cases())[0].evidence.recountId, capture.id);
  await h.command('count.recount', { countId: original.id }, { error: 'COUNT_STATE' });
  await h.command('count.record', { countId: original.id, version: original.version, reason: 'Replace the original observation.', lines: [] }, { error: 'COUNT_STATE' });
  await approve(original, { error: 'COUNT_STATE' });
  const incomplete = await h.command('count.record', { countId: capture.id, version: capture.version, reason: 'No physical quantity entered for this item.', lines: [] });
  await approve(incomplete, { error: 'COUNT_RECOUNT' });
  const reviewed = await record(incomplete, '3', 'Second physical count found one more half unit.');
  assert.equal(reviewed.lines[0].expected, '4', 'editing a recount does not change the captured expectation');
  const recount = await record(await h.command('count.recount', { countId: reviewed.id }), '3', 'New recount confirmed three units.');
  assert.equal((await cases())[0].evidence.recountId, recount.id, 'Activity links the current recount even when captures share a timestamp');
  await schedule('2026-11-02T13:02:00.000Z');
  await schedule('2026-11-02T13:03:00.000Z');
  await h.command('exception.check', {});
  await h.command('exception.check', {});
  assert.equal((await cases()).length, 1);
  const [escalated] = await cases();
  assert.equal(escalated.id, opened.id);
  assert.equal(escalated.status, 'open', 'a recorded recount still needs approval');
  assert.equal(escalated.escalatedTo, owner);
  assert.equal(escalated.history.filter(event => event.kind === 'escalated').length, 1);
  await h.command('exception.assign', {
    exceptionId: opened.id, version: escalated.version, assigneeId: owner,
    dueAt: '2026-11-02T13:05:00.000Z', nextAction: 'Approve the recorded recount.',
  });
  await schedule('2026-11-02T13:06:00.000Z');
  const [reassigned] = await cases();
  assert.equal(reassigned.escalatedAt, escalated.escalatedAt);
  assert.equal(reassigned.history.filter(event => event.kind === 'escalated').length, 1);

  const entered = await h.request('/auth/dev/enter?as=member', { headers: { 'x-rer-dev-key': h.devKey } });
  const cookie = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const member = await (await h.request('/auth/session', { as: cookie })).json();
  await h.command('role.set', { operatorId: member.operator.id, role: 'warehouse', permissions: { warehouses: ['North'], locationIds: [] } });
  const warehouseState = await (await h.request('/api/pier/state', { as: cookie })).json();
  assert.deepEqual(warehouseState.operationalExceptions, []);
  assert.match(warehouseState.counts.find(row => row.id === original.id).recountProblem, /linked recount/);
  assert.equal(warehouseState.counts.some(row => row.id === matching.id), false);
  await h.command('count.recount', { countId: matching.id }, { as: cookie, error: 'SCOPE' });
  const approved = await approve(recount, { as: cookie });
  await schedule('2026-11-02T13:07:00.000Z');
  await h.restart();
  assert.equal((await cases()).length, 1);
  const [closed] = await cases();
  assert.equal(closed.id, opened.id);
  assert.equal(closed.status, 'closed');
  assert.deepEqual(closed.history.map(event => event.kind), ['opened', 'escalated', 'assigned', 'closed']);
  assert.deepEqual(closed.closure.count, opened.count);
  assert.equal(closed.closure.recountId, recount.id);
  assert.equal(closed.closure.recount.reason, recount.reason);
  assert.deepEqual(closed.closure.recount.approval, approved.approval);
  assert.equal(approved.approval.actorId, member.operator.id);
  assert.deepEqual(closed.closure.recount.lines, approved.lines);
  const state = await h.state();
  const movements = state.movements.filter(move => move.documentId === recount.id);
  assert.equal(movements.length, 1);
  assert.deepEqual(closed.closure.recount.movementIds, [movements[0].id]);
  assert.equal(state.positions.find(row => row.locationId === b.source.id).quantity, '3');
  assert.equal(state.movements.some(move => move.documentId === original.id), false);

  const followup = await record(await h.command('count.recount', { countId: recount.id }), '2', 'A later count found two units.');
  await schedule('2026-11-02T13:08:00.000Z');
  const subsequent = await cases();
  assert.deepEqual(subsequent.map(row => [row.sourceId, row.status]), [[original.id, 'closed'], [followup.id, 'open']]);
  assert.deepEqual(subsequent[0].closure, closed.closure, 'a new observation leaves the approved evidence intact');
});

test('pausing case checks stops count escalation while a human-approved recount still closes the case', async t => {
  const edge = { now: '2026-11-02T12:00:00.000Z' };
  const h = await installation(edge);
  t.after(() => h.close());
  const b = await basics(h);
  const owner = (await h.state()).actor.id;
  const settings = { assigneeId: owner, escalationOwnerId: owner, dueHours: 1 };
  const policy = await h.command('exception.policy', { ...settings, version: 0, enabled: true });
  const record = (count, quantity) => h.command('count.record', {
    countId: count.id, version: count.version, reason: 'Observed stock in the bin.',
    lines: [{ itemId: b.item.id, status: 'sellable', quantity }],
  });
  const original = await record(await h.command('count.capture', { locationId: b.source.id }), '1');
  await h.command('exception.check', {});
  const [opened] = (await h.state()).operationalExceptions;
  await h.command('exception.policy', { ...settings, version: policy.version, enabled: false });

  edge.now = '2026-11-02T14:00:00.000Z';
  await h.command('exception.check', {});
  const recount = await record(await h.command('count.recount', { countId: original.id }), '0');
  const [overdue] = (await h.state()).operationalExceptions;
  assert.equal(overdue.id, opened.id);
  assert.deepEqual(overdue.history.map(event => event.kind), ['opened']);
  await h.command('count.approve', { countId: recount.id, version: recount.version });
  const [closed] = (await h.state()).operationalExceptions;
  assert.equal(closed.status, 'closed');
  assert.deepEqual(closed.history.map(event => event.kind), ['opened', 'closed']);
});
