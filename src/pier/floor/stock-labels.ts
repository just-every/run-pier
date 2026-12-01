import { code128Bars, code128Symbols } from '../code128';
import { Problem, SCALE, type Row, type State } from '../model';
import { clean, resolve } from './codes';

export const stockLabelPath = /^\/api\/pier\/stock-labels\/(item|bin)\/([-\w]+)$/;

const escape = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));

function printableCode(s: State, row: Row, isItem: boolean) {
  for (const candidate of [row.barcode, isItem ? row.sku : row.name]) {
    if (!candidate) continue;
    try {
      const code = clean(candidate);
      const symbols = code128Symbols(code);
      if (!symbols) continue;
      const barcode = code128Bars(symbols);
      const widthMm = barcode.width * 0.33;
      // Preserve the module size at actual scale on a standard sheet.
      if (widthMm > 180) continue;
      const scan = resolve(s, code);
      if (isItem
        ? 'item' in scan && scan.item.item.id === row.id && scan.item.units === SCALE && !scan.item.trace
        : 'bin' in scan && scan.bin.id === row.id) return { code, ...barcode, widthMm };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
    }
  }
  return null;
}

export function stockLabelDocument(full: State, visible: State, kind: string, id: string): Response {
  const isItem = kind === 'item';
  const row = (isItem ? visible.items : visible.locations).find(entry => entry.id === id);
  if (!row || (isItem ? row.archived : row.kind !== 'bin'))
    throw new Problem('NOT_FOUND', 'Choose an active item or a warehouse bin.', null, 404);
  // Validate against the whole installation so a warehouse grant cannot hide a collision.
  const label = printableCode(full, row, isItem);
  const title = isItem ? 'Item label' : 'Bin label';
  const caption = isItem ? `SKU ${row.sku}` : row.warehouse;
  const nonce = crypto.randomUUID();
  const image = label ? `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Code 128 barcode" width="${label.widthMm}mm" height="14mm" viewBox="0 0 ${label.width} 14" preserveAspectRatio="none"><rect width="${label.width}" height="14" fill="white"/><g fill="black" shape-rendering="crispEdges">${label.bars.map(bar => `<rect x="${bar.x}" width="${bar.width}" height="14"/>`).join('')}</g></svg><p class="code">${escape(label.code)}</p>` : '';
  const hint = label
    ? '<p>Print at actual size (100%). Turn off browser headers and footers.</p>'
    : `<p>Set a short, unique barcode using printable ASCII characters for this ${kind}, then open its label again. In Stock, choose ${isItem ? 'Edit item' : 'Edit bin barcode'}.</p>`;
  return new Response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title} · ${escape(row.name)}</title>
  <style nonce="${nonce}">
    @page { margin: 8mm; }
    body { background: white; color: black; font: 16px system-ui; margin: 16px; }
    header, main { overflow-wrap: anywhere; }
    header { margin-bottom: 16px; }
    button { font: inherit; padding: 8px 16px; }
    main { border: 1px solid #999; padding: 2mm; width: fit-content; max-width: 180mm; }
    h1, p { margin: 0 0 4px; }
    h1 { font-size: 16px; }
    svg { display: block; max-width: 100%; }
    .code { font: 12px monospace; margin: 2px 0 0; }
    @media screen { main { max-width: min(180mm, calc(100% - 5mm)); } }
    @media print {
      body { margin: 0; }
      header { display: none; }
      main { border: 0; break-inside: avoid; }
    }
  </style>
</head>
<body>
  <header>${label ? '<button id="print" type="button">Print label</button>' : ''}${hint}<a href="/app#stock">Back to Stock</a></header>
  <main aria-label="${title}"><h1>${escape(row.name)}</h1><p>${escape(caption)}</p>${image}</main>
  ${label ? `<script nonce="${nonce}">document.getElementById('print').addEventListener('click', () => window.print())</script>` : ''}
</body>
</html>`, {
    status: label ? 200 : 422,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}
