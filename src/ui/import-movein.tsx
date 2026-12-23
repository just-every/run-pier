import { useState } from 'react'
import { type RecordData, type RunCommand } from './api'
import { Empty, Evidence, Field, Form, Table, text } from './controls'
import { moveInFields, moveInFileSize, providerNames, salesHistoryKind, type ExportFile } from '../pier/import-layouts'
import type { HistoryPreviewRow } from '../pier/import-sales-history'
import { fieldLabel } from './import-words'
import { applyPreset, checkTemplate, exportHeaders, historyTemplates, presets, recognise, systemGuides } from '../pier/import-presets'
import { parseCSV } from '../pier/import-csv'
import { zohoInventory, zohoItemFields } from '../pier/import-zoho'
import { ConversionRates, rates } from './import-rates'
import { RowRetention } from './import-row-retention'
import { InflowPromiseDates } from './import-inflow-sales'

type MoveFile = ExportFile & { preset?: string; rows: string[][]; sourceRows?: number[]; preview: string; parseError?: string }
const contentLabels: Record<string, string> = {
  items: 'Items / SKU variants', locations: 'Warehouses and bins', suppliers: 'Suppliers', customers: 'Customers',
  positions: 'Stock on hand and cost', orders: 'Remaining open sales lines', purchaseOrders: 'Remaining open PO lines',
  shippedSales: 'Shipped sales history', salesCredits: 'Linked sales credit history', controls: 'Stock check file', archive: 'Retain unsupported records',
}
const csvDownload = (value: string) => `data:text/csv;charset=utf-8,${encodeURIComponent(value)}`
const now = () => new Date().toISOString().slice(0, 19) + 'Z'
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'America/Chicago' } }

/** Recognise a standard export and map it completely, or leave it for the owner to choose. */
function prepared(provider: string, file: MoveFile): MoveFile {
  if (file.xlsxBase64 !== undefined && provider !== 'cin7-core') return { ...file, kind: '', preset: undefined }
  if (provider !== 'cin7-core' && salesHistoryKind(file.kind))
    file = { name: file.name, csv: file.csv, kind: '', rows: file.rows, preview: file.preview, parseError: file.parseError }
  const preset = recognise(provider, file.name, file.rows)
  if (!preset && provider === zohoInventory.id) return { name: file.name, csv: file.csv, kind: '', rows: file.rows, preview: file.preview, parseError: file.parseError }
  return preset ? { ...file, ...applyPreset(file, preset, file.rows, providerNames[provider]) } : { ...file, preset: undefined }
}

