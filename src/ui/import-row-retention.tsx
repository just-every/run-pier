import { useState } from 'react'
import { parseCSV } from '../pier/import-csv'
import { inflowFinishedRows } from '../pier/import-inflow-sales'
import { fishbowlPurchase, salesHistoryKind, type ExportFile } from '../pier/import-layouts'

/** Retain unsupported source rows under explicit review, never edit originals. */
export function RowRetention({ file, rows: parsed, sourceRows, update }: { file: ExportFile; rows: string[][]; sourceRows?: number[]; update: (patch: Partial<ExportFile>) => void }) {
  const [selected, setSelected] = useState(''), [reason, setReason] = useState('')
  const history = salesHistoryKind(file.kind)
  let rows: { number: number; label: string }[] = []
  try {
    const historyRows: number[] = []
    const values = history ? parseCSV(file.csv ?? '', historyRows) : parsed
    rows = file.layout === 'fishbowl-purchase'
      ? fishbowlPurchase(parsed).filter(row => row.values['@record'] !== 'PO').map(row => ({ number: row.row, label: Object.values(row.values).slice(0, 4).join(' · ') }))
      : values.slice(1).map((cells, index) => ({ number: (history ? historyRows[index + 1] : sourceRows?.[index + 1]) ?? index + 2, label: cells.slice(0, 4).join(' · ') }))
  } catch { return null }
  const retained = file.excludedRows ?? {}
  const finished = history || sourceRows || !['orders', 'purchaseOrders'].includes(file.kind) ? [] : Object.entries(inflowFinishedRows(parsed)).filter(([number]) => !retained[number])
  function add() {
    if (!selected || !reason.trim()) return
    update({ excludedRows: { ...retained, [selected]: reason.trim() } }); setSelected(''); setReason('')
  }
  return <details><summary>Retain individual unsupported rows without importing them ({Object.keys(retained).length})</summary>
    <p>{history ? 'Choose each unsupported history row and explain why it stays in the original. These rows do not contribute to replenishment. Review any related shipment or credit before approval.' : 'Choose each unsupported or completed row and explain why it stays in the original only. Check related rows in other files, and reconcile any opening stock against the independent stock check.'}</p>
    {finished.length > 0 && <p><button type="button" onClick={() => update({ excludedRows: { ...retained, ...Object.fromEntries(finished) } })}>Retain all {finished.length} fulfilled, cancelled and quoted lines without importing</button></p>}
    <div className="form-grid"><label className="field"><span>{sourceRows ? 'Worksheet' : 'CSV'} row to retain only</span><select aria-label={`${file.name} row to retain only`} value={selected} onChange={event => setSelected(event.target.value)}><option value="">Choose a source row</option>{rows.filter(row => !retained[String(row.number)]).map(row => <option key={row.number} value={row.number}>Row {row.number}: {row.label.slice(0, 120)}</option>)}</select></label><label className="field"><span>Reason to retain this row only</span><input aria-label={`${file.name} row retention reason`} value={reason} onChange={event => setReason(event.target.value)} /></label></div>
    <button type="button" disabled={!selected || !reason.trim()} onClick={add}>Retain this row without importing</button>
    {Object.entries(retained).map(([number, why]) => <p key={number}>Row {number}: {why} <button className="link" type="button" onClick={() => { const next = { ...retained }; delete next[number]; update({ excludedRows: next }) }}>Include this row again</button></p>)}
  </details>
}
