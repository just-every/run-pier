import { useEffect, useState } from 'react'
import { records, type PierState, type RecordData } from './api'
import { Amount, Empty, Table } from './controls'
import { sourceDocument, when } from './display'
import type { stockCard } from '../pier/stock-card'

type Card = Awaited<ReturnType<typeof stockCard>>
type Source = Card['rows'][number]['source']

function StockSource({ state, source }: { state: PierState; source: Source }) {
  if (source.kind === 'bill') return <a href={`#purchasing/${source.id}`}>Landed-cost bill {source.reference}</a>
  if (source.kind === 'method') return <a href="#reports">Costing method change</a>
  const document = sourceDocument(state, source.id)
  if (document.tab === 'activity') return <a href={`#activity/${source.movementId ?? source.id}`}>Stock movement</a>
  return <a href={`#${document.tab}/${source.id}`}>{document.name}</a>
}

export function StockCard({ item, state, initialWarehouse }: { item: RecordData; state: PierState; initialWarehouse: string }) {
  const [warehouse, setWarehouse] = useState(initialWarehouse)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<{ key: string; card?: Card }>()
  const warehouses = [...new Set<string>(records(state, 'locations').filter(location => location.kind === 'bin').map(location => location.warehouse))].sort()
  const selected = warehouses.includes(warehouse) ? warehouse : ''
  const params = new URLSearchParams({ itemId: item.id })
  if (selected) params.set('warehouse', selected)
  const query = params.toString()
  const key = `${query}:${state.version}:${retry}`
  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/pier/stock-card?${query}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('Stock card unavailable')
        const card: Card = await response.json()
        if (!controller.signal.aborted) setResult({ key, card })
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ key }) })
    return () => controller.abort()
  }, [key, query])
  const current = result?.key === key ? result : undefined
  const card = current?.card

  return <section className="panel" aria-labelledby="valued-stock-card">
    <h2 id="valued-stock-card">Valued stock card</h2>
    <label className="field"><span>Stock card warehouse</span>
      <select value={selected} onChange={event => setWarehouse(event.target.value)}>
        <option value="">All warehouses</option>
        {warehouses.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>
    <p className="muted">On hand includes sellable and quarantined stock in warehouse bins. Values are in USD at the time of each event.</p>
    {!current ? <p role="status">Loading stock card…</p> : !card ? <p role="alert">The stock card could not load. <button onClick={() => setRetry(attempt => attempt + 1)}>Retry stock card</button></p> : <>
      <p className="muted">Current costing method · {card.method === 'average' ? 'Moving average' : 'FIFO'}</p>
      {card.rows.length ? <Table headings={['When', 'Source', 'Quantity change', 'On hand', 'Value USD']} numeric={[2, 3, 4]}>
        {card.rows.map(row => <tr key={row.id}>
          <td>{when(row.at)}</td>
          <td><StockSource state={state} source={row.source} /></td>
          <td>{row.change} {item.unit}</td>
          <td>{row.quantity} {item.unit}</td>
          <td><Amount value={row.value} dollars /></td>
        </tr>)}
      </Table> : <Empty>No stock card entries for this selection.</Empty>}
    </>}
  </section>
}
