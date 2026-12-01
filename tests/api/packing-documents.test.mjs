import test from 'node:test';
import assert from 'node:assert/strict';
import { installation, basics, buy, receive } from './harness.mjs';

test('pack slip contains only current partial cartons and reading cannot dispatch', async t => {
  const h = await installation(); t.after(() => h.close());
  const b = await basics(h), po = await buy(h, b);
  await receive(h, b, po, '10');
  const order = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '5' }] });
  const prior = await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'synthetic-pier-prior-1', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  const pickup = await h.command('carrier.save', { name: 'synthetic-pier-pickup-1', warehouse: 'North', dock: 'synthetic-pier-dock-1', cutoff: '23:59', timeZone: 'America/Chicago' });
  let wave = await h.command('wave.release', { carrierId: pickup.id, orderIds: [order.id] });
  wave = await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: b.source.name, itemCode: b.item.barcode, quantity: '2' });
  await h.command('pick.short', { waveId: wave.id, lineId: wave.lines[0].id, reason: 'Leave the remaining two units for another walk' });
  const payload = { waveId: wave.id, orderId: order.id };
  let pack = await h.command('pack.scan', { ...payload, code: b.item.barcode });
  await h.command('pack.carton', payload);
  pack = await h.command('pack.scan', { ...payload, code: b.item.barcode });
  const path = `/api/pier/packs/${pack.id}/packing-slip`;
  for (const as of ['', 'oa_session=synthetic-pier-invalid-1']) assert.equal((await h.request(path, { as })).status, 401);
  const before = await (await h.request('/api/pier/export')).json();
  for (let read = 0; read < 2; read++) {
    const response = await h.request(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    const cartons = [...html.matchAll(/<article>(.*?)<\/article>/gs)].map(match => match[1]);
    assert.equal(cartons.length, 2);
    for (const carton of cartons) {
      assert.ok(carton.includes(b.item.sku));
      assert.match(carton, /Packed: 1 each/);
      assert.ok(carton.includes(b.source.name));
    }
    for (const value of [order.reference, `Wave ${wave.number}`, 'Tote 1', pickup.dock]) assert.ok(html.includes(value));
    assert.ok(!html.includes(prior.reference));
    assert.doesNotMatch(html, /Packed: [345] each/);
  }
  const after = await (await h.request('/api/pier/export')).json();
  for (const key of ['version', 'movements', 'reservations', 'orders', 'packs', 'shipments', 'commands']) assert.deepEqual(after[key], before[key]);
  assert.equal((await h.request(`/api/pier/orders/${order.id}/packing-slip`)).status, 200);
});

