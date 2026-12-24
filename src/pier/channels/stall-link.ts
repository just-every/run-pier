import type { Bindings } from '../../auth.server';
import { holdNow, holdView } from '../checkout-hold-records';
import { canonicalJson, sha256 } from '../import-kit';
import { saleCommands, SALE_COMMAND, shopOrder, shopSales } from '../outside-sales';
import { publishedWarehouses } from '../routing';
import { decimal, format, positions, type Actor, type Row, type State } from '../model';
import { orderView } from '../orders';
import { activeAutomationActors, load } from '../storage';
import { execute } from '../api';

// Stall reads Pier's stock and reserves paid orders through Pier itself. The
// owner creates Stall's key in Pier (Channels → the Stall connection); Pier keeps
// only its hash. Stall sends it as its Pier "session" cookie, and it admits only
// what Stall does: read stock and the shop customer's orders, hold stock while a
// buyer pays, create that customer's orders, dispatch them and cancel those it
// entered while nothing has left, under the connection's owner approval.

const KEY = /(?:^|;\s*)pier_channel=(pier_stall_[a-f0-9]{64})(?:;|$)/;
// With the owner's separate yes it says what was paid for a sale it made in another place,
// and what it paid back. It reads who enters its sales in the books and which of its goods came back.
const OUTSIDE = ['order.outsideAmounts', 'order.outsideRefund'];
const OWN_ORDER = ['order.channelPayment', 'dispatch.create', 'order.cancel', ...OUTSIDE], HOLD = ['checkout.hold', 'checkout.release'], ALLOWED = ['order.create', ...OWN_ORDER, ...HOLD];
export const newStallKey = () => 'pier_stall_' + Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
export const stallKeyHash = (key: string) => sha256('pier-stall-link\u0000' + key);

const refuse = (message: string, status = 401) => Response.json({ ok: false, error: { code: 'STALL_KEY', message } }, { status });

type Saved = { digest: string; result: any };
/** The recorded commands of one outside sale, as Pier answered them. */
async function saleCommandsOf(env: Bindings, start: string): Promise<Saved[]> {
  const { results } = await env.DB.prepare('SELECT digest,result FROM pier_commands WHERE id>=? AND id<? ORDER BY created_at').bind(start, start + '~').all<{ digest: string; result: string }>();
  return results.map(row => ({ digest: row.digest, result: JSON.parse(row.result).result }));
}
/** The same place and number is the same command id in every shop. The sale of a second shop, one with its own address and key, is kept apart from the first one's. */
async function ownCommand(env: Bindings, s: State, channel: Row, commandId: string) {
  if (!commandId.startsWith(SALE_COMMAND)) return commandId;
  const row = await env.DB.prepare('SELECT result FROM pier_commands WHERE id=?').bind(commandId).first<{ result: string }>();
  if (!row) return commandId;
  const { result } = JSON.parse(row.result), source = result?.routing?.source ?? s.orders.find(o => o.id === result?.orderId)?.routing?.source;
  const other = s.channels.find(ch => source === `channel:${ch.id}` && ch.id !== channel.id);
  return other?.enabled && other.stallLink && other.baseUrl !== channel.baseUrl ? `${commandId}@${channel.id}` : commandId;
}

