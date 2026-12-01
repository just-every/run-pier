import { decimal, fail, format, SCALE, text, type Context, type Row } from '../model';
import { amount, money } from '../money';
import { nativeBalance } from '../invoices/state';

export function saveCreditPolicy(c: Context, customer: Row, p: any) {
  if (typeof p.holdOverdue !== 'boolean') fail('CREDIT_POLICY', 'Choose whether to hold orders with overdue invoices.');
  customer.creditPolicy = {
    creditLimit: p.creditLimit === null ? null : format(decimal(p.creditLimit)),
    holdOverdue: p.holdOverdue,
    reason: text(p.reason, 'Credit policy reason'),
    actorId: c.actor.id,
    at: c.now,
  };
  customer.version++;
  return customer;
}

export function creditHold(c: Context, customer: Row, order: Row) {
  const policy = customer.creditPolicy;
  if (!policy || (policy.creditLimit === null && !policy.holdOverdue)) return null;

  const today = c.now.slice(0, 10);
  let balance = 0n;
  let overdue = 0n;
  for (const invoice of c.s.invoices) {
    if (invoice.customerId !== customer.id || !['authorized', 'voided'].includes(invoice.status)) continue;
    const open = amount(nativeBalance(c.s, invoice.id));
    if (open === 0n) continue;
    const usd = invoice.currency === 'USD' ? open : open * decimal(invoice.usdRate, true) / SCALE;
    balance += usd;
    if (invoice.status === 'authorized' && open > 0n && invoice.dueDate < today) overdue += usd;
  }

  const limit = policy.creditLimit === null ? null : amount(policy.creditLimit);
  const usdTotal = order.currency === 'USD' ? order.total : order.usdTotal;
  const exposure = usdTotal == null ? null : balance + amount(usdTotal);
  const reasons = [];
  if (limit !== null && (balance > limit || (exposure !== null && exposure > limit))) reasons.push('Credit limit exceeded.');
  if (limit !== null && exposure === null) reasons.push('Order total is unpriced.');
  if (policy.holdOverdue && overdue > 0n) reasons.push('Customer has overdue invoices.');
  if (!reasons.length) return null;

  return {
    at: c.now,
    creditLimit: policy.creditLimit,
    balance: money(balance),
    overdue: money(overdue),
    exposure: exposure === null ? null : money(exposure),
    reasons,
  };
}

export const isCreditHeld = (order: Row) => !!order.creditHold && !order.creditOverride &&
  order.lines.some((line: any) => decimal(line.quantity) > decimal(line.dispatched) + decimal(line.cancelled));
