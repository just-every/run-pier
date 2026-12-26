// What a person does about a sale or a refund that Pier does not enter. Stall's export may have entered it, may still do so,
// or a person has. Every way must end with one entry, also when an export is recorded later.

/** `number` is the name Stall's export gives the sale in Pantry. `tell` is set while the shop can still tell Pier the amount. */
export function settleSale(number?: string, tell = false) {
  const lookup = number ? `invoice ${number} and any entry by hand` : 'this sale';
  const ask = tell ? ' If the shop can tell Pier what was paid, do that and check again after sync.' : '';
  return `Look in Pantry for ${lookup}. Verify the full sale ID and every parcel. If the whole sale is there once, choose Skip. Check the original sale day under Books, Ledger connection. Stop for the bookkeeper on a mixed day, partial entry or duplicate.${ask} Only if neither Pier nor the export will enter it, check the receipt and enter the whole sale once${number ? ` as invoice ${number}` : ''}, then choose Skip.`;
}
export const SETTLE_CREDIT = 'follow the original sale, even when the refund came after a change of recorder. Match the refund ID to its exact sale and every related credit in Pantry. Equal amounts can belong to different refunds. Choose Skip only for a confirmed entry. If any link is missing, duplicated or wrong, stop for the bookkeeper. Never repeat a refund.';
