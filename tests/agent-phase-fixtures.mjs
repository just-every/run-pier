import { randomUUID } from 'node:crypto';

/** A small shop's records for each policy round of the agent door's conformance run, entered by its owner. */
export default async function phaseFixtures({ request, cookie, origin }) {
  const tag = randomUUID().slice(0, 8);
  const command = async (type, payload) => {
    const response = await request(origin + '/api/pier/commands', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ commandId: randomUUID(), type, payload }) });
    const body = await response.json();
    if (!body.ok) throw new Error(`${type}: ${body.error?.code}`);
    return body.result;
  };
  const item = await command('item.save', { sku: `YARN-${tag}`, name: 'Merino skein', unit: 'each', packSize: '1' });
  const shelf = await command('location.save', { name: `Shelf ${tag}`, warehouse: 'Shop', kind: 'bin' });
  const crate = await command('location.save', { name: `Crate ${tag}`, warehouse: 'Shop', kind: 'bin' });
  const supplier = await command('party.save', { name: `Mill ${tag}`, kind: 'supplier' });
  const customer = await command('party.save', { name: `Knitter ${tag}`, kind: 'customer' });
  const draft = await command('po.draft', { supplierId: supplier.id, promiseDate: '2030-01-31', reason: 'Restock', lines: [{ itemId: item.id, quantity: '20', price: '4' }] });
  await command('po.approve', { poId: draft.id, version: draft.version });
  const po = await command('po.commit', { poId: draft.id, version: draft.version });
  // Ordered before the stock arrives, so it waits until the agent sets stock aside.
  const order = await command('order.create', { customerId: customer.id, warehouse: 'Shop', lines: [{ itemId: item.id, quantity: '2', price: '9' }] });
  await command('receipt.create', { poId: po.id, supplierReference: `First ${tag}`, lines: [{ poLineId: po.lines[0].id, locationId: crate.id, quantity: '5', cost: '4' }] });
  return { values: { shop: { item: item.id, shelf: shelf.id, crate: crate.id, supplier: supplier.id, customer: customer.id, po: po.id, poLine: po.lines[0].id, order: order.id, newSku: `SCARF-${tag}`, tag } } };
}
