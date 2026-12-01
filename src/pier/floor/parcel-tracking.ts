export const PARCEL_TRACKING_FIELD_LIMIT = 120;
export type ExternalParcelTracking = { source: 'external'; carton: number; carrier: string; trackingCode: string };

export function externalParcelTracking(tracking: { source?: string }[] = []) {
  return tracking.filter((entry): entry is ExternalParcelTracking => entry.source === 'external');
}
