import { type RecordData } from '../api';
import { Amount, Table } from '../controls';

export function TaxEvidence({ tax, title = 'Retained tax estimate', manualOrder = false, currency = 'USD', onRefresh, busy }: {
  tax: any; title?: string; manualOrder?: boolean; currency?: string; onRefresh?: () => void; busy?: boolean;
}) {
  if (!tax) return null;
  return <section className="panel" aria-label={title}><h2>{title}</h2>
    <p>{manualOrder ? tax.source : `${tax.status} · ${tax.source} · Provider: ${tax.providerCommit ?? 'not-configured'}`}</p>
    {tax.table && <p>Destination {tax.destination?.state} · table {tax.table.state} version {tax.table.version} · {tax.basis ?? 'destination'} basis{tax.originState ? ` · origin ${tax.originWarehouse}, ${tax.originState} · rate table version ${tax.rateTable?.version}` : ''}</p>}
    {tax.certificate && <p>Certificate {tax.certificate.number} · {tax.certificate.state} · expires {tax.certificate.expires}</p>}
    {tax.status === 'review' && <p role="status">{manualOrder ? 'Tax pending · Needs review' : 'Resolve the certificate, product code or jurisdiction in Settings, then revise this quote or prepare a new invoice draft.'}</p>}
    {!!tax.lines?.length && <Table className="tax-calculation" headings={['Line or charge', 'Product code', 'Taxable amount', 'Rate', 'Tax']} numeric={[2, 3, 4]}>
      {tax.lines.map((line: RecordData, index: number) => <tr key={line.lineId}><td>{line.kind === 'product' ? line.description ?? `Product ${index + 1}` : line.kind}</td><td>{line.taxCode ?? '—'}{line.exempt && <p>Exempt calculation</p>}</td><td><Amount value={line.taxableAmount}/></td><td>{manualOrder && line.taxable === false ? 'Not taxable' : `${line.rate}%`}</td><td><Amount value={line.amount}/></td></tr>)}
    </Table>}
    <p>Tax estimate <Amount value={tax.amount} unknown={manualOrder ? 'Pending' : 'Needs review'} dollars={manualOrder} currency={currency}/>{!manualOrder && '. This is not verified provider tax.'}</p>
    {manualOrder && <p>Estimated order total <Amount value={tax.estimatedTotal} unknown="Pending" dollars currency={currency} /></p>}
    {onRefresh && <button type="button" disabled={busy} onClick={onRefresh}>Refresh tax estimate</button>}
  </section>;
}
