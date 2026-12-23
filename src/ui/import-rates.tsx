import { Field } from './controls'

/** "AUD 0.65" lines as { AUD: '0.65' }; Pier checks each code and rate. */
export const rates = (value: string) => Object.fromEntries(value.split(/\r?\n/).map(line => line.trim().split(/[\s=:]+/)).filter(parts => parts[0]).map(([code, rate = '']) => [code.toUpperCase(), rate]))

export function ConversionRates({ hint }: { hint?: string }) {
  return <Field label="USD rates for other currencies" name="conversionRates" required={false} hint={hint ?? 'One per line, reviewed by you: AUD 0.65 means 1 AUD is 0.65 USD. The batch records each rate beside the source amounts.'} />
}
