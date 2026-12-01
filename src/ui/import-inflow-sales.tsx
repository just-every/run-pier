import { inflowOrdersMissingDates } from '../pier/import-inflow-sales'
import type { ExportFile } from '../pier/import-layouts'
import { Field } from './controls'

export function InflowPromiseDates({ file, headers, rows, update }: {
  file: ExportFile
  headers: string[]
  rows: string[][]
  update: (patch: Partial<ExportFile>) => void
}) {
  const missing = inflowOrdersMissingDates(file, rows.map((cells, index) => ({
    row: index + 2,
    headers,
    values: Object.fromEntries(headers.map((header, column) => [header, cells[column] ?? ''])),
  })))
  const dates = file.inflowPromiseDates ?? {}
  const orders = new Set([...missing, ...Object.keys(dates)])
  if (!orders.size) return null
  return <details>
    <summary>Review missing inFlow promise dates ({missing.size})</summary>
    <p>Enter the agreed fulfilment date for each order with a blank mapped date. Every included line of an order must agree on the date.</p>
    <div className="form-grid">
      {[...orders].map(order => <Field key={order} label={`${order} promise date`} type="date" required={false}
        value={Object.hasOwn(dates, order) ? dates[order] : ''}
        hint={missing.has(order) ? undefined : 'Clear this date. The order no longer has an included line with a blank date.'}
        onChange={value => {
          const inflowPromiseDates = { ...dates, [order]: value }
          if (!value) delete inflowPromiseDates[order]
          update({ inflowPromiseDates })
        }} />)}
    </div>
  </details>
}