export async function stallLink(request: Request, env: Bindings): Promise<Response | null> {
  const key = KEY.exec(request.headers.get('cookie') ?? '')?.[1];
  if (!key) return null;
  const url = new URL(request.url), s = await load(env.DB), hash = stallKeyHash(key);
  const channel = s.channels.find(ch => ch.provider === 'stall' && ch.stallLink?.keyHash === hash);
  if (!channel) return refuse('Pier does not recognise this Stall key. In Pier, open Channels, choose the Stall connection and create a new key for Stall.');
  if (!channel.enabled) return refuse('This Stall connection is paused in Pier.', 403);
  if ((await activeAutomationActors(env.DB))[channel.approvedBy] !== 'owner') return refuse('The Pier owner who connected Stall no longer holds owner authority. Reconnect Stall in Pier.', 403);
  const customerId = channel.stallLink.customerId;
  const op = await env.DB.prepare('SELECT version,display_name FROM oa_operators WHERE id=?').bind(channel.approvedBy).first<any>();
  const actor: Actor = { id: channel.approvedBy, role: 'owner', name: op.display_name, operatorVersion: op.version, sessionId: 'stall-link' };
  if (request.method === 'GET' && url.pathname === '/api/pier/state') {
    const c = { s, actor, commandId: '', now: new Date().toISOString() };
    const own = s.orders.filter(o => o.customerId === customerId);
    const eligible=publishedWarehouses(s,channel),visible=positions(s).filter(p=>eligible.includes(s.locations.find(l=>l.id===p.locationId)?.warehouse));
    const buffers=new Map<string,bigint>();
    for(const position of visible){const left=buffers.get(position.itemId)??decimal(channel.buffer??'0'),free=decimal(position.available),take=left<free?left:free;position.available=format(free-take);buffers.set(position.itemId,left-take);}

    return Response.json({
      items: s.items, locations: s.locations.filter(l=>eligible.includes(l.warehouse)), positions: visible,
      parties: s.parties.filter(p => p.id === customerId).map(({creditClearance,creditPolicy,resaleCertificates,...p})=>p),
      orders: own.map(o => shopOrder(s, channel, orderView(c, o, false))), shipments: s.shipments.filter(sh => own.some(o => o.id === sh.orderId)),
      ...shopSales(s, channel),
      checkoutHolds: s.checkoutHolds.filter(hold => hold.channelId === channel.id).map(holdView),
    }, { headers: { 'cache-control': 'no-store' } });
  }
  if (request.method !== 'POST' || url.pathname !== '/api/pier/commands') return refuse('A Stall key reads stock and reserves shop orders only.', 403);
  if (request.headers.get('origin') !== new URL(env.AUTH_ORIGIN).origin) return refuse('Send commands from this installation origin.', 403);
  let body: any;
  try { body = JSON.parse(await request.text()); } catch { return refuse('Malformed JSON.', 400); }
  const { commandId, type, payload = {} } = body ?? {};
  if (typeof commandId !== 'string' || !/^[-a-zA-Z0-9_]{8,100}$/.test(commandId) || !ALLOWED.includes(type) || !payload || typeof payload !== 'object')
    return refuse('A Stall key holds stock for a checkout, reserves, dispatches and cancels shop orders, and, if the owner allows it, says what was paid for its sales in other places. It does nothing else.', 403);
  if (type === 'order.create' && payload.customerId !== customerId) return refuse('Stall orders belong to the shop customer chosen in Pier.', 403);
  if (OWN_ORDER.includes(type) && s.orders.find(o => o.id === payload.orderId)?.customerId !== customerId) return refuse('Stall dispatches and cancels only its own shop orders.', 403);
  if (OUTSIDE.includes(type) && s.orders.find(o => o.id === payload.orderId)?.routing?.source !== `channel:${channel.id}`) return refuse('This order was not entered by this shop.', 403);
  const admitted={...payload};
  if(type==='order.create'){delete admitted.fulfilment;delete admitted.nativeCutover;Object.assign(admitted,{channelId:channel.id,warehouse:channel.warehouse,routingSource:`channel:${channel.id}`});}
  let ownId = await ownCommand(env, s, channel, commandId);
  const conflict = (order: Row, message: string) => Response.json({ ok: false, error: { code: 'SALE_CONFLICT', message, details: { orderId: order.id, reference: order.reference, amounts: null } } }, { status: 409 });
  const start = saleCommands(OUTSIDE.includes(type) ? payload.saleId : payload.outsideSale?.id), sale = s.orders.find(o => o.outsideSale?.id === (payload.saleId ?? payload.outsideSale?.id) && o.routing?.source === `channel:${channel.id}`);
  if (start && !sale) {
    // Entered before Pier kept sale ids: the command that entered it proves which order it is.
    const earlier = (await saleCommandsOf(env, start)).map(({ result }) => s.orders.find(o => o.id === result?.id)).find(o => o?.routing?.source === `channel:${channel.id}`);
    if (type === 'order.create' && earlier) return conflict(earlier, `${earlier.reference} is this sale already. Nothing was changed. Tell what was paid with order.outsideAmounts.`);
    if (OUTSIDE.includes(type) && earlier?.id !== payload.orderId) return Response.json({ ok: false, error: { code: 'SALE_ID', message: 'This sale id does not belong to this order. Nothing was changed.' } }, { status: 409 });
  }
  if (type === 'order.create' && start && sale) {
    // Asked again in other words, such as without the amount the first time: the sale itself decides, not the command id.
    const digest = sha256(canonicalJson({ type, payload: admitted })), used = await env.DB.prepare('SELECT digest FROM pier_commands WHERE id=?').bind(ownId).first<{ digest: string }>();
    if (used && used.digest !== digest) ownId += `@${digest.slice(0, 16)}`;
  }
  const outcome = await execute(env, actor, ownId, type, admitted, undefined, { collection: 'channels', id: channel.id, version: channel.version });
  if (!outcome) return Response.json({ ok: false, error: { code: 'BUSY', message: 'Retry the same command identity.' } }, { status: 409 });
  if (HOLD.includes(type)) return Response.json({ ...outcome, result: holdNow(await load(env.DB), outcome.result) });
  if (['order.channelPayment', 'order.cancel', ...OUTSIDE].includes(type)) {
    const { creditHold, creditOverride, quoteHistory, ...result } = outcome.result;
    return Response.json({ ...outcome, result: shopOrder(await load(env.DB), channel, result) });
  }
  if (outcome.result.outsideSale) return Response.json({ ...outcome, result: shopOrder(await load(env.DB), channel, outcome.result) });
  // Stall records the reservation after this reply; Pier's channel sync links the paid order then.
  return Response.json(outcome);
}
