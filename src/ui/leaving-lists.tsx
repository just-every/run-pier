const lists: [string, string][] = [
  ['products', 'Products'], ['stock', 'Stock by bin and lot with cost'], ['customers', 'Customers and terms'], ['customer-prices', 'Customer prices'], ['suppliers', 'Suppliers'],
  ['open-sales-orders', 'Open sales orders'], ['open-purchase-orders', 'Open purchase orders'], ['invoices', 'Invoices and what is open'], ['invoice-lines', 'Invoice lines'], ['credit-notes', 'Credit notes'], ['payments', 'Payments received'], ['lots-shipped', 'Which lot went to whom'],
];

/** The owner's way out in ordinary files. */
export function LeavingLists() {
  return <details><summary>Take your records to another program</summary><section className="panel"><h2>Lists for another program or a bookkeeper</h2>
    <p className="muted">Each file opens in a spreadsheet and uses your own order, invoice and product numbers. An empty cell means Pier does not know the value. The lists show today; download them again on the day you leave.</p>
    <ul>{lists.map(([name, label]) => <li key={name}><a href={`/api/pier/lists/${name}.csv`} download>{label}</a></li>)}</ul>
  </section></details>;
}
