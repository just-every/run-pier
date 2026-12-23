import type { Context, Row } from '../model';
import { amount, CENT, money } from '../money';
import type { BookDocument } from './adapters/types';
import { dollars } from './dollars';
import { bookReference, Held, type JobPlanner } from './jobs';
import { parcelInvoiceSkipped } from './written-in-pier';

const saleReference = (invoice: Row) => bookReference('SALE', invoice.id);
const saleJob = (c: Context, invoice: Row) => c.s.bookJobs.find(j => j.key === `native-invoice:${invoice.id}`);

/** A credit note, payment, void or return goes where its invoice went: to Pantry from Pier, or to the hands that entered it. */
export function follows(c: Context, invoice: Row, at: string): 'sent' | 'by-hand' | null {
  const sale = saleJob(c, invoice);
  if (sale?.document && sale.status !== 'skipped') return 'sent';
  // What existed when the owner decided belongs to that decision.
  return sale?.status === 'skipped' && sale.resolvedAt && at > sale.resolvedAt ? 'by-hand' : null;
}
const byHand = (what: string) => new Held(`${what} Pier did not enter that invoice, so it cannot enter this either.`, 'Enter it in Pantry by hand, next to the invoice, then choose Skip here.', 'notice');

/** Pantry takes no line below zero, so a discount is spread over the lines in whole cents. */
function saleLines(invoice: Row, account: string): BookDocument['lines'] {
  const rows = [
    ...invoice.lines.map((l: Row) => ({ itemId: l.itemId, description: `${l.sku} · ${l.quantity} ${l.unit} · ${l.description}`, value: amount(l.amount) })),
    ...invoice.charges.map((r: Row) => ({ itemId: undefined, description: r.description, value: amount(r.amount) })),
  ].filter(row => row.value > 0n);
  const gross = rows.reduce((n, row) => n + row.value, 0n), net = amount(invoice.subtotal);
  let reached = 0n, placed = 0n;
  return rows.flatMap(row => {
    reached += row.value;
    const until = reached * net / gross / CENT * CENT, total = dollars(money(until - placed));
    placed = until;
    return amount(total) ? [{ ...(row.itemId ? { itemId: row.itemId } : {}), description: row.description.slice(0, 480), quantity: '1', unitPrice: total, amount: total, account }] : [];
  });
}

const age = (connection: Row, record: Row) => connection.forExport || record.ledger?.entry === 'automatic' ? 'notice' : 'older';
/** Records from before Pier entered its own invoices wait for the owner: they may already be in Pantry by hand. */
function awaitOwner(c: Context, invoice: Row) {
  const count = (rows: Row[], status: string, word: string) => {
    const n = rows.filter(r => r.invoiceId === invoice.id && r.status === status).length;
    return n ? [`${n} ${word}${n > 1 ? 's' : ''}`] : [];
  };
  const along = [...count(c.s.invoiceCredits, 'authorized', 'credit note'), ...count(c.s.invoicePayments, 'succeeded', 'payment')].join(' and ');
  const fix = `If it is not in Pantry yet, choose Enter in Pantry. If you entered it there by hand, choose Skip.${along ? ` Either choice covers its ${along} too.` : ''}`;
  if (parcelInvoiceSkipped(c, invoice.shipmentId)) throw new Held(`You chose Skip for the sale of this shipment earlier, and ${invoice.reference} bills the same goods.`, fix, 'owner');
  if (invoice.ledger?.entry !== 'automatic') throw new Held(`${invoice.reference} was authorized before Pier entered its own invoices in Pantry, so Pier has not sent it.`, fix, 'owner');
}

const customer = (c: Context, invoice: Row): BookDocument['party'] => ({ id: invoice.customerId, name: c.s.parties.find(p => p.id === invoice.customerId)!.name, kind: 'customer' });

function sale(c: Context, connection: Row, invoice: Row): BookDocument {
  const named = invoice.reference, order = c.s.orders.find(o => o.id === invoice.orderId);
  const yourself = 'Enter it in Pantry yourself, with its credit notes and payments, then choose Skip here.';
  if (invoice.currency !== 'USD') throw new Held(`${named} is in ${invoice.currency}. Pier enters only USD invoices in Pantry.`, yourself, age(connection, invoice));
  if (amount(invoice.tax.amount)) throw new Held(`${named} charges sales tax. Pier enters only invoices without tax in Pantry.`, yourself, age(connection, invoice));
  if (!connection.forExport && !saleJob(c, invoice)?.approvedAt) awaitOwner(c, invoice);
  const discount = invoice.charges.reduce((n: bigint, r: Row) => amount(r.amount) < 0n ? n - amount(r.amount) : n, 0n);
  return {
    key: `native-invoice:${invoice.id}`, kind: 'invoice', date: invoice.invoiceDate, dueDate: invoice.dueDate, reference: saleReference(invoice),
    party: customer(c, invoice), lines: saleLines(invoice, connection.revenueAccountId), total: dollars(invoice.total),
    note: [`Invoice ${named}`, ...(order?.customerPO ? [`Your order ${order.customerPO}`] : []), ...(discount ? [`less a discount of ${dollars(money(discount))}`] : [])].join(' · '),
    // Somebody may have entered the same invoice by hand under its own number.
    enteredAs: { number: named },
  };
}

