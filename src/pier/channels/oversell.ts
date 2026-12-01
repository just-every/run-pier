import { canonicalJson, sha256 } from '../import-kit';
import { decimal, format, type Context, type Row, type State } from '../model';
import { orderView } from '../orders';
import { activeRule } from '../routing';
import type { ChannelOrder } from './adapters/types';
import { publicationTargets } from './publications';

type SourceLine = ChannelOrder['lines'][number];
type Target = ReturnType<typeof publicationTargets>[number];
type Publication = Pick<Target, 'locationId' | 'warehouses' | 'quantity'> & { id: string | null; acceptedAt: string };
type Intake = ReturnType<typeof intakeStock> & { orderLineId: string; backorder: string; stale: boolean };

export function orderListing(s: State, channelId: string, line: SourceLine) {
  const listings = s.channelListings.filter(listing => listing.channelId === channelId);
  return listings.find(listing => listing.externalId === line.externalId)
    ?? listings.find(listing => line.sku && listing.sku === line.sku);
}

function orderTarget(s: State, channel: Row, listing: Row, location?: string) {
  if (listing.orderOnly) return;
  const targets = publicationTargets(s, channel, listing);
  if (activeRule(s, `channel:${channel.id}`)?.mode === 'channel-location' || location)
    return targets.find(target => target.locationId === location);
  return targets[0];
}

function sameWarehouses(a: string[], b: string[]) {
  return a.length === b.length && a.every(warehouse => b.includes(warehouse));
}

function sameScope(target: Target, previous: Target) {
  return target.locationId === previous.locationId && target.itemId === previous.itemId
    && target.inventoryItemId === previous.inventoryItemId && sameWarehouses(target.warehouses, previous.warehouses);
}

export function intakeStock(s: State, channel: Row, listing: Row, location?: string) {
  const target = orderTarget(s, channel, listing, location);
  const history = (listing.publications ?? []) as (Target & { id: string; status: string; acceptedAt: string | null; problem: string | null; attemptedAt: string })[];
  const attempts = target ? history.filter(publication => sameScope(target, publication)) : [];
  const accepted = attempts.findLast(publication => publication.status === 'accepted' && publication.acceptedAt);
  const latest = attempts.at(-1);
  const acceptedStock: Publication | null = accepted && accepted.acceptedAt
    ? { id: accepted.id, locationId: accepted.locationId, warehouses: accepted.warehouses, quantity: accepted.quantity, acceptedAt: accepted.acceptedAt }
    : channel.provider !== 'shopify' && listing.acceptedAt && listing.publishedQuantity !== null && listing.publishedQuantity !== undefined
      ? { id: null, locationId: listing.acceptedTarget?.locationId ?? null, warehouses: listing.acceptedTarget?.warehouses ?? [], quantity: listing.publishedQuantity, acceptedAt: listing.acceptedAt }
      : null;
  const comparable = !!target && (channel.provider === 'shopify' ? !!accepted : !!listing.acceptedTarget && sameScope(target, listing.acceptedTarget));
  const updateProblem = channel.provider === 'shopify'
    ? latest?.status === 'uncertain' && latest.problem ? { id: latest.id, at: latest.attemptedAt, message: latest.problem } : null
    : listing.problem && listing.stockProblemAt ? { id: null, at: listing.stockProblemAt, message: listing.problem as string } : null;
  return {
    listingId: listing.id, externalId: listing.externalId as string, sku: listing.sku as string,
    matchedBy: (listing.matchedBy ?? null) as string | null, itemId: listing.itemId as string,
    target, accepted: acceptedStock, comparable, updateProblem,
  };
}

export function shortAtIntake(stock: ReturnType<typeof intakeStock>, line: Row, order: Row): Intake {
  const { target, accepted, comparable } = stock;
  const stale = decimal(line.backorder) > 0n && !!target && !!accepted && comparable
    && sameWarehouses(target.warehouses, order.routing?.reserveWarehouses ?? [])
    && order.lines.filter((other: Row) => other.itemId === line.itemId).length === 1
    && decimal(target.quantity) < decimal(line.quantity) && decimal(accepted.quantity) >= decimal(line.quantity);
  return { ...stock, orderLineId: line.id, backorder: line.backorder, stale };
}

export function channelOrderDiagnoses(c: Context, incoming: Row, order: Row) {
  const channel = c.s.channels.find(row => row.id === incoming.channelId);
  const source = incoming.source as ChannelOrder;
  if (!channel) return [];
  const rule = activeRule(c.s, `channel:${channel.id}`);
  const authorized = channel.enabled && c.automationActors?.[channel.approvedBy] === 'owner'
    && (!rule || c.automationActors?.[rule.activatedBy] === 'owner');
  return (orderView(c, order).lines as Row[]).flatMap((line, index) => {
    if (decimal(line.backorder) <= 0n) return [];
    const intake = (incoming.stockAtIntake as Intake[] | undefined)?.find(record => record.orderLineId === line.id);
    // Older imports have no recorded admission snapshot. Reuse the mapping
    // only when the native line and the retained source still agree.
    const sourceLine = !source.reservationId ? source.lines[index] : undefined;
    const listing = intake ? c.s.channelListings.find(row => row.id === intake.listingId && row.channelId === channel.id)
      : sourceLine && orderListing(c.s, channel.id, sourceLine);
    const current = listing?.itemId === line.itemId ? intakeStock(c.s, channel, listing!, source.channelLocation) : null;
    const target = current?.target;
    const reservations = c.s.reservations.filter(row => row.orderId === order.id && row.orderLineId === line.id).map(row => ({
      id: row.id, orderId: row.orderId, itemId: row.itemId, locationId: row.locationId, quantity: format(BigInt(row.quantity)),
    }));
    const scope = new Set(c.s.locations.filter(location => target?.warehouses.includes(location.warehouse)).map(location => location.id));
    const competingReservations = c.s.reservations
      .filter(row => row.orderId !== order.id && row.itemId === line.itemId && scope.has(row.locationId))
      .map(row => ({ id: row.id, orderId: row.orderId, locationId: row.locationId, quantity: format(BigInt(row.quantity)) }));
    const needsResync = authorized && !!intake?.stale && target && intake.target && sameScope(target, intake.target)
      && current.comparable && current.accepted && decimal(current.accepted.quantity) > decimal(target.quantity);
    const resync = needsResync ? { channelOrderId: incoming.id, orderLineId: line.id, listingId: current.listingId,
      locationId: target.locationId, quantity: target.quantity,
      reviewKey: sha256(canonicalJson({ orderVersion: order.version, target: target.key, accepted: current.accepted })) } : null;
    const mapping = intake ?? current;
    return [{
      orderLineId: line.id, itemId: line.itemId as string, requested: line.quantity as string, reserved: line.reserved as string, backorder: line.backorder as string,
      cause: order.routing?.status === 'waiting' ? 'routing' : intake?.stale ? 'stale-availability'
        : intake?.comparable && decimal(intake.backorder) > 0n && intake.accepted && !intake.updateProblem
          && intake.target && decimal(intake.accepted.quantity) <= decimal(intake.target.quantity) ? 'stock-shortage' : 'unconfirmed',
      mapping: mapping ? { listingId: mapping.listingId, externalId: mapping.externalId, sku: mapping.sku, matchedBy: mapping.matchedBy } : null,
      reservations, competingReservations,
      intake: intake ? { backorder: intake.backorder, target: intake.target ?? null, accepted: intake.accepted, updateProblem: intake.updateProblem } : null,
      current: current ? { target: target ?? null, accepted: current.accepted, updateProblem: current.updateProblem } : null,
      resync,
    }];
  });
}
