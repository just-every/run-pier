export const freightClasses = ['50', '55', '60', '65', '70', '77.5', '85', '92.5', '100', '110', '125', '150', '175', '200', '250', '300', '400', '500'];
export const freightAccessorials = ['Liftgate', 'Residential', 'Appointment', 'Inside delivery'];
export const freightTerms = ['Prepaid', 'Collect', 'Third party'];

export type Pallet = {
  cartons: number[];
  weight: string;
  length: string;
  width: string;
  height: string;
};

export type PalletManifest = {
  pallets: Pallet[];
  grossWeight: string;
  cartonWeight: string;
};

export type PalletFreight = PalletManifest & {
  carrier: string;
  quoteUsd: string;
  scac: string;
  proNumber: string;
  pickupDate: string;
  shipFrom: string;
  shipTo: string;
  terms: string;
  billTo: string;
  commodity: string;
  nmfc: string;
  freightClass: string;
  accessorials: string[];
  recordedAt: string;
  recordedBy: string;
  pickedUpAt: string | null;
  pickedUpBy: string | null;
};
