import { fail } from './model';

/** A source promise is a calendar date. Validate a local export time, retain
 * the original in custody, and keep its date without a timezone shift. */
export function sourcePromiseDate(value: string, dateFormat?: string, label = 'promise date') {
  let date = value.trim();
  if (dateFormat === 'M/D/YYYY') {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?: (AM|PM))?)?$/i.exec(date);
    if (!match || (match[5] && (Number(match[4]) < 1 || Number(match[4]) > 12))) {
      return fail('DATE', 'Map an explicit M/D/YYYY promise date, optionally followed by a time (H:MM or H:MM:SS, with optional AM/PM). A blank source date needs a reviewed date column or explicit fixed value.');
    }
    date = `${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    fail('DATE', `Use a valid explicit source ${label}. Check the date column, selected format or reviewed fixed value.`);
  return date;
}
