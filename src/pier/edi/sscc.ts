import { code128Bars, finishCode128 } from '../code128';

/** Pure GS1 SSCC/GS1-128 codec. Allocation and prefix ownership belong to the domain. */
export function validateGs1Prefix(prefix: string): boolean {
  return typeof prefix === 'string' && /^\d{4,12}$/.test(prefix);
}

export function gs1CheckDigit(body: string): string {
  if (!/^\d+$/.test(body)) throw new Error('SSCC: check digit input must be numeric');
  let sum = 0;
  for (let i = body.length - 1, weight = 3; i >= 0; i--, weight = 4 - weight) sum += Number(body[i]) * weight;
  return String((10 - sum % 10) % 10);
}

export function validateSscc(sscc: string): boolean {
  return typeof sscc === 'string' && /^\d{18}$/.test(sscc) && gs1CheckDigit(sscc.slice(0, 17)) === sscc[17];
}

export function ssccFromScan(code: unknown): string {
  return typeof code === 'string'
    ? code.trim().replace(/^\]C1/, '').replace(/^\(00\)\s*/, '').replace(/^00(?=\d{18}$)/, '')
    : '';
}

export function issueSscc(prefix: string, sequence: string | number | bigint, extensionDigit = '0'): string {
  if (!validateGs1Prefix(prefix)) throw new Error('SSCC: GS1 Company Prefix must be 4–12 digits; ownership must be verified separately');
  if (!/^\d$/.test(extensionDigit)) throw new Error('SSCC: extension digit must be one digit');
  if (typeof sequence === 'number' && (!Number.isSafeInteger(sequence) || sequence < 0)) throw new Error('SSCC: sequence must be an exact nonnegative integer');
  const serial = String(sequence);
  const capacity = 16 - prefix.length;
  if (!/^\d+$/.test(serial) || serial.length > capacity) throw new Error('SSCC: serial sequence exhausted or invalid');
  const body = extensionDigit + prefix + serial.padStart(capacity, '0');
  return body + gs1CheckDigit(body);
}

/** Start C, FNC1, AI 00, 18 SSCC digits, weighted Mod-103 symbol check, stop. */
export function gs1128Symbols(sscc: string): number[] {
  if (!validateSscc(sscc)) throw new Error('SSCC: invalid 18-digit value or check digit');
  const digits = '00' + sscc;
  const symbols = [105, 102];
  for (let i = 0; i < digits.length; i += 2) symbols.push(Number(digits.slice(i, i + 2)));
  return finishCode128(symbols);
}

export function gs1128Svg(sscc: string): string {
  // 0.508 mm module and 31.75 mm bar height.
  const { bars, width } = code128Bars(gs1128Symbols(sscc));
  const rects = bars.map(bar => `<rect x="${bar.x}" y="6" width="${bar.width}" height="62.5"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="SSCC ${sscc}" width="${width * 0.508}mm" height="40.64mm" viewBox="0 0 ${width} 80"><rect width="${width}" height="80" fill="white"/><g fill="black" shape-rendering="crispEdges">${rects}</g><text x="${width / 2}" y="77" text-anchor="middle" font-family="monospace" font-size="6">(00) ${sscc}</text></svg>`;
}

/** 203 dpi, 4x6 inch Zebra label. Caller persists SSCC; reprint never allocates. */
export function gs1128Zpl(sscc: string): string {
  if (!validateSscc(sscc)) throw new Error('SSCC: invalid 18-digit value or check digit');
  // Mode N avoids firmware re-calculating the supplied GS1 Mod-10 digit.
  return `^XA\n^PW812\n^LL1218\n^FO60,60^A0N,36,36^FDSSCC^FS\n^FO60,120^BY4^BCN,254,N,N,N,N^FD>;>800${sscc}^FS\n^FO60,400^A0N,32,32^FD(00) ${sscc}^FS\n^XZ`;
}
