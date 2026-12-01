import type { Row } from '../model';

export function ownsStallOrder(channel: Row, order: Row | undefined) {
  if (!order || order.customerId !== channel.stallLink?.customerId) return false;
  const source = order.routing?.source;
  return source?.startsWith('channel:') ? source === `channel:${channel.id}` : order.channelId === channel.id;
}