async function readUpload(file: File): Promise<MoveFile> {
  if (file.size > moveInFileSize) throw new Error(`${file.name} exceeds the 1 MiB limit for an original file.`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const upload = { name: file.name, kind: '', columns: {}, constants: {}, archivedColumns: {} }
  if (/\.xlsx$/i.test(file.name)) {
    const { cin7StockWorkbook } = await import('../pier/import-workbook')
    const report = cin7StockWorkbook(file.name, bytes)
    return { ...upload, xlsxBase64: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')), rows: report.values, sourceRows: report.sourceRows, preview: report.csv }
  }
  const csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  try { return { ...upload, csv, rows: parseCSV(csv), preview: csv } }
  catch (e) { return { ...upload, csv, rows: [], preview: csv, parseError: (e as Error).message } }
}

export function MoveIn({ run, busy }: { run: RunCommand; busy: boolean }) {
  const [provider, setProvider] = useState('cin7-core'), [files, setFiles] = useState<MoveFile[]>([]), [error, setError] = useState('')
  const update = (index: number, patch: Partial<MoveFile>) => setFiles(previous => previous.map((f, i) => i === index ? { ...f, ...patch } : f))
  const guide = systemGuides[provider]
  const zohoCatalogue = provider === zohoInventory.id
  async function load(list: FileList | null) {
    if (!list) return
    try {
      const next = await Promise.all(Array.from(list).map(async file => prepared(provider, await readUpload(file))))
      setFiles(previous => [...previous, ...next]); setError('')
    } catch (e) { setError(e instanceof TypeError ? 'Save CSV files as UTF-8, then select them again.' : (e as Error).message) }
  }
  function choose(next: string) { setProvider(next); setFiles(previous => previous.map(file => prepared(next, file))) }
  const addingHistory = files.some(file => salesHistoryKind(file.kind))
  const buying = files.some(file => file.kind === 'purchaseOrders')
  return <Form title="Move from your inventory system" submit="Preview move-in without changing stock" busy={busy} disabled={!files.length || files.some(f => !f.kind || (provider !== 'cin7-core' && f.xlsxBase64 !== undefined)) || (zohoCatalogue && !files.some(f => f.kind === 'items'))} note={zohoCatalogue ? 'Review your catalogue before adding items to Pier.' : 'Nothing changes in Pier until you approve the preview. Keep the original exports; stock costs and the check file are in USD.'} onSubmit={data => run('import.stage', { provider, namespace: text(data, 'namespace'), sourceVersion: text(data, 'sourceVersion'), exportedAt: text(data, 'exportedAt'), filters: text(data, 'filters'), cutoffTimezone: text(data, 'cutoffTimezone'), mappingRevision: text(data, 'mappingRevision'), currency: 'USD', ...(buying ? { conversionRates: rates(text(data, 'conversionRates')) } : {}), ...(addingHistory ? { historyCutoffDate: text(data, 'historyCutoffDate') } : {}), files: files.map(({ preset, rows, sourceRows, preview, parseError, ...file }) => file) })}>
    <label className="field"><span>Current inventory system</span><select aria-label="Current inventory system" value={provider} onChange={e => choose(e.target.value)}>{Object.entries(providerNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
    <div className="line-editor"><h3>1. Export from {providerNames[provider]}</h3><p>{guide.menu}</p><ul>{guide.exports.map(row => <li key={row.label}><strong>{row.label}</strong>: {row.how}</li>)}</ul>
      {zohoCatalogue ? <><h3>2. Add the Items CSV</h3><p>Pier imports active inventory items as SKUs. Use row retention to keep duplicates, services and inactive items with a reason. Stock quantities, costs and orders stay in the source.</p></> : <>
      {provider === 'inflow' && <p className="notice">Supported here: stockable products with a SKU, stock with or without lots and expiry dates, non-negative stock, USD costs and open lines in the product’s base unit with an explicit promise date. Service/non-stocked products, serial-tracked stock, negative balances, completed/cancelled lines and purchase-pack conversions need separate review. Use the row-retention controls below to keep unsupported rows with a reason; Pier keeps every original. Product Description supplies the display name; ProductName remains the source identity.</p>}<h3>2. Make the stock check file for opening stock</h3><p>From a separate stock valuation report, write one row per {provider === 'fishbowl' ? 'location' : 'warehouse and bin'} and base unit with the quantity and its USD value. Use the exact location names from the stock export. Pier compares these totals before applying opening stock. <a href={csvDownload(checkTemplate(provider))} download="stock-check.csv">Download a blank check file</a>.</p>
      {provider === 'cin7-core' && <><h3>Bring 24 months of sales history</h3>
        <p>Use completed shipments from your Cin7 Core Sale Tasks or shipment export and the linked credit notes. Map a stable ID for each shipped line and credit line. A credit must name its original shipped line. Use the same source namespace as your opening import. If that import already supplied the items, bins and customers, upload just the history files. Approving history makes it available to replenishment.</p>
        <ul>{historyTemplates.map(({ name, columns }) => <li key={name}><a href={csvDownload(Object.values(columns).join(',') + '\n')} download={name}>Download {name} template</a></li>)}</ul></>}
      <h3>3. Add your files</h3><p className="muted">Check the recognised layouts and map any custom layouts before preview.</p></>}</div>
    <label className="field"><span>{zohoCatalogue ? 'Zoho Items CSV' : 'Exports and check file'}</span><input type="file" multiple accept={provider === 'cin7-core' ? '.csv,text/csv,.xlsx' : '.csv,text/csv'} onChange={e => void load(e.target.files)} /></label>
    <div className="line-editor">{files.map((file, index) => <FileMap key={`${index}-${file.name}`} file={file} provider={provider} update={patch => update(index, patch)} remove={() => setFiles(previous => previous.filter((_, i) => i !== index))} />)}{error && <p role="alert">{error}</p>}</div>
    {buying && <ConversionRates hint="Only for open purchase orders in another currency, one per line: CNY 0.14 means 1 CNY is 0.14 USD. Use the rate your company agreed or paid. Pier keeps the supplier's own price and currency beside it." />}
    {addingHistory && <Field label="History cutoff date" name="historyCutoffDate" type="date" required={false} hint="The last day of source history to include. If left blank, Pier uses the export date in the cutoff timezone." />}
    <details key={provider} className="line-editor"><summary>Export details (filled in for you)</summary><div className="form-grid"><Field label="Source namespace" name="namespace" defaultValue={provider} hint="Keep the same name every time you preview again from this company." /><Field label="Source version" name="sourceVersion" defaultValue={`${providerNames[provider]} export`} /><Field label="Exported at (ISO timestamp)" name="exportedAt" defaultValue={now()} hint="When you saved the exports." /><Field label="Export filters / scope" name="filters" defaultValue="All active records" /><Field label="Cutoff timezone" name="cutoffTimezone" defaultValue={zone()} hint="For example America/Chicago." /><Field label="Mapping revision" name="mappingRevision" defaultValue="1" hint="Raise it when you change a mapping and preview again." /></div></details>
  </Form>
}

export function SalesHistoryPreview({ batch }: { batch: RecordData }) {
  const [page, setPage] = useState(0)
  const period = batch.moveIn?.historyPeriod
  if (!period) return null
  const mapped: HistoryPreviewRow[] = batch.reconciliation?.salesHistory ?? []
  const excluded = batch.moveIn.excluded.filter((row: HistoryPreviewRow) => salesHistoryKind(row.kind))
  const retained = [...excluded.map((row: HistoryPreviewRow) => ({ ...row, status: 'retained' as const })), ...mapped.filter(row => row.status === 'retained')]
  const ready = mapped.filter(row => row.status === 'ready')
  const unchanged = mapped.filter(row => row.status === 'unchanged')
  const rows: HistoryPreviewRow[] = [...retained, ...ready, ...unchanged]
  const originalKey = (row: HistoryPreviewRow) => JSON.stringify([row.location.artifact, row.location.row])
  const originals = new Map([...batch.moveIn.sourceRows, ...excluded]
    .filter((row: HistoryPreviewRow) => salesHistoryKind(row.kind))
    .map((row: any) => [originalKey(row), row.original]))
  const visible = rows.slice(page * 25, (page + 1) * 25)
  const readyLabel = batch.status === 'committed' ? 'Approved' : batch.status === 'undone' ? 'Withdrawn' : 'Ready for approval'
  return <section className="line-editor" aria-label="Cin7 Core sales history review">
    <h3>Cin7 Core sales history</h3>
    <p>{period.from} through {period.through} · {ready.length} {readyLabel.toLowerCase()} · {unchanged.length} already imported · {retained.length} retained without importing</p>
    <p className="muted">Approved shipped quantities and linked credits feed replenishment. History creates no stock movements, reservations or invoices.</p>
    {rows.length ? <>
      <Table headings={['Source row', 'Date', 'Item and warehouse', 'Base quantity', 'Result']} numeric={[3]}>
        {visible.map(row => <tr key={originalKey(row)}>
          <td>{row.kind === 'shippedSales' ? 'Shipment' : 'Credit'} {row.sourceId}<small>{row.location.artifact}, row {row.location.row}</small>{row.saleKey && <small>Linked shipment {row.saleKey}</small>}</td>
          <td>{row.date ?? '—'}</td>
          <td>{row.sku ?? '—'}{row.warehouse && <small>{row.warehouse}</small>}</td>
          <td>{row.quantity ?? '—'} {row.unit}</td>
          <td>{row.status === 'retained' ? <>Retained without importing<small>{row.reason}</small><details><summary>Inspect source row</summary><Evidence value={originals.get(originalKey(row))} /></details></> : row.status === 'unchanged' ? 'Already imported' : readyLabel}</td>
        </tr>)}
      </Table>
      {rows.length > 25 && <div className="actions"><button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous history rows</button><span>{page * 25 + 1}–{Math.min((page + 1) * 25, rows.length)} of {rows.length}</span><button disabled={(page + 1) * 25 >= rows.length} onClick={() => setPage(page + 1)}>Next history rows</button></div>}
    </> : <Empty>No history rows are available for review.</Empty>}
  </section>
}
function FileMap({ file, provider, update, remove }: { file: MoveFile; provider: string; update: (patch: Partial<MoveFile>) => void; remove: () => void }) {
  const headers = exportHeaders(file.rows, file.layout)
  const { parseError } = file
  const workbook = file.xlsxBase64 !== undefined
  const preset = presets[provider]?.find(p => p.id === file.preset)
  const zohoCatalogue = provider === zohoInventory.id
  const zohoItems = zohoCatalogue && file.kind === 'items'
  const fields = zohoItems ? zohoItemFields : moveInFields[file.kind] ?? []
  const isFixed = (field: string) => zohoItems && ['key', 'packSize'].includes(field)
  function chooseKind(kind: string) {
    const zohoItems = zohoCatalogue && kind === 'items'
    update({
      kind, preset: undefined, archivedColumns: {},
      columns: zohoItems ? { key: 'Item ID' } : {},
      constants: zohoItems ? { packSize: '1' } : {},
    })
  }
  const unmapped = headers.filter(h => h !== '@line' && !Object.values(file.columns ?? {}).includes(h))
  const history = salesHistoryKind(file.kind)
  const kinds = zohoCatalogue ? ['items', 'archive'] : Object.keys(contentLabels).filter(kind => provider === 'cin7-core' || !salesHistoryKind(kind))
  return <section className="record"><h3>{file.name}</h3>{preset ? <p className="notice">Recognised as the {providerNames[provider]} {preset.label} export. All {headers.filter(h => h !== '@line').length} columns are mapped or kept with a reason; open the mapping to check or change it.</p> : workbook ? <p className="notice">Choose Cin7 Core to use this stock workbook.</p> : !parseError && <p className="muted">Pier does not recognise this as a standard {providerNames[provider]} export. Choose what it contains, then map its columns.</p>}<div className="form-grid">{!workbook && <label className="field"><span>Export content</span><select aria-label={`${file.name} export content`} value={file.kind} onChange={e => chooseKind(e.target.value)}><option value="">Choose content</option>{kinds.map(kind => <option key={kind} value={kind}>{contentLabels[kind]}</option>)}</select></label>}
    {provider === 'fishbowl' && file.kind === 'purchaseOrders' && <label className="field"><span>Fishbowl PO layout</span><select aria-label="Fishbowl PO layout" value={file.layout ?? ''} onChange={e => update({ layout: e.target.value, columns: {} })}><option value="">Flat report with header</option><option value="fishbowl-purchase">PO and Item record sections</option></select></label>}
    {['orders', 'purchaseOrders'].includes(file.kind) && <><label className="field"><span>Quantity meaning</span><select aria-label="Quantity meaning" value={file.quantityMeaning ?? ''} onChange={e => update({ quantityMeaning: e.target.value })}><option value="">Choose quantity evidence</option><option value="remaining">Remaining open quantity</option><option value="ordered-less-fulfilled">Ordered less fulfilled quantity</option></select></label><label className="field"><span>Line identity</span><select aria-label="Line identity" value={file.lineIdentity ?? ''} onChange={e => update({ lineIdentity: e.target.value })}><option value="">Mapped stable line key</option><option value="document-ordinal">Document + original line order</option></select></label><label className="field"><span>Source promise-date format</span><select aria-label="Source promise-date format" value={file.dateFormat ?? ''} onChange={e => update({ dateFormat: e.target.value })}><option value="">YYYY-MM-DD</option><option value="M/D/YYYY">M/D/YYYY (optional time, including AM/PM)</option></select></label></>}
    {file.kind === 'positions' && (file.columns?.expiry || file.constants?.expiry) && <label className="field"><span>Expiry date format</span><select aria-label={`${file.name} expiry date format`} value={file.dateFormat ?? ''} onChange={e => update({ dateFormat: e.target.value })}><option value="">YYYY-MM-DD</option><option value="M/D/YYYY">M/D/YYYY</option></select></label>}
    {history && <label className="field"><span>Source history date format</span><select aria-label={`${file.name} history date format`} value={file.dateFormat ?? ''} onChange={e => update({ dateFormat: e.target.value })}><option value="">YYYY-MM-DD</option><option value="M/D/YYYY">M/D/YYYY (optional time, including AM/PM)</option></select></label>}
    <button type="button" onClick={remove}>Remove file</button></div>
    <InflowPromiseDates file={file} provider={provider} update={update} />
    {['positions', 'controls', 'shippedSales'].includes(file.kind) && !file.columns?.locationKey && !file.constants?.locationKey && <Field label="Bin name for blank source sublocations" required={false} value={file.blankBin ?? ''} onChange={blankBin => update({ blankBin })} hint={history ? 'Use the source bin name from your approved or staged opening mapping. This value fills blank bin cells.' : 'If your source uses a warehouse without sublocations, enter the bin name you want in Pier, for example Main stock. Only blank bin cells use it. Use that same name in the independent stock check.'} />}
    {file.kind && file.kind !== 'archive' && <RowRetention file={file} rows={file.rows} sourceRows={file.sourceRows} update={update} />}
    {file.kind === 'archive' ? <Field label="Why these records remain archived" value={file.archiveReason ?? ''} onChange={archiveReason => update({ archiveReason })} /> : <details open={!!file.kind && !preset}><summary>Review column mapping</summary><p className="muted">{zohoItems ? 'Pier uses the Zoho Item ID for replay and sets one base unit per pack. Review the SKU, name, barcode and base unit mappings below.' : 'Choose a source column or enter an explicit fixed value. Leave unit blank on stock/order lines to use the matched item’s base unit. Leave unit cost blank to use the item’s opening unit cost. A blank stock row ID uses item + bin + status. Other row IDs are required unless the original document line order is explicitly selected. Map warehouse and bin together to derive stock bins when there is no separate location export. For inFlow purchase lines, map a fulfilled-quantity column only when your export actually provides one; otherwise only wholly unfulfilled lines are supported. A missing promise date needs an explicitly reviewed date, and purchase-unit quantities and prices must be converted to the base unit from your source evidence before import.'}</p><Table headings={['Pier field', 'Source column', 'Explicit fixed value']}>{fields.map(field => workbook && field === 'quantity'
      ? <tr key={field}><td>{fieldLabel(file.kind, field)}</td><td>{file.columns?.quantity}</td><td>Uses the report’s on-hand column</td></tr>
      : <tr key={field}><td>{fieldLabel(file.kind, field)}</td><td><select aria-label={`${file.name} ${fieldLabel(file.kind, field)} column`} value={file.columns?.[field] ?? ''} disabled={isFixed(field)} onChange={e => { const columns = { ...file.columns }, constants = { ...file.constants }; delete constants[field]; e.target.value ? columns[field] = e.target.value : delete columns[field]; update({ columns, constants }) }}><option value="">Unmapped</option>{headers.map((h, i) => <option key={`${h}-${i}`}>{h}</option>)}</select></td><td><input aria-label={`${file.name} ${fieldLabel(file.kind, field)} fixed value`} value={file.constants?.[field] ?? ''} disabled={isFixed(field) || !!file.columns?.[field]} onChange={e => { const constants = { ...file.constants }; e.target.value ? constants[field] = e.target.value : delete constants[field]; update({ constants }) }} /></td></tr>)}</Table></details>}
    {file.kind && file.kind !== 'archive' && unmapped.length > 0 && <details open={unmapped.some(column => !file.archivedColumns?.[column])}><summary>{unmapped.length} columns Pier keeps in the original, with reasons</summary>{unmapped.map((column, i) => <Field key={`${column}-${i}`} label={`${column}: reason to retain without mapping`} value={file.archivedColumns?.[column] ?? ''} onChange={reason => update({ archivedColumns: { ...file.archivedColumns, [column]: reason } })} />)}</details>}
    {parseError && <p role="alert">{parseError}</p>}<details><summary>{workbook ? 'Inspect worksheet values' : 'Inspect untouched original'}</summary><pre>{file.preview}</pre></details>
  </section>
}
