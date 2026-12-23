import { useEffect, useRef, useState } from 'react'
import { label, records, unit, type PierState, type RecordData, type RunCommand } from './api'
import { when, words } from './display'
import { Badge, Empty, Field, Form, Table, text } from './controls'
import { difference } from './quantity'
import { StockDetail } from './stock-detail'
import { Icon } from './icons'
import { StockTotals } from './stock-totals'
import { CatalogueEditor } from './catalogue-editor'
import { CatalogueImport } from './catalogue-import'

export function Stock({ state, run, busy, history, warehouse = '', itemId = '' }: { state: PierState; run: RunCommand; busy: boolean; history: (itemId: string) => void; warehouse?: string; itemId?: string }) {
  const [search, setSearch] = useState(''), [bin, setBin] = useState(''), [status, setStatus] = useState(''), [sort, setSort] = useState('name')
  const [selected, setSelected] = useState<RecordData | null>(null), [edit, setEdit] = useState<RecordData | null>(null), [adding, setAdding] = useState(false)
  const [category, setCategory] = useState(''), [family, setFamily] = useState(''), [archive, setArchive] = useState('')
  const [labelBin, setLabelBin] = useState<RecordData | null>(null)
  const labelEditor = useRef<HTMLDivElement>(null)
  const canEditBin = !state.actor.permissions && ['owner', 'operator', 'buyer', 'warehouse'].includes(state.actor.role)
  const items = records(state, 'items'), locations = records(state, 'locations'), positions = records(state, 'stockPositions')
  // A search result opens its item here (#stock/<item id>).
  useEffect(() => { const item = itemId && items.find(row => row.id === itemId); if (item) { setSelected(item); setEdit(null); setAdding(false) } }, [itemId])
  const selectedItem = items.find(item => item.id === selected?.id)
  const itemImport = (itemId: string) => records(state, 'imports').find(batch => batch.links?.some((link: any) => link.kind === 'items' && link.id === itemId))
  const query = search.trim().toLowerCase()
  const visible = items.filter(item => {
    const codes = [...(item.barcodes || []).map((row: any) => row.code), ...(item.references || []).map((row: any) => row.code), ...records(state, 'supplierItems').filter(term => term.itemId === item.id).map(term => term.code)]
    return [item.name, item.sku, item.barcode, item.caseBarcode, item.category, ...codes].join(' ').toLowerCase().includes(query) && (!category || item.category === category) && (!family || item.variantFamily === family) && (!archive || Boolean(item.archived) === (archive === 'archived'))
  }).sort((a, b) => String(a[sort]).localeCompare(String(b[sort])))
  const expected = (itemId: string) => records(state, 'companyStocks').find(row => row.itemId === itemId)?.expected ?? '0'
  const positionCounts = (itemId: string, locationId: string, status: string) => records(state, 'counts').filter(count => count.locationId === locationId && count.lines.some((line: any) => line.itemId === itemId && line.status === status) && !records(state, 'counts').some(newer => newer.supersedes === count.id)).slice().reverse()
  // A count under review names itself before any earlier posted count, so the column never reads "Not counted" while a count waits.
  const lastCount = (itemId: string, locationId: string, status: string) => { const counts = positionCounts(itemId, locationId, status); if (counts.some(count => count.status === 'review')) return 'Count under review'; const count = counts.find(count => count.status === 'posted' || count.status === 'matched'); return count ? `Counted ${when(count.approval?.at || count.recordedAt || count.createdAt)}` : 'Not counted' }
  const drift = (itemId: string, locationId: string, status: string) => { const count = positionCounts(itemId, locationId, status).find(count => count.status === 'review'); if (!count) return ''; if (count.stale) return 'Recount required'; const line = count.lines.find((line: any) => line.itemId === itemId && line.status === status); return `Drift ${difference(line.quantity, line.expected)} ${unit(state, itemId)}` }

  return <><div className="page-title heading"><h1>Stock</h1><div className="actions"><button className="button primary" onClick={() => { setSelected(null); setEdit(null); setAdding(true) }}>Add item</button><a className="button" href="#imports">Import opening stock</a><button className="button" onClick={() => history('')}>View movements</button></div></div>
    <div className="filters"><label className="search"><Icon name="search" /><input aria-label="Search product, barcode, SKU or category" placeholder="Search product, barcode, SKU or category…" value={search} onChange={event => setSearch(event.target.value)} /></label><select aria-label="Bin filter" value={bin} onChange={event => setBin(event.target.value)}><option value="">{warehouse ? `All bins in ${warehouse}` : 'All bins'}</option>{locations.filter(location => !warehouse || location.warehouse === warehouse).map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select><select aria-label="Status filter" value={status} onChange={event => setStatus(event.target.value)}><option value="">All status</option>{['sellable', 'quarantine', 'transit'].map(value => <option key={value} value={value}>{words(value)}</option>)}</select><button className="link" onClick={() => { setSearch(''); setBin(''); setStatus(''); setCategory(''); setFamily(''); setArchive('') }}>Clear filters</button></div>
    <div className="filters"><select aria-label="Category filter" value={category} onChange={event => setCategory(event.target.value)}><option value="">All categories</option>{[...new Set(items.map(item => String(item.category || '')).filter(Boolean))].sort().map(value => <option key={value}>{value}</option>)}</select><select aria-label="Variant family filter" value={family} onChange={event => setFamily(event.target.value)}><option value="">All variant families</option>{[...new Set(items.map(item => String(item.variantFamily || '')).filter(Boolean))].sort().map(value => <option key={value}>{value}</option>)}</select><select aria-label="Archive filter" value={archive} onChange={event => setArchive(event.target.value)}><option value="">Active and archived</option><option value="active">Active only</option><option value="archived">Archived only</option></select></div>
    <div className="table-caption table-tools"><span>{visible.length} {visible.length === 1 ? 'item' : 'items'}</span><div className="table-tools-right"><span>Currency: USD</span><label className="select"><select aria-label="Sort stock" value={sort} onChange={event => setSort(event.target.value)}><option value="name">Sort: Product (A–Z)</option><option value="sku">Sort: SKU (A–Z)</option></select></label></div></div>
    <StockTotals state={state} items={visible} warehouse={warehouse} />
    {!items.length ? <Empty>No stock records yet. Define an item and a bin, then review an opening-stock import or receive a purchase order.</Empty> : <Table className="stock-table" numeric={[3, 4, 5, 6, 7, 8]} headings={['Product', 'Barcode / SKU', 'Warehouse / Bin', 'On hand', 'Reserved', 'Held', 'Available', 'Quarantine', 'In transit', 'Last count / drift', '']}>
      {visible.flatMap(item => { const own = positions.filter(position => position.itemId === item.id && (position.status === 'sellable' || position.status === status || Number(position.quantity) !== 0 || Number(position.reserved) !== 0) && (!bin || position.locationId === bin) && (!status || position.status === status) && (!warehouse || locations.find(location => location.id === position.locationId)?.warehouse === warehouse)); const rows = own.length ? own : (!bin && !warehouse && !status ? [{ id: item.id, locationId: '', status: '', quantity: '0', reserved: '0', held: '0', available: '0', expiredOrBlocked: '0' }] : []); return rows.map(position => <tr key={`${item.id}-${position.locationId}-${position.status}`} className={selected?.id === item.id ? 'selected' : ''}><td><button className="product-name" onClick={() => { setSelected(item); setEdit(null); setAdding(false) }}>{item.name}</button>{item.archived && <Badge>Archived</Badge>}<small>{item.unit} · pack {item.packSize}</small>{item.category && <small>{item.category}</small>}</td><td><span className="nowrap">{item.barcode || '—'}</span><small>{item.sku}</small></td><td>{position.locationId ? `${locations.find(location => location.id === position.locationId)?.warehouse} / ${label(locations, position.locationId)}` : 'No positions'}<small>{position.status === 'transit' ? `In transit: ${position.quantity} ${item.unit}` : words(position.status)}</small>{position.expiredOrBlocked&&position.expiredOrBlocked!=='0'&&<small>{position.expiredOrBlocked} {item.unit} expired or blocked; excluded from availability</small>}</td><td>{position.status === 'sellable' ? position.quantity : '0'} {item.unit}</td><td>{position.reserved} {item.unit}</td><td>{position.held} {item.unit}</td><td className="available">{position.available} {item.unit}</td><td>{position.status === 'quarantine' ? position.quantity : '0'} {item.unit}</td><td>{position.status === 'transit' ? position.quantity : '0'} {item.unit}</td><td>{lastCount(item.id, position.locationId, position.status)}{drift(item.id, position.locationId, position.status) && <small>{drift(item.id, position.locationId, position.status)}</small>}</td><td><button className="link" onClick={() => history(item.id)}>History</button></td></tr>) })}
    </Table>}
    {selectedItem && <StockDetail item={selectedItem} state={state} warehouse={warehouse} run={run} busy={busy} imported={itemImport(selectedItem.id)} expected={expected(selectedItem.id)} history={history} edit={() => { setEdit(selectedItem); requestAnimationFrame(() => document.getElementById('item-editor')?.scrollIntoView({ block: 'start' })) }} close={() => { setSelected(null); setEdit(null) }} />}
    {(adding || edit) && <CatalogueEditor key={edit?.id || 'new'} item={edit} state={state} run={run} busy={busy} done={() => { setSelected(null); setEdit(null); setAdding(false) }} cancel={() => { setEdit(null); setAdding(false) }} />}
    <CatalogueImport run={run} busy={busy} state={state} />
    <div className="split"><Form title="Add warehouse bin or transit location" busy={busy} onSubmit={data => run('location.save', { name: text(data, 'name'), warehouse: text(data, 'warehouse'), kind: text(data, 'kind'), barcode: text(data, 'barcode'), zone: text(data, 'zone') })}><Field label="Bin / location name" name="name" /><Field label="Warehouse" name="warehouse" /><Field label="Picking zone" name="zone" required={false} hint="Optional. Zone waves keep each zone’s picks separate until they merge at pack." /><Field label="Bin label barcode" name="barcode" required={false} hint="Optional. Pickers may also scan or type the bin name." /><label className="field"><span>Location kind</span><select aria-label="Location kind" name="kind"><option value="bin">Warehouse bin</option><option value="transit">In transit (never sellable)</option></select></label></Form><Form title="Add customer or supplier" busy={busy} onSubmit={data => run('party.save', { name: text(data, 'name'), kind: text(data, 'kind'), email: text(data, 'email') })}><Field label="Name" name="name" /><Field label="Email" name="email" type="email" required={false} /><label className="field"><span>Relationship</span><select aria-label="Relationship" name="kind"><option value="customer">Customer</option><option value="supplier">Supplier</option></select></label></Form></div>
    <section className="panel"><h2>Locations and counterparties</h2>
      {canEditBin && labelBin && <div ref={labelEditor}>
        <Form key={labelBin.id} title={`Bin barcode for ${labelBin.warehouse} / ${labelBin.name}`} submit="Save bin barcode" busy={busy} onSubmit={async data => {
          const { id, version, name, warehouse, kind } = labelBin
          if (await run('location.save', { id, version, name, warehouse, kind, barcode: text(data, 'barcode') })) setLabelBin(null)
        }}>
          <Field label="Barcode for this bin" name="barcode" required={false} defaultValue={labelBin.barcode || ''} hint="Use a short, unique code with printable ASCII characters." />
          <button type="button" className="link" onClick={() => setLabelBin(null)}>Cancel</button>
        </Form>
      </div>}
      {!locations.length && !records(state, 'parties').length ? <Empty>No locations or counterparties yet.</Empty> : <Table headings={['Name', 'Type', 'Warehouse', '']}>
        {locations.map(location => <tr key={location.id}>
          <td>{location.name}</td><td>{location.kind === 'transit' ? 'In transit' : 'Warehouse bin'}</td><td>{location.warehouse}</td>
          <td>{location.kind === 'bin' && <div className="actions">
            <a href={`/api/pier/stock-labels/bin/${location.id}`} target="_blank" rel="noreferrer">Print bin label</a>
            {canEditBin && <button className="link" onClick={() => {
              setLabelBin(location)
              requestAnimationFrame(() => labelEditor.current?.querySelector('input')?.focus())
            }}>Edit bin barcode</button>}
          </div>}</td>
        </tr>)}
        {records(state, 'parties').map(party => <tr key={party.id}><td>{party.name}</td><td>{words(party.kind)}</td><td>—</td><td /></tr>)}
      </Table>}
    </section>
  </>
}
