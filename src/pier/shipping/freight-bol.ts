import { fail, get, row, type Context, type Row, type State } from '../model';
import { billOfLadingPDF } from '../print/bol';
import { freightFields } from '../print/freight-fields';
import { documentKinds, mergeText, templateFor } from '../print/templates';
import type { PalletFreight } from './freight-model';

async function render(s: State, pack: Row, freight: PalletFreight, template?: Row) {
  const order = get(s, 'orders', pack.orderId);
  const from = freight.shipFrom.split('\n');
  const company = { name: from[0], address: from.slice(1).join('\n') };
  const reference = `BOL-${pack.id}`;
  const title = template?.title ?? documentKinds['bill-of-lading'];
  const merged = { title, reference, company: company.name, recipient: freight.shipTo.split('\n')[0], total: '', dueDate: '', payNowUrl: '' };
  const particulars: Record<string, string> = {
    carrier: freight.carrier,
    scac: freight.scac,
    proNumber: freight.proNumber,
    pickupDate: freight.pickupDate,
    shipFrom: freight.shipFrom,
    shipTo: freight.shipTo,
    billTo: freight.billTo,
    commodity: freight.commodity,
    nmfc: freight.nmfc,
    freightClass: freight.freightClass,
    freightTerms: freight.terms,
    palletCount: String(freight.pallets.length),
    handlingType: 'Pallet',
    packageCount: String(pack.cartons.length),
    packageType: 'Carton',
    weight: freight.grossWeight,
    netWeight: freight.cartonWeight,
    palletSlip: 'Y',
    accessorials: freight.accessorials.join(', '),
  };
  const fields = [
    ...freightFields.map(([key, label]) => ({ label, value: particulars[key] ?? '' })),
    { label: 'Bill of lading number', value: reference },
    { label: 'Customer order number', value: order.reference },
    ...freight.pallets.map((pallet, i) => ({
      label: `Pallet ${i + 1}`,
      value: `Cartons ${pallet.cartons.join(', ')} · ${pallet.weight} lb · ${pallet.length} × ${pallet.width} × ${pallet.height} in`,
    })),
  ];
  const input = {
    title: mergeText(title, merged), reference: freight.proNumber, recordVersion: pack.version, templateVersion: template?.version ?? 0,
    company, terms: mergeText(template?.terms ?? '', merged), footer: mergeText(template?.footer ?? '', merged),
    logo: template?.logo ?? true, logoBase64: template?.logo ? template.logoBase64 : undefined,
    fields, lines: [],
  };
  const pdf = await billOfLadingPDF(input).catch(error => fail(error.code ?? 'DOCUMENT_RENDER', error.message || 'The bill of lading could not be generated.'));
  return { pdf, input, merged, filename: `${reference}.pdf` };
}

export async function retainFreightBillOfLading(c: Context, pack: Row, freight: PalletFreight) {
  const template = templateFor(c, 'bill-of-lading');
  const { pdf, input, merged, filename } = await render(c.s, pack, freight, template);
  const document = row(c, 'salesDocuments', {
    kind: 'bill-of-lading', recordId: pack.id, sourceKind: 'packs', recordVersion: pack.version,
    templateId: template.id, templateVersion: template.version, snapshot: { id: pack.id, version: pack.version },
    rendered: input, pdf, filename, recipient: null,
    subject: mergeText(template.emailSubject, merged), body: mergeText(template.emailBody, merged), createdBy: c.actor.id,
  });
  pack.freightBolId = document.id;
}

export async function freightBillOfLading(s: State, pack: Row): Promise<Response> {
  const retained = pack.freightBolId ? get(s, 'salesDocuments', pack.freightBolId) : undefined;
  if (pack.privacyErasedAt || retained?.privacyErasedAt)
    return new Response('This private freight record was erased.', { status: 410, headers: { 'cache-control': 'no-store' } });
  const freight = pack.palletFreight as PalletFreight | undefined ??
    fail('FREIGHT_STATE', 'Save the pallet manifest and carrier quote before opening its bill of lading.');
  const { pdf, filename } = retained ?? await render(s, pack, freight, s.businessTemplates.find(row => row.kind === 'bill-of-lading'));
  return new Response(Uint8Array.from(atob(pdf), char => char.charCodeAt(0)), { headers: {
    'content-type': 'application/pdf', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-disposition': `inline; filename="${filename}"`,
  } });
}
