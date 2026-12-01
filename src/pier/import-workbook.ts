import { moveInFileSize } from './import-layouts';
import { recognise } from './import-presets';
import { fail } from './model';
import { spreadsheet } from './sales-spreadsheet';

export const workbookContentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function moveInWorkbookBytes(name: string, base64: string): Uint8Array {
  if (!/\.xlsx$/i.test(name) || typeof base64 !== 'string')
    fail('SPREADSHEET', 'Supply the original Cin7 Core report as an XLSX file.');
  if (base64.length > Math.ceil(moveInFileSize / 3) * 4)
    fail('IMPORT_SIZE', 'Use a workbook up to 1 MiB.');
  try {
    return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  } catch {
    return fail('SPREADSHEET', 'Workbook encoding is invalid.');
  }
}

export function cin7StockWorkbook(name: string, bytes: Uint8Array) {
  const report = spreadsheet(bytes, 64);
  const preset = recognise('cin7-core', name, report.values);
  const onHandColumn = preset?.columns.quantity?.find(column => report.values[0].includes(column));
  if (preset?.kind !== 'positions' || !onHandColumn)
    return fail('SPREADSHEET', 'Use the Cin7 Core Product Availability or Products Stock Level report with the documented stock columns.');
  return { ...report, preset, onHandColumn };
}