test('business PDFs retain every live document kind, Unicode, aliases, packs and edited template versions', async t=>{
  const {pdfText}=await import('./pdf-text.mjs');
  const h=await installation();t.after(()=>h.close());const b=await basics(h);
  b.item=await h.command('item.save',{...b.item,name:'Brass fitting · café',packSize:'12',references:[{partyId:b.customer.id,code:'HH-FITTING'},{partyId:b.supplier.id,code:'SUP-FITTING'}]});
  await h.command('business.save',{name:'Harbor Wholesale · Québec',address:'30 Dock Road, San Francisco CA 94107',shipTo:{}});
  await h.command('sales.taxTable',{state:'CA',rate:'0',reason:'Reviewed owner estimate'});
  const po=await buy(h,b,'40'),receipt=await receive(h,b,po,'40');
  const destination={state:'CA',country:'US',postalCode:'94107'};
  let quote=await h.command('quote.create',{customerId:b.customer.id,shipTo:destination,lines:[{itemId:b.item.id,quantity:'2',unit:'case',price:'2'}]});quote=await h.command('quote.approve',{orderId:quote.id,version:quote.version,reason:'Reviewed exact case quote'});
  const order=await h.command('order.create',{customerId:b.customer.id,shipTo:destination,lines:[{itemId:b.item.id,quantity:'4',price:'2'}]});
  const carrier=await h.command('carrier.save',{name:'Dock pickup',warehouse:'North',dock:'Dock 1',cutoff:'23:59',timeZone:'America/Chicago'});
  let wave=await h.command('wave.release',{carrierId:carrier.id,orderIds:[order.id]});wave=await h.command('pick.scan',{waveId:wave.id,lineId:wave.lines[0].id,binCode:b.source.name,itemCode:b.item.barcode,quantity:'2'});await h.command('pick.short',{waveId:wave.id,lineId:wave.lines[0].id,reason:'Retain the second partial shipment'});
  let pack=await h.command('pack.scan',{waveId:wave.id,orderId:order.id,code:b.item.barcode});pack=await h.command('pack.scan',{waveId:wave.id,orderId:order.id,code:b.item.barcode});
  await h.command('pack.measure',{waveId:wave.id,orderId:order.id,carton:1,weight:'2',length:'10',width:'8',height:'6'});pack=await h.command('pack.close',{waveId:wave.id,orderId:order.id});pack=await h.command('pack.dispatch',{waveId:wave.id,orderId:order.id,shipmentReference:'HARBOR-DOCK-1'});
  const shipment=(await h.state()).shipments.find(s=>s.id===pack.shipmentId);
  let invoice=await h.command('invoice.draft',{orderId:order.id,shipmentId:shipment.id,terms:{kind:'net30'},charges:[{kind:'freight',amount:'3.00',taxable:false}]});invoice=await h.command('invoice.review',{invoiceId:invoice.id,version:invoice.version});invoice=await h.command('invoice.authorize',{invoiceId:invoice.id,version:invoice.version});
  let credit=await h.command('invoice.credit.draft',{invoiceId:invoice.id,kind:'price',reason:'Reviewed price adjustment',lines:[{invoiceLineId:invoice.lines[0].id,amount:'1.00'}]});credit=await h.command('invoice.credit.review',{creditId:credit.id,version:credit.version});credit=await h.command('invoice.credit.authorize',{creditId:credit.id,version:credit.version});
  const prepayOrder=await h.command('order.create',{customerId:b.customer.id,shipTo:destination,lines:[{itemId:b.item.id,quantity:'1',price:'2'}]});await h.command('invoice.policy',{orderId:prepayOrder.id,mode:'prepay',reason:'Customer prepay terms'});
  let prepay=await h.command('invoice.draft',{orderId:prepayOrder.id});prepay=await h.command('invoice.review',{invoiceId:prepay.id,version:prepay.version});prepay=await h.command('invoice.authorize',{invoiceId:prepay.id,version:prepay.version});
  let returned=await h.command('supplierReturn.create',{receiptId:receipt.id,reason:'Supplier agreed return',lines:[{receiptLineId:receipt.lines[0].id,quantity:'1'}]});returned=await h.command('supplierReturn.authorize',{returnId:returned.id,version:returned.version,authorizationReference:'HARBOR-RMA-1',evidence:'Supplier authorization retained'});
  const transfer=await h.command('transfer.send',{itemId:b.item.id,fromLocationId:b.source.id,toLocationId:b.destination.id,transitLocationId:b.transit.id,quantity:'1',reason:'Transfer to South'});
  const cases=[['quote',quote.id],['order-confirmation',order.id],['proforma',prepay.id],['pick-list',order.id],['packing-slip',pack.id],['invoice',invoice.id],['credit-note',credit.id],['customer-statement',b.customer.id],['purchase-order',po.id],['supplier-return-authorization',returned.id],['transfer-note',transfer.id],['shipment-manifest',shipment.id],['bill-of-lading',shipment.id]];
  const docs=[];
  for(const[kind,sourceId]of cases){
    const doc=await h.command('print.generate',{kind,sourceId,...(kind==='bill-of-lading'?{freight:{carrier:'Harbor Freight Lines',scac:'HARB',freightTerms:'Prepaid',packageCount:'1',packageType:'Carton',handlingType:'Pallet',palletSlip:'Y',netWeight:'1.5',commodity:'Brass fittings',nmfc:'12345',proNumber:'HARBOR-PRO-1',pickupDate:'2026-11-01',palletCount:'1',weight:'2',freightClass:'70',accessorials:'None',shipFrom:'30 Dock Road',shipTo:'40 Pier Road'}}:{})});docs.push(doc);
    const res=await h.request(`/api/pier/sales-documents/${doc.id}.pdf`);assert.equal(res.status,200);const bytes=Buffer.from(await res.arrayBuffer());if(process.env.PIER_PDF_OUTPUT){const{mkdir,writeFile}=await import('node:fs/promises');await mkdir(process.env.PIER_PDF_OUTPUT,{recursive:true});await writeFile(`${process.env.PIER_PDF_OUTPUT}/${kind}.pdf`,bytes);}const text=await pdfText(bytes).catch(error=>{throw new Error(`Cannot read ${kind} PDF: ${error.message}`)});
    assert.match(text,/Harbor Wholesale · Québec/);assert.match(text,/See the source record for agreed terms/);assert.ok(text.includes(doc.rendered.title));
    if(kind==='quote'){assert.match(text,/HH-FITTING/);assert.match(text,/Commercial quantity: 2 case/);assert.match(text,/Base quantity: 24 each/);}
    if(kind==='packing-slip'){assert.match(text,/Carton 1/);assert.match(text,/Base quantity: 2 each/);assert.doesNotMatch(text,/Base quantity: 4 each/);}
    if(['packing-slip','shipment-manifest','bill-of-lading'].includes(kind))assert.equal(doc.rendered.lines[0].total,'4.000000000000');
    if(kind==='invoice'){assert.match(text,/Commercial quantity: 2 each/);assert.match(text,/Base quantity: 2 each/);assert.doesNotMatch(text,/Commercial quantity: 4/);}
    if(kind==='purchase-order')assert.match(text,/SUP-FITTING/);
    if(kind==='bill-of-lading'){assert.match(text,/CUSTOMER ORDER INFORMATION/);assert.match(text,/CARRIER INFORMATION/);assert.match(text,/HARB/);assert.match(text,/SHIPPER SIGNATURE/);}
    if(process.env.PIER_PDF_OUTPUT){const{mkdir,writeFile}=await import('node:fs/promises');await mkdir(process.env.PIER_PDF_OUTPUT,{recursive:true});await writeFile(`${process.env.PIER_PDF_OUTPUT}/${kind}.pdf`,bytes);}
  }
  const old=docs.find(d=>d.kind==='invoice'),bytes=Buffer.from(await(await h.request(`/api/pier/sales-documents/${old.id}.pdf`)).arrayBuffer()),template=(await h.state()).businessTemplates.find(t=>t.kind==='invoice');
  await h.command('print.template.save',{kind:'invoice',version:template.version,title:'Harbor revised invoice',terms:'Net 30 from invoice date',footer:'Thank you, Café team',remitTo:'Harbor bank details on file',emailSubject:'{{title}} {{reference}}',emailBody:'{{company}} invoice {{reference}}. {{payNowUrl}}',logo:true});
  const revised=await h.command('print.generate',{kind:'invoice',sourceId:invoice.id});assert.ok(revised.templateVersion>old.templateVersion);assert.match(await pdfText(Buffer.from(revised.pdf,'base64')),/Harbor revised invoice/);assert.deepEqual(Buffer.from(await(await h.request(`/api/pier/sales-documents/${old.id}.pdf`)).arrayBuffer()),bytes);
  assert.equal((await h.request(`/api/pier/sales-documents/${old.id}.pdf`,{as:''})).status,401);
  const customer=(await h.state()).parties.find(p=>p.id===b.customer.id);
  await h.command('customer.resaleCertificate',{customerId:customer.id,version:customer.version,state:'CA',number:'synthetic-pier-84',document:'Reviewed resale reference',expires:'2027-12-31',reason:'Owner reviewed exemption'});
  const cadInput={customerId:customer.id,warehouse:'North',shipTo:destination,currency:'CAD',usdRate:'0.75',validUntil:'2026-12-20',lines:[{itemId:b.item.id,quantity:'3',price:'12.34'}]};
  let cadQuote=await h.command('quote.create',cadInput);cadQuote=await h.command('quote.approve',{orderId:cadQuote.id,version:cadQuote.version,reason:'Reviewed CAD source prices and rate'});
  const cadDoc=await h.command('print.generate',{kind:'quote',sourceId:cadQuote.id}),cadBytes=Buffer.from(await(await h.request(`/api/pier/sales-documents/${cadDoc.id}.pdf`)).arrayBuffer());
  assert.equal(cadDoc.recordVersion,cadQuote.version);const cadText=await pdfText(cadBytes);assert.match(cadText,/CAD/);assert.match(cadText,/0\.75/);assert.match(cadText,/37\.02/);assert.match(cadText,/27\.77/);
  cadQuote=await h.command('quote.revise',{...cadInput,orderId:cadQuote.id,version:cadQuote.version,usdRate:'0.8',lines:[{itemId:b.item.id,quantity:'3',price:'13.25'}],reason:'Owner reviewed new rate and CAD price'});
  assert.equal(cadQuote.quoteApproval,null);assert.equal(cadQuote.quoteHistory.at(-1).lines[0].price,'12.34');assert.equal(cadQuote.quoteHistory.at(-1).usdRate,'0.75');
  cadQuote=await h.command('quote.approve',{orderId:cadQuote.id,version:cadQuote.version,reason:'Reapproved exact CAD revision'});cadQuote=await h.command('quote.accept',{orderId:cadQuote.id,version:cadQuote.version});
  const cadShipment=await h.command('dispatch.create',{orderId:cadQuote.id,shipmentReference:'synthetic-pier-85',lines:[{orderLineId:cadQuote.lines[0].id,quantity:'2'}]});
  let cadInvoice=await h.command('invoice.draft',{orderId:cadQuote.id,shipmentId:cadShipment.id});cadInvoice=await h.command('invoice.review',{invoiceId:cadInvoice.id,version:cadInvoice.version});cadInvoice=await h.command('invoice.authorize',{invoiceId:cadInvoice.id,version:cadInvoice.version});
  const cadInvoiceDoc=await h.command('print.generate',{kind:'invoice',sourceId:cadInvoice.id}),cadInvoiceBytes=Buffer.from(await(await h.request(`/api/pier/sales-documents/${cadInvoiceDoc.id}.pdf`)).arrayBuffer()),invoiceText=await pdfText(cadInvoiceBytes);
  assert.equal(cadInvoiceDoc.recordVersion,cadInvoice.version);assert.equal(cadInvoice.sourceQuoteVersion,cadQuote.acceptanceHistory.at(-1).version);assert.match(invoiceText,/CAD/);assert.match(invoiceText,/0\.8/);assert.match(invoiceText,/26\.50/);assert.match(invoiceText,/21\.20/);assert.match(invoiceText,/Base quantity: 2 each/);assert.doesNotMatch(invoiceText,/Base quantity: 3 each/);
  let cadCredit=await h.command('invoice.credit.draft',{invoiceId:cadInvoice.id,kind:'price',reason:'Reviewed CAD correction',lines:[{invoiceLineId:cadInvoice.lines[0].id,amount:'1.25'}]});cadCredit=await h.command('invoice.credit.review',{creditId:cadCredit.id,version:cadCredit.version});cadCredit=await h.command('invoice.credit.authorize',{creditId:cadCredit.id,version:cadCredit.version});
  const creditDoc=await h.command('print.generate',{kind:'credit-note',sourceId:cadCredit.id}),creditText=await pdfText(Buffer.from(creditDoc.pdf,'base64'));assert.match(creditText,/CAD/);assert.match(creditText,/0\.8/);assert.match(creditText,/1\.25/);assert.equal(cadCredit.usdTotal,'1.000000000000');
  await h.restart();
  assert.deepEqual(Buffer.from(await(await h.request(`/api/pier/sales-documents/${cadDoc.id}.pdf`)).arrayBuffer()),cadBytes);
  assert.deepEqual(Buffer.from(await(await h.request(`/api/pier/sales-documents/${cadInvoiceDoc.id}.pdf`)).arrayBuffer()),cadInvoiceBytes);
  await h.invariant();
});