function voided(c: Context, connection: Row, invoice: Row): BookDocument {
  const total = dollars(invoice.total);
  return { key: `native-void:${invoice.id}`, kind: 'credit', date: invoice.voidedAt.slice(0, 10), reference: bookReference('VOID', invoice.id), creditForReference: saleReference(invoice),
    party: customer(c, invoice), total, note: `Void of invoice ${invoice.reference}`,
    lines: [{ description: `${invoice.reference} voided`, quantity: '1', unitPrice: total, amount: total, account: connection.revenueAccountId }] };
}

function credited(c: Context, connection: Row, invoice: Row, credit: Row): BookDocument {
  const lines = credit.lines.map((l: Row) => {
    const total = dollars(l.amount);
    return { ...(l.itemId ? { itemId: l.itemId } : {}), description: `${credit.reference} · ${l.quantity ? `${l.quantity} × ` : ''}${l.description}`.slice(0, 480), quantity: '1', unitPrice: total, amount: total, account: connection.revenueAccountId };
  });
  return { key: `native-credit:${credit.id}`, kind: 'credit', date: credit.authorizedAt.slice(0, 10), reference: bookReference('NOTE', credit.id), creditForReference: saleReference(invoice),
    party: customer(c, invoice), total: dollars(credit.total), note: `Credit note ${credit.reference} for invoice ${invoice.reference}`, lines };
}

const METHODS: Record<string, string> = { card: 'card', us_bank_account: 'ach', check: 'check', cash: 'cash' };
function paid(connection: Row, invoice: Row, payment: Row): BookDocument {
  const stripe = payment.provider === 'stripe', bankAccountId = stripe ? connection.stripeBankAccountId : connection.receivedBankAccountId;
  const named = stripe ? 'Stripe payments' : 'Payments you record';
  if (!bankAccountId) throw new Held(`${invoice.reference} was paid, but Pier does not know which Pantry account holds the money.`, `Open Books settings, choose Reconnect Pantry, pick the account under ${named} and save. Pier enters the payment on the next sync.`);
  return { key: `native-payment:${payment.id}`, kind: 'payment', date: payment.receivedOn ?? payment.paidAt.slice(0, 10), reference: bookReference('PAY', payment.id), total: dollars(payment.amount), lines: [],
    settles: { invoiceReference: saleReference(invoice), bankAccountId, ...(METHODS[payment.paymentMethod] ? { method: METHODS[payment.paymentMethod] } : {}) },
    note: `${invoice.reference} · ${stripe ? `Stripe ${payment.providerPaymentId}` : `${String(payment.paymentMethod).replace('-', ' ')} ${payment.reference}`}`.slice(0, 480) };
}

function planPayment(c: Context, connection: Row, { add }: JobPlanner, payment: Row) {
  const invoice = c.s.invoices.find(i => i.id === payment.invoiceId)!, key = `native-payment:${payment.id}`;
  if (payment.status === 'withdrawn') {
    const sent = c.s.bookJobs.find(j => j.key === key && j.attempted && !j.settlement?.withdrawn);
    if (sent) Object.assign(sent, { settlement: { ...sent.settlement, withdrawn: true }, status: 'review', reason: 'This payment was withdrawn in Pier. Pier looks for it in Pantry on the next sync.', fix: 'Choose Sync now.', version: sent.version + 1 });
    return;
  }
  if (payment.status !== 'succeeded') return;
  const plan = (build: () => BookDocument) => add(key, 'payment', payment, 'invoicePayment', bookReference('PAY', payment.id), build);
  if (invoice.policy === 'opening') return plan(() => {
    throw new Held(`A payment on ${invoice.reference} settles a balance from an earlier system. Pier does not know that entry in Pantry.`, 'Record the payment in Pantry against the opening balance, then choose Skip here.', age(connection, payment));
  });
  const how = follows(c, invoice, payment.createdAt);
  if (how) plan(() => {
    if (how === 'by-hand') throw byHand(`A payment on ${invoice.reference} was recorded.`);
    return paid(connection, invoice, payment);
  });
}

/** Invoices written in Pier, each once, with their voids, credit notes and payments. */
export function planNativeInvoices(c: Context, connection: Row, planner: JobPlanner) {
  const { add, leave } = planner;
  for (const invoice of c.s.invoices.filter(i => ['authorized', 'voided'].includes(i.status) && i.policy !== 'opening')) {
    if (invoice.status === 'voided') {
      const sent = saleJob(c, invoice)?.attempted, by = follows(c, invoice, invoice.voidedAt);
      // A void before anything was sent leaves nothing to enter.
      if (sent || by === 'by-hand') add(`native-void:${invoice.id}`, 'credit', invoice, 'invoice', bookReference('VOID', invoice.id), () => {
        if (!sent) throw byHand(`${invoice.reference} was voided.`);
        return voided(c, connection, invoice);
      });
      continue;
    }
    if (amount(invoice.total)) add(`native-invoice:${invoice.id}`, 'invoice', invoice, 'invoice', saleReference(invoice), () => sale(c, connection, invoice));
    else leave(`native-invoice:${invoice.id}`, 'invoice', invoice, 'invoice', saleReference(invoice), 'Nothing is due on this invoice.');
    for (const credit of c.s.invoiceCredits.filter(r => r.invoiceId === invoice.id && r.status === 'authorized')) {
      const how = follows(c, invoice, credit.authorizedAt);
      if (how) add(`native-credit:${credit.id}`, 'credit', credit, 'invoiceCredit', bookReference('NOTE', credit.id), () => {
        if (how === 'by-hand') throw byHand(`Credit note ${credit.reference} belongs to ${invoice.reference}.`);
        return credited(c, connection, invoice, credit);
      });
    }
  }
  for (const payment of c.s.invoicePayments) planPayment(c, connection, planner, payment);
}
