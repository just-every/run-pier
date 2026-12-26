import type { Bindings } from '../../auth.server';
import { available, decimal, fail, format, fresh, get, id, item, min, Problem, requireRole, row, text, type Context, type Row } from '../model';
import { activeRule } from '../routing';
import { orders, orderView } from '../orders';
import { preparePublication, publicationTargets } from './publications';
import { channelOrderDiagnoses, intakeStock, orderListing, stockAtIntake } from './oversell';
import { priceUnpricedLines } from '../pricing';
import { seal } from './secrets';
import { recordChannelCharges } from '../channel-payment';
import { hasStallBuyerCopy } from './adapters/stall';
import type { ChannelOrder, Listing } from './adapters/types';

function match(c: Context, listing: Row) {
  if (listing.itemId) return;
  const found = c.s.items.filter(i => !i.archived && i.sku === listing.sku);
  if (found.length === 1) { listing.itemId = found[0].id; listing.matchedBy = 'SKU'; }
}
/** What keeps this order from a Pier order, or null once it has one. `keep` is called before anything changes. */
function importOrder(c: Context, channel: Row, incoming: Row, keep: () => void): string | null {
  const source = incoming.source as ChannelOrder;
  if (!source.lines.length) return 'The channel sent this order without any lines.';
  for (const line of source.lines) {
    try { decimal(line.quantity, true); if (line.price !== undefined) decimal(line.price); }
    catch { return `Pier cannot use the quantity ${line.quantity}${line.price === undefined ? '' : ` at price ${line.price}`} sent for ${line.sku || line.externalId}.`; }
  }
  if (source.reservationId) {
    const existing = c.s.orders.find(o => o.id === source.reservationId);
    if (!existing) return 'Stall reserved this order in another Pier installation. Reconnect the original stock system.';
    const sku = (line: any) => c.s.items.find(i => i.id === line.itemId)?.sku;
    for (const line of source.lines) {
      // Stall reserves one line in two when its discount does not divide evenly.
      const reserved = existing.lines.filter((x: any) => sku(x) === line.sku).reduce((n: bigint, x: any) => n + decimal(x.quantity), 0n);
      if (reserved !== decimal(line.quantity)) return `Stall sold ${line.quantity} of ${line.sku}, but its order in Pier holds ${format(reserved)}.`;
    }
    keep();
    Object.assign(existing, { channel: channel.provider, channelId: channel.id, channelOrderId: source.externalId, channelReference: source.reference });
    // A reservation made before Stall sent prices takes the prices Stall charged.
    const charged = existing.lines.filter((x: any) => x.price === null).flatMap((x: any) => {
      const price = source.lines.find(l => l.sku === sku(x))?.price;
      return price === undefined ? [] : [{ orderLineId: x.id, price }];
    });
    if (charged.length) priceUnpricedLines(c, existing, charged, 'channel');
    recordChannelCharges(c, existing, source);
    incoming.orderId = existing.id; incoming.reservedAt = existing.createdAt; incoming.version++;
    return null;
  }
  const lines = source.lines.map(line => ({ ...line, listing: orderListing(c.s, channel.id, line) }));
  if (source.currency !== 'USD') return 'Currency needs review: only USD orders can reserve stock.';
  if (lines.some(l => !l.listing?.itemId)) return 'Awaiting SKU match. Each order line needs one unambiguous listing before stock can be reserved.';
  keep();
  let customer = c.s.parties.find(p => p.channelId === channel.id && p.channelCustomer === source.customer);
  if (!customer) customer = row(c, 'parties', { name: source.customer || channel.name, kind: 'customer', channelId: channel.id, channelCustomer: source.customer });
  const stock = lines.map(line => intakeStock(c.s, channel, line.listing!, source.channelLocation));
  const order = orders(c, 'order.create', { customerId: customer.id, warehouse: channel.warehouse, channelId:channel.id,shipTo:source.shipTo,channelLocation:source.channelLocation, currency: 'USD', channel: channel.provider, lines: lines.map(l => ({ itemId: l.listing!.itemId, quantity: l.quantity, ...(l.price !== undefined ? { price: l.price } : {}) })) })!;
  const saved = get(c.s, 'orders', order.id);
  Object.assign(saved, { channelId: channel.id, channelOrderId: source.externalId, channelReference: source.reference });
  incoming.stockAtIntake = stockAtIntake(stock, orderView(c, saved).lines, saved.routing?.reserveWarehouses ?? []);
  incoming.orderId = order.id; incoming.reservedAt = c.now; incoming.version++;
  return waitingRoute(saved);
}
const waitingRoute = (order: Row): string | null => order.routing?.status === 'waiting' ? order.routing.reason : null;
/** Each waiting order stands alone: one that Pier refuses leaves nothing behind, keeps its
 * reason and is tried again on the next read. Rows read before this call may be replaced. */