test('itemized customer statements match receivables and retain their bytes after another payment', async t => {
  const { pdfText } = await import('./pdf-text.mjs');
  const checkouts = new Map();
  const h = await installation({ now: '2026-12-01T12:00:00Z', outboundService: async request => {
    const url = new URL(request.url);
    assert.equal(url.hostname, 'api.stripe.com');
    if (request.method === 'GET') return Response.json(checkouts.get(url.pathname.split('/').at(-1)));
    assert.equal(url.pathname, '/v1/checkout/sessions');
    const form = new URLSearchParams(await request.text());
    const id = `statement-checkout-${checkouts.size + 1}`;
    const checkout = {
      id, object: 'checkout.session', mode: 'payment', livemode: false,
      client_reference_id: form.get('client_reference_id'),
      metadata: Object.fromEntries(['pier_invoice_id', 'pier_session_id', 'pier_connection_id'].map(key => [key, form.get(`metadata[${key}]`)])),
      currency: form.get('line_items[0][price_data][currency]'),
      amount_total: Number(form.get('line_items[0][price_data][unit_amount]')),
      status: 'open', payment_status: 'unpaid', expires_at: Math.floor(Date.now() / 1000) + 1800,
      url: `https://checkout.stripe.com/c/pay/${id}`,
    };
    checkouts.set(id, checkout);
    return Response.json(checkout);
  } });
  t.after(() => h.close());
  const { item, customer } = await basics(h);
  const otherCustomer = await h.command('party.save', { kind: 'customer', name: 'Synthetic separate customer' });
  await h.command('business.save', { name: 'Synthetic Pier', address: 'Synthetic dock' });
  await h.command('sales.taxTable', { state: 'CA', rate: '0', reason: 'Reviewed test tax rate' });
  await h.command('payment.configure', { consent: true, mode: 'test', secretKey: 'synthetic-pier-statement', webhookSecret: 'synthetic-pier-webhook' });
  const makeInvoice = async (customerId, invoiceDate, currency = 'USD') => {
    const order = await h.command('order.create', { customerId, shipTo: { country: 'US', state: 'CA' }, lines: [{ itemId: item.id, quantity: '1', price: '20' }] });
    await h.command('invoice.policy', { orderId: order.id, mode: 'prepay', reason: 'Reviewed prepay terms' });
    let invoice = await h.command('invoice.draft', { orderId: order.id, invoiceDate, terms: { kind: 'dueReceipt' }, currency,
      ...(currency === 'CAD' ? { usdRate: '0.75', unitPrices: [{ orderLineId: order.lines[0].id, price: '35' }], priceReason: 'Reviewed CAD price' } : {}) });
    invoice = await h.command('invoice.review', { invoiceId: invoice.id, version: invoice.version });
    return h.command('invoice.authorize', { invoiceId: invoice.id, version: invoice.version });
  };
  const invoice = await makeInvoice(customer.id, '2026-11-15');
  const cad = await makeInvoice(customer.id, '2026-12-01', 'CAD');
  const otherInvoice = await makeInvoice(otherCustomer.id, '2026-12-01');
  const creditInput = { invoiceId: invoice.id, kind: 'price', reason: 'Reviewed adjustment', lines: [{ invoiceLineId: invoice.lines[0].id, amount: '3' }] };
  let credit = await h.command('invoice.credit.draft', creditInput);
  credit = await h.command('invoice.credit.review', { creditId: credit.id, version: credit.version });
  credit = await h.command('invoice.credit.authorize', { creditId: credit.id, version: credit.version });
  const draftCredit = await h.command('invoice.credit.draft', creditInput);
  const currentInvoice = async () => (await h.state()).invoices.find(row => row.id === invoice.id);
  await h.command('invoice.payLink', { invoiceId: invoice.id, version: (await currentInvoice()).version });

  const pay = async amount => {
    const session = await h.command('payment.checkout', { invoiceId: invoice.id, version: (await currentInvoice()).version, amount });
    const checkout = checkouts.get(session.providerSessionId);
    const paymentId = `payment-${checkouts.size}`;
    Object.assign(checkout, { status: 'complete', payment_status: 'paid', payment_intent: {
      id: paymentId, object: 'payment_intent', metadata: checkout.metadata, livemode: false, currency: checkout.currency,
      amount: checkout.amount_total, amount_received: checkout.amount_total, status: 'succeeded',
    } });
    const settled = await h.command('payment.reconcile', { sessionId: session.id, version: session.version });
    assert.equal(settled.status, 'succeeded');
    return paymentId;
  };
  const firstPayment = await pay('5.25');
  const statementPayload = { kind: 'customer-statement', sourceId: customer.id };
  const statement = await h.command('print.generate', statementPayload);
  const pdfPath = doc => `/api/pier/sales-documents/${doc.id}.pdf`;
  const read = async doc => {
    const response = await h.request(pdfPath(doc));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    return Buffer.from(await response.arrayBuffer());
  };
  const before = await read(statement);
  // The parser can concatenate adjacent table cells without inserting spaces.
  const text = (await pdfText(before)).replace(/\s+/g, ' ').replace(/ · (USD|CAD)\s*(?=-?\d)/g, ' · $1 ');
  const profile = (await h.state()).customerProfiles.find(row => row.customerId === customer.id);
  assert.equal(profile.aging.USD['1-30'], '11.750000000000');
  assert.equal(profile.aging.CAD.current, '35.000000000000');
  assert.ok(text.includes(`As of: ${profile.asOf} UTC`));
  assert.ok(text.includes(`Invoice ${invoice.reference} · ${invoice.invoiceDate} · due ${invoice.dueDate} · USD 20.000000000000`));
  assert.ok(text.includes(`Applied credit ${credit.reference} · ${profile.asOf} · USD -3.000000000000`));
  assert.ok(text.includes(`Payment ${firstPayment} · ${profile.asOf} · USD -5.250000000000`));
  for (const row of profile.invoices) assert.ok(text.includes(`${row.reference} open balance · ${row.currency} ${row.balance}`));
  for (const [currency, buckets] of Object.entries(profile.aging)) {
    for (const [bucket, label] of [['current', 'Current'], ['1-30', '1–30 days'], ['31-60', '31–60 days'], ['61-90', '61–90 days'], ['over90', 'Over 90 days']]) {
      assert.ok(text.includes(`${currency} ${label}: ${buckets[bucket]}`));
    }
    assert.ok(text.includes(`${currency} outstanding: ${profile.balance[currency]}`));
  }
  assert.ok(text.includes(cad.reference));
  for (const reference of [otherInvoice.reference, otherCustomer.name, draftCredit.reference]) assert.ok(!text.includes(reference));
  assert.equal((await h.request(pdfPath(statement), { as: '' })).status, 401);
  const entry = await h.request('/auth/dev/enter?as=member', { as: '', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entry.status, 303);
  const member = entry.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
  assert.equal((await h.request(pdfPath(statement), { as: member })).status, 403);
  await h.command('print.generate', statementPayload, { as: member, error: 'FORBIDDEN' });
  const separateInstallation = await installation();
  try {
    const foreignCopy = await separateInstallation.request(pdfPath(statement));
    assert.equal((await foreignCopy.json()).error.code, 'NOT_FOUND');
  } finally {
    await separateInstallation.close();
  }

  const laterPayment = await pay('2.00');
  const updated = await h.command('print.generate', statementPayload);
  const updatedText = (await pdfText(await read(updated))).replace(/\s+/g, ' ');
  assert.ok(updatedText.includes(`Payment ${laterPayment}`));
  assert.ok(updatedText.includes('USD 1–30 days: 9.750000000000'));
  assert.ok(updatedText.includes('CAD Current: 35.000000000000'));
  assert.ok(!text.includes(laterPayment));
  await h.restart();
  assert.deepEqual(await read(statement), before);

  await pay('9.75');
  let postPaymentCredit = await h.command('invoice.credit.draft', creditInput);
  postPaymentCredit = await h.command('invoice.credit.review', { creditId: postPaymentCredit.id, version: postPaymentCredit.version });
  await h.command('invoice.credit.authorize', { creditId: postPaymentCredit.id, version: postPaymentCredit.version });
  const creditedStatement = await h.command('print.generate', statementPayload);
  assert.ok((await pdfText(await read(creditedStatement))).includes('USD Current: -3.000000000000'));
  const send = { documentId: creditedStatement.id, version: creditedStatement.version, recipient: 'buyer@example.test' };
  await h.command('print.send', send, { error: 'PAY_LINK' });
  const cadLink = await h.command('invoice.payLink', { invoiceId: cad.id, version: cad.version });
  const readyStatement = await h.command('print.generate', statementPayload);
  const sent = await h.command('print.send', { ...send, documentId: readyStatement.id, version: readyStatement.version });
  assert.equal(sent.pdf, readyStatement.pdf);
  assert.ok(sent.body.includes(cadLink.url));
  assert.equal(sent.rendered.lines.find(line => line.invoiceId === invoice.id).payNowUrl, undefined);
});

test('explicit quote and invoice PDF sends retain recipients and signed bounces become failed without resending',async t=>{
  const{generateKeyPairSync,sign}=await import('node:crypto'),{pdfText}=await import('./pdf-text.mjs');const mail=[];
  const h=await installation({bindings:{MAIL_PROVIDER:'sendgrid',MAIL_FROM:'sales@example.test',MAIL_API_KEY:'synthetic-pier-1'},outboundService:async request=>{mail.push(await request.json());return new Response(null,{status:202,headers:{'x-message-id':`synthetic-pier-${mail.length+1}`}})}});t.after(()=>h.close());const b=await basics(h);
  await h.command('business.save',{name:'Harbor Wholesale Supply',address:'30 Dock Road, San Francisco CA 94107',shipTo:{}});await h.command('sales.taxTable',{state:'CA',rate:'0',reason:'Owner reviewed test table'});
  let quote=await h.command('quote.create',{customerId:b.customer.id,shipTo:{state:'CA',country:'US'},lines:[{itemId:b.item.id,quantity:'1',price:'10'}]});quote=await h.command('quote.approve',{orderId:quote.id,version:quote.version,reason:'Owner approves exact PDF prices'});
  const sentQuote=await h.command('quote.send',{orderId:quote.id,version:quote.version,recipient:'buyer@example.test'});assert.equal((await h.state()).deliveries.find(d=>d.correspondenceId===sentQuote.id).phase,'sent');
  quote=await h.command('quote.accept',{orderId:quote.id,version:quote.version});await h.command('invoice.policy',{orderId:quote.id,mode:'prepay',reason:'Wholesale prepay'});
  let invoice=await h.command('invoice.draft',{orderId:quote.id});invoice=await h.command('invoice.review',{invoiceId:invoice.id,version:invoice.version});invoice=await h.command('invoice.authorize',{invoiceId:invoice.id,version:invoice.version});
  await h.command('payment.configure',{mode:'test',secretKey:'synthetic-pier-1',webhookSecret:'synthetic-pier-2',consent:true});const link=await h.command('invoice.payLink',{invoiceId:invoice.id,version:invoice.version});
  const generated=await h.command('print.generate',{kind:'invoice',sourceId:invoice.id}),send={documentId:generated.id,version:generated.version,recipient:'buyer@example.test'},commandId=crypto.randomUUID();
  const sentInvoice=await h.command('print.send',send,{commandId});await h.command('print.send',send,{commandId});assert.equal(mail.length,2);assert.equal(sentInvoice.recipient,'buyer@example.test');assert.equal(sentInvoice.pdf,generated.pdf);assert.ok((await pdfText(Buffer.from(generated.pdf,'base64'))).includes('Pay now'));assert.ok(sentInvoice.body.includes(link.url));
  assert.equal((await h.state()).deliveries.find(d=>d.correspondenceId===sentInvoice.id).phase,'sent');
  for(const[packet,doc]of[[mail[0],sentQuote],[mail[1],sentInvoice]]){assert.deepEqual(packet.personalizations[0].to,[{email:'buyer@example.test'}]);assert.equal(packet.attachments[0].content,doc.pdf);}
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});await h.command('print.delivery.configure',{version:0,provider:'sendgrid',verificationKey:keys.publicKey.export({type:'spki',format:'der'}).toString('base64'),consent:true});
  const events=[{sg_event_id:'synthetic-pier-7',sg_message_id:'synthetic-pier-3',email:'buyer@example.test',event:'bounce',timestamp:Math.floor(Date.now()/1000)}],raw=JSON.stringify(events),timestamp=String(Math.floor(Date.now()/1000)),signature=sign('sha256',Buffer.from(timestamp+raw),keys.privateKey).toString('base64');
  assert.equal((await h.request('/api/pier/print/delivery-events',{method:'POST',as:'',body:events})).status,401);
  const options={method:'POST',as:'',body:events,headers:{'x-twilio-email-event-webhook-timestamp':timestamp,'x-twilio-email-event-webhook-signature':signature}};
  assert.equal((await h.request('/api/pier/print/delivery-events',options)).status,200);assert.equal((await h.request('/api/pier/print/delivery-events',options)).status,200);
  const state=await h.state();assert.equal(state.deliveries.find(d=>d.correspondenceId===sentInvoice.id).phase,'failed');assert.equal(state.printMailEvents.length,1);assert.equal(mail.length,2);assert.equal(state.deliveries.find(d=>d.correspondenceId===sentQuote.id).phase,'sent');
  const statement=await h.command('print.generate',{kind:'customer-statement',sourceId:b.customer.id});assert.match(await pdfText(Buffer.from(statement.pdf,'base64')),/invoiced quantities/);const sentStatement=await h.command('print.send',{documentId:statement.id,version:statement.version,recipient:'buyer@example.test'});assert.ok(sentStatement.body.includes(link.url));assert.equal(mail.length,3);assert.equal((await h.state()).deliveries.find(d=>d.correspondenceId===sentStatement.id).phase,'sent');
  let credit=await h.command('invoice.credit.draft',{invoiceId:invoice.id,kind:'price',reason:'Reviewed adjustment after retained send',lines:[{invoiceLineId:invoice.lines[0].id,amount:'1.00'}]});credit=await h.command('invoice.credit.review',{creditId:credit.id,version:credit.version});await h.command('invoice.credit.authorize',{creditId:credit.id,version:credit.version});await h.command('print.send',{documentId:generated.id,version:generated.version,recipient:'buyer@example.test'},{error:'PAY_LINK'});await h.command('print.send',{documentId:statement.id,version:statement.version,recipient:'buyer@example.test'},{error:'PAY_LINK'});assert.equal(mail.length,3);
});
