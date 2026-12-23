/** One quoted CSV cell. Text a spreadsheet would run as a formula stays text; numbers stay numbers. */
export function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text) && !/^[-]?\d+(?:\.\d+)?$/.test(text)) text = "'" + text;
  return `"${text.replaceAll('"', '""')}"`;
}