function importOrders(c: Context, channelId: string, refused = new Map<string, string>()) {
  let before: Context['s'] | undefined;
  const waiting = c.s.channelOrders.filter(o => o.channelId === channelId && !o.orderId).map(o => o.id);
  for (let next = 0; next < waiting.length; next++) {
    const orderId = waiting[next];
    if (refused.has(orderId)) continue;
    const incoming = get(c.s, 'channelOrders', orderId);
    if (incoming.orderId) continue;
    try { incoming.problem = importOrder(c, get(c.s, 'channels', channelId), incoming, () => { before ??= structuredClone(c.s); }); }
    catch (error) {
      if (!(error instanceof Problem)) throw error;
      refused.set(orderId, error.message);
      // Start again from the state before the first import, without the refused order.
      Object.assign(c.s, structuredClone(before)); next = -1;
    }
  }
  for (const [orderId, reason] of refused) get(c.s, 'channelOrders', orderId).problem = reason;
}
export async function channels(c: Context, type: string, p: any, env: Bindings): Promise<Row | undefined> {
  if (!type.startsWith('channel.')) return;
  if (type === 'channel.save') {
    requireRole(c, []);
    const old = p.id ? get(c.s, 'channels', p.id) : undefined;
    if (old) fresh(old, p.version);
    if (!['stall','woocommerce','shopify','amazon'].includes(p.provider)) fail('CHANNEL', 'Choose a supported channel.');
    let url: URL;
    try { url = new URL(p.baseUrl); } catch { return fail('CHANNEL_URL', 'Enter the store API origin.'); }
    const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) fail('CHANNEL_URL', 'Use HTTPS, or HTTP on localhost, without credentials in the URL.');
    if (old && (old.provider !== p.provider || old.baseUrl !== url.href.replace(/\/$/, ''))) fail('CHANNEL', 'Create another connection to change the provider or store address.');
    if (!c.s.locations.some(l => l.kind === 'bin' && l.warehouse === p.warehouse)) fail('WAREHOUSE', 'Choose the warehouse to publish and reserve.');
    const data = { name: text(p.name), provider: p.provider, baseUrl: url.href.replace(/\/$/, ''), warehouse: text(p.warehouse), buffer: format(decimal(p.buffer ?? '0')), enabled: p.enabled !== false, approvedBy: c.actor.id };
    const channel = old ? Object.assign(old, data, { version: old.version + 1 }) : row(c, 'channels', data);
    if (p.credentials && Object.keys(p.credentials).length) c.channelSecrets = [{ channelId: channel.id, secret: await seal(env, channel.id, p.credentials) }];
    else if (!old) fail('CREDENTIALS', 'Enter the credentials for this connection.');
    return channel;
  }
  if (type === 'channel.hold') {
    requireRole(c, []);
    item(c.s, p.itemId);
    let remaining = decimal(p.quantity, true);
    const allocations = [];
    for (const loc of c.s.locations.filter(l => l.kind === 'bin' && l.warehouse === p.warehouse)) {
      const take = min(remaining, available(c.s, p.itemId, loc.id));
      if (take > 0n) { allocations.push({ locationId: loc.id, quantity: take.toString() }); remaining -= take; }
    }
    if (remaining) fail('HOLD_STOCK', 'The hold exceeds unreserved sellable stock in this warehouse.');
    return row(c, 'channelHolds', { itemId: p.itemId, warehouse: text(p.warehouse), quantity: format(decimal(p.quantity)), reason: text(p.reason), allocations, approvedBy: c.actor.id });
  }
  if (type === 'channel.release') {
    requireRole(c, []);
    const hold = get(c.s, 'channelHolds', p.holdId); fresh(hold, p.version);
    hold.releasedAt = c.now; hold.version++; return hold;
  }
  if (type === 'channel.match') {
    requireRole(c, []);
    const listing = get(c.s, 'channelListings', p.listingId); fresh(listing, p.version);
    const channel = get(c.s, 'channels', listing.channelId);
    if (c.s.channelOrders.some(o => o.orderId && o.channelId === channel.id && (o.stockAtIntake
      ? o.stockAtIntake.some((snapshot: any) => snapshot.listingId === listing.id)
      : (o.source as ChannelOrder).lines.some(l => (l.listingExternalId ?? l.externalId) === listing.externalId || (!l.listingExternalId && l.sku && l.sku === listing.sku)))))
      fail('CHANNEL_MATCH', 'An imported order already uses this listing. Keep its established SKU mapping.');
    listing.itemId = item(c.s, p.itemId).id; listing.matchedBy = 'Owner'; listing.version++;
    importOrders(c, channel.id); return get(c.s, 'channelListings', listing.id);
  }
  if (type === 'channel.resync') {
    requireRole(c, []);
    const incoming = get(c.s, 'channelOrders', p.channelOrderId);
    const order = incoming.orderId && c.s.orders.find(row => row.id === incoming.orderId);
    const repair = order && channelOrderDiagnoses(c, incoming, order).find(line => line.orderLineId === p.orderLineId)?.resync;
    if (!repair || repair.reviewKey !== p.reviewKey) fail('CHANNEL_REVIEW', 'Stock evidence changed. Review the current channel order before resyncing.');
    return { id: incoming.id, version: incoming.version, channelId: incoming.channelId, ...repair };
  }
  if (type === 'channel.stallAmounts') {
    requireRole(c, []);
    const channel = get(c.s, 'channels', p.channelId); fresh(channel, p.version);
    if (!channel.stallLink) fail('CHANNEL', 'Create Stall\'s key to Pier first.');
    if (typeof p.allowed !== 'boolean') fail('CHANNEL', 'Choose whether this shop may say what was paid.');
    channel.stallLink = { ...channel.stallLink, amounts: p.allowed ? { approvedBy: c.actor.id, approvedAt: c.now } : null };
    channel.version++;
    return channel;
  }
  if (type === 'channel.stallLink' || type === 'channel.stallUnlink') {
    requireRole(c, []);
    const channel = get(c.s, 'channels', p.channelId); fresh(channel, p.version);
    if (channel.provider !== 'stall') fail('CHANNEL', 'Only a Stall connection takes a key to Pier.');
    if (type === 'channel.stallUnlink') channel.stallLink = null;
    else {
      // Pier keeps only the key's hash; the key itself is shown once to the owner (api.ts).
      if (!/^[a-f0-9]{64}$/.test(String(p.keyHash))) fail('CHANNEL_INTERNAL', 'Pier creates Stall keys itself.');
      if (get(c.s, 'parties', p.customerId).kind !== 'customer') fail('CUSTOMER', 'Choose the Pier customer that Stall\'s shop orders belong to.');
      channel.stallLink = { keyHash: p.keyHash, customerId: p.customerId, createdAt: c.now, createdBy: c.actor.id,
        // The owner's yes was given to this shop and outlives a change of its key.
        amounts: channel.stallLink?.amounts ?? null };
    }
    channel.version++;
    return channel;
  }
  // These commands are admitted only by the connector transport, never accepted from a client.
  if (!c.backgroundPolicy || c.backgroundPolicy.collection !== 'channels' || c.backgroundPolicy.id !== p.channelId) fail('CHANNEL_INTERNAL', 'Pier records channel traffic itself.');
  const channel = get(c.s, 'channels', p.channelId);
  if (type === 'channel.ingest') {
    for (const source of p.listings as Listing[]) {
      let listing = c.s.channelListings.find(l => l.channelId === channel.id && l.externalId === source.externalId);
      if (!listing) listing = row(c, 'channelListings', { ...source, channelId: channel.id, itemId: null, publishedQuantity: null, pendingSince: c.now });
      else { Object.assign(listing, source); delete listing.orderOnly; }
      match(c, listing);
    }
    const refused = new Map<string, string>();
    for (const source of p.orders as ChannelOrder[]) {
      const prior = c.s.channelOrders.find(o => o.channelId === channel.id && o.externalId === source.externalId);
      if (prior?.orderId) {
        if (channel.provider === 'stall') {
          const order = get(c.s, 'orders', prior.orderId);
          try {
            if (source.reservationId !== order.id) fail('CHANNEL_PAYMENT', 'The shop payment points to a different reservation.');
            recordChannelCharges(c, order, source);
            prior.problem = waitingRoute(order);
          } catch (error) {
            if (!(error instanceof Problem)) throw error;
            prior.problem = error.message;
          }
        }
        continue;
      }
      // Sync cannot erase a legacy buyer copy or move it to another reservation.
      if (prior && channel.provider === 'stall' && hasStallBuyerCopy(prior.source) && prior.source.reservationId !== source.reservationId) {
        refused.set(prior.id, 'Stall changed the reservation for an order with retained customer data. Review the original order before linking.');
        continue;
      }
      for (const line of source.lines) {
        const externalId = line.listingExternalId ?? line.externalId;
        if (!c.s.channelListings.some(l => l.channelId === channel.id && (l.externalId === externalId || (!line.listingExternalId && l.sku && l.sku === line.sku)))) {
          row(c, 'channelListings', { channelId: channel.id, externalId, sku: line.sku, title: `Order ${source.reference} line`, itemId: null, publishedQuantity: null, pendingSince: c.now, orderOnly: true });
        }
      }
      // An order still waiting is tried again with what the channel says now.
      if (prior) prior.source = channel.provider === 'stall' ? { ...source, customer: prior.source.customer } : source;
      else row(c, 'channelOrders', { channelId: channel.id, externalId: text(source.externalId), reference: text(source.reference), source, orderId: null });
    }
    importOrders(c, channel.id, refused);
    return Object.assign(get(c.s, 'channels', channel.id), { lastReceivedAt: c.now, problem: null });
  }
  if (type === 'channel.publicationPrepare') {
    const listing = get(c.s, 'channelListings', p.listingId);
    if (listing.channelId !== channel.id) fail('CHANNEL', 'Listing belongs to another channel.');
    const publication = preparePublication(c.s, channel, listing, p.locationId ?? null, c.now);
    if (!publication) fail('CHANNEL_MAPPING', 'Publication mapping changed. Review current routing.');
    return { ...publication, version: listing.version };
  }
  if (type === 'channel.published') {
    const listing = get(c.s, 'channelListings', p.listingId);
    if (listing.channelId !== channel.id) fail('CHANNEL', 'Listing belongs to another channel.');
    if (p.publicationId) {
      const publication = listing.publications?.find((entry: any) => entry.id === p.publicationId);
      if (!publication || publication.quantity !== p.quantity) fail('CHANNEL_PUBLICATION', 'Publication identity or quantity differs.');
      const rule = activeRule(c.s, `channel:${channel.id}`);
      if (rule && c.automationActors?.[rule.activatedBy] !== 'owner') fail('CHANNEL_AUTHORITY', 'The routing approval no longer has current-owner authority.');
      if (!publicationTargets(c.s, channel, listing).some(target => target.key === publication.key)) fail('CHANNEL_MAPPING', 'Publication mapping or quantity changed before confirmation.');
      Object.assign(publication, { status: 'accepted', acceptedAt: c.now, acceptanceMs: p.acceptanceMs, problem: null });
    }
    if (!p.publicationId) {
      if (p.reviewed && !publicationTargets(c.s, channel, listing).some(target => target.key === p.target?.key))
        fail('CHANNEL_MAPPING', 'Publication mapping or quantity changed before confirmation.');
      listing.acceptedTarget = p.target ?? null;
    }
    Object.assign(listing, { publishedQuantity: p.publicationId && activeRule(c.s, `channel:${channel.id}`)?.mode === 'channel-location' ? null : p.quantity, acceptedAt: c.now, acceptanceMs: p.acceptanceMs, problem: null, stockProblemAt: null, pendingSince: c.now, version: listing.version + 1 });
    return listing;
  }
  if (type === 'channel.failed') {
    if (p.listingId) {
      const listing = get(c.s, 'channelListings', p.listingId);
      if (listing.channelId !== channel.id) fail('CHANNEL', 'Listing belongs to another channel.');
      if (p.publicationId) {
        const publication = listing.publications?.find((entry: any) => entry.id === p.publicationId);
        if (publication) { publication.status = 'uncertain'; publication.problem = text(p.problem); }
      }
      listing.problem = text(p.problem); listing.stockProblemAt = c.now; listing.version++;
    } else { channel.problem = text(p.problem); channel.failedAt = c.now; }
    return channel;
  }
}
