// ISO/IEC 15417 symbol widths, indexed by Code 128 symbol value. Stop is seven runs.
const WIDTHS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
] as const;

export function finishCode128(symbols: number[]): number[] {
  const check = symbols.reduce((sum, symbol, i) => sum + symbol * (i || 1), 0) % 103;
  return [...symbols, check, 106];
}

/** Code 128 B for printable ASCII, or C for a whole even-length numeric code. */
export function code128Symbols(value: string): number[] | null {
  if (!/^[ -~]+$/.test(value)) return null;
  if (/^(?:[0-9]{2})+$/.test(value))
    return finishCode128([105, ...value.match(/../g)!.map(Number)]);
  return finishCode128([104, ...Array.from(value, character => character.charCodeAt(0) - 32)]);
}

export function code128Bars(symbols: number[]) {
  // Ten modules of quiet space on each end, per ISO/IEC 15417.
  let x = 10;
  const bars: { x: number; width: number }[] = [];
  for (const symbol of symbols) {
    Array.from(WIDTHS[symbol], Number).forEach((width, i) => {
      if (i % 2 === 0) bars.push({ x, width });
      x += width;
    });
  }
  return { bars, width: x + 10 };
}
