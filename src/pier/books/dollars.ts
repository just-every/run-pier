import { amount } from '../money';

/** No silent rounding at the financial boundary. Source precision stays in evidence. */
export function dollars(value: string): string {
  const n = amount(value);
  if (n < 0n || n % 10000000000n) throw new Error('The source amount has fractions of a cent. Review the source cost or price with your accountant before posting.');
  return `${n / 1000000000000n}.${String(n / 10000000000n % 100n).padStart(2, '0')}`;
}
