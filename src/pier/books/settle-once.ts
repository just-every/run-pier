// What a person does about a sale or a refund that Pier does not enter. Stall's export may have entered it, may still do so,
// or a person has. Every way must end with one entry, also when an export is recorded later.

/** `number` is the name Stall's export gives the sale in Pantry. `tell` is set while the shop can still tell Pier the amount. */
export function settleSale(number?: string, tell = false) {
  return `Look in Pantry first for ${number ? `invoice ${number}, or for this sale entered by hand` : 'this sale'}. If it is there, choose Skip. ${tell ? 'If your Stall can tell Pier what was paid, say it there; Pier prepares the entry again on the next sync. ' : ''}If Stall’s export enters your shop’s sales of that day, record it now and look again. Never record it for a day on which Pier entered sales: they would count twice. ${tell ? 'If neither is so' : 'Only if no export will bring it'}, look up in Stall what was paid, enter it in Pantry yourself${number ? ` as invoice ${number}` : ''} and choose Skip. One entry is for the whole sale, not for each parcel.`;
}
export const SETTLE_CREDIT = 'look in Pantry for that credit first. If it is there, choose Skip. If Stall’s export enters your shop’s sales of the day of the refund, record it now and look again. Only if no export will bring it, credit it in Pantry yourself, once, and choose Skip.';
