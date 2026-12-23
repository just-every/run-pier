import type { Row, State } from './model';

/** Customers and suppliers keep quoting the number they were given, so an open
 * document that moves in keeps it. A number already in use here stays with its
 * owner and the arriving document keeps the new one. */
export function keepSourceNumber(s: State, group: { kind: 'orders' | 'purchaseOrders'; key: string }, result: Row) {
  const number = group.key.trim(), rows = s[group.kind];
  if (!number || number.length > 60 || rows.some(row => row.reference === number)) return;
  rows.find(row => row.id === result.id)!.reference = number;
  result.reference = number;
}
