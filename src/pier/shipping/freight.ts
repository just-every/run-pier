import { decimal, fail, format, fresh, get, requireRole, SCALE, text, type Context, type Row } from '../model';
import { packing } from '../floor/packing';
import { retainFreightBillOfLading } from './freight-bol';
import { freightAccessorials, freightClasses, freightTerms, type Pallet, type PalletFreight, type PalletManifest } from './freight-model';

function measured(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,5}(\.\d{1,2})?$/.test(value.trim()) || Number(value) <= 0)
    return fail('PALLET_MEASURE', 'Enter positive pallet weight in pounds and dimensions in inches, with up to two decimal places.');
  return format(decimal(value.trim(), true));
}

function manifest(pack: Row, input: any): PalletManifest {
  if (!Array.isArray(input) || !input.length || input.length > pack.cartons.length)
    return fail('PALLET_CARTONS', 'Enter at least one pallet and assign each carton to one pallet.');
  const cartonWeights = new Map<number, bigint>(pack.cartons.map((carton: Row) => [carton.number, decimal(carton.weight)]));
  let gross = 0n, net = 0n;
  const pallets: Pallet[] = input.map(pallet => {
    if (!Array.isArray(pallet?.cartons) || !pallet.cartons.length || pallet.cartons.length > cartonWeights.size)
      return fail('PALLET_CARTONS', 'Assign each packed carton to exactly one pallet, and put at least one carton on every pallet.');
    const cartonWeight = pallet.cartons.reduce((weight: bigint, number: number) => {
      const next = cartonWeights.get(number);
      if (next === undefined) return fail('PALLET_CARTONS', 'Assign each packed carton to exactly one pallet.');
      cartonWeights.delete(number);
      return weight + next;
    }, 0n);
    const weight = measured(pallet.weight), loaded = decimal(weight);
    if (loaded < cartonWeight) fail('PALLET_WEIGHT', 'The loaded pallet weight must cover the weight of its cartons.');
    gross += loaded;
    net += cartonWeight;
    return { cartons: [...pallet.cartons].sort((a, b) => a - b), weight, length: measured(pallet.length), width: measured(pallet.width), height: measured(pallet.height) };
  });
  if (cartonWeights.size) fail('PALLET_CARTONS', 'Assign every packed carton to a pallet.');
  return { pallets, grossWeight: format(gross), cartonWeight: format(net) };
}

export async function freightCommand(c: Context, type: string, p: any): Promise<Row> {
  requireRole(c, type === 'shipping.freight.save' ? [] : ['warehouse']);
  const pack = get(c.s, 'packs', p.packId);
  const freight = pack.palletFreight as PalletFreight | undefined;
  if (type === 'shipping.freight.pickup' && freight?.pickedUpAt && pack.shipmentId) return pack;
  if (pack.status !== 'packed') fail('PACK_STATE', 'Choose a packed order awaiting pickup.');
  fresh(pack, p.version);

  if (type === 'shipping.freight.pickup') {
    if (!freight) return fail('FREIGHT_STATE', 'Save the pallet manifest and carrier quote before confirming pickup.');
    packing(c, 'pack.dispatch', { waveId: pack.waveId, orderId: pack.orderId, shipmentReference: freight.proNumber }, true);
    freight.pickedUpAt = c.now;
    freight.pickedUpBy = c.actor.id;
    const shipment = get(c.s, 'shipments', pack.shipmentId);
    shipment.palletFreight = { carrier: freight.carrier, proNumber: freight.proNumber, palletCount: freight.pallets.length, pickedUpAt: freight.pickedUpAt };
    return pack;
  }

  if (pack.cartons.some((carton: Row) => carton.externalTracking) || c.s.shippingJobs.some(job => job.packId === pack.id))
    fail('SHIPPING_EXISTS', 'This pack already has parcel shipping records.');
  if (type === 'shipping.freight.discardDraft') {
    if (freight || !pack.palletManifest) fail('FREIGHT_STATE', 'Only an unquoted pallet manifest can be discarded.');
    delete pack.palletManifest;
    pack.version++;
    return pack;
  }
  if (pack.privacyErasedAt) fail('FREIGHT_STATE', 'This freight record was erased.');
  if (type === 'shipping.freight.pack') {
    if (freight) fail('FREIGHT_STATE', 'The owner must review manifest changes after saving the quote.');
    pack.palletManifest = manifest(pack, p.pallets);
    pack.version++;
    return pack;
  }
  const quote = decimal(p.quoteUsd);
  if (quote % (SCALE / 100n)) fail('FREIGHT_QUOTE', 'Enter the carrier quote in USD to the nearest cent.');
  const scac = text(p.scac, 'Carrier SCAC').toUpperCase();
  if (!/^[A-Z]{2,4}$/.test(scac)) fail('FREIGHT_SCAC', 'Enter the carrier SCAC (2 to 4 letters).');
  const pickupDate = text(p.pickupDate, 'Scheduled pickup date'), date = Date.parse(pickupDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || !Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== pickupDate)
    fail('FREIGHT_DATE', 'Enter a valid scheduled pickup date.');
  if (!freightClasses.includes(p.freightClass)) fail('FREIGHT_CLASS', 'Choose an NMFC freight class.');
  if (!freightTerms.includes(p.terms)) fail('FREIGHT_TERMS', 'Choose the carrier’s freight charge terms.');
  const accessorials = p.accessorials ?? [];
  if (!Array.isArray(accessorials) || accessorials.some(value => !freightAccessorials.includes(value)))
    fail('FREIGHT_ACCESSORIALS', 'Choose from the supported freight accessorials.');

  const record: PalletFreight = {
    ...manifest(pack, p.pallets),
    carrier: text(p.carrier, 'Carrier'),
    quoteUsd: format(quote),
    scac,
    proNumber: text(p.proNumber, 'PRO number'),
    pickupDate,
    shipFrom: text(p.shipFrom, 'Ship from name and address'),
    shipTo: text(p.shipTo, 'Ship to name and address'),
    terms: p.terms,
    billTo: p.terms === 'Third party' ? text(p.billTo, 'Third-party bill-to name and address') : '',
    commodity: text(p.commodity, 'Commodity description'),
    nmfc: text(p.nmfc, 'NMFC number'),
    freightClass: p.freightClass,
    accessorials: freightAccessorials.filter(value => accessorials.includes(value)),
    recordedAt: c.now,
    recordedBy: c.actor.id,
    pickedUpAt: null,
    pickedUpBy: null,
  };
  pack.palletFreight = record;
  delete pack.palletManifest;
  pack.version++;
  await retainFreightBillOfLading(c, pack, record);
  return pack;
}
