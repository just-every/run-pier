// Move-in screens in plain words: what each mapped field means, and source
// identities ("[\"Overflow\",\"C-02\"]") as the names people know them by.

const keys: Record<string, string> = { items: 'Item ID', locations: 'Bin ID', suppliers: 'Supplier ID', customers: 'Customer ID', positions: 'Stock row ID', orders: 'Order line ID', purchaseOrders: 'PO line ID', shippedSales: 'Shipped line ID', salesCredits: 'Credit line ID' }
const names: Record<string, string> = {
  sku: 'SKU', name: 'Name', barcode: 'Barcode', unit: 'Unit', packSize: 'Units per case', openingCost: 'Opening unit cost', salesPrice: 'General sales price', lotTracking: 'Kept in lots (TRUE or FALSE)', lot: 'Lot', expiry: 'Expiry date',
  warehouse: 'Warehouse', kind: 'Bin or transit', bin: 'Bin', itemKey: 'Item', locationKey: 'Bin', status: 'Stock status',
  quantity: 'Quantity', cost: 'Unit cost', orderKey: 'Sales order number', customerKey: 'Customer', fulfilled: 'Already fulfilled',
  promiseDate: 'Promise date', poKey: 'Purchase order number', supplierKey: 'Supplier', price: 'Unit price', value: 'Stock value',
  email: 'Email', contact: 'Contact name', phone: 'Phone', address1: 'Billing address', address2: 'Billing address line 2', city: 'City', state: 'State', postalCode: 'Postal code', country: 'Country', paymentTerms: 'Payment terms', creditLimit: 'Credit limit (USD)',
  customerPO: 'Customer PO', shipAddress1: 'Ship-to address', shipAddress2: 'Ship-to address line 2', shipCity: 'Ship-to city', shipState: 'Ship-to state', shipPostalCode: 'Ship-to postal code', shipCountry: 'Ship-to country',
  saleKey: 'Linked shipped line ID', invoiceNumber: 'Invoice number', creditNumber: 'Credit note number', channel: 'Channel', channelOrderId: 'Channel order ID', currency: 'Source currency', salesRep: 'Sales representative',
}
export const fieldLabel = (kind: string, field: string) => {
  if (field === 'key') return keys[kind] ?? 'Row ID'
  if (field === 'date') return kind === 'shippedSales' ? 'Ship date' : 'Credit date'
  if (field === 'price' && kind === 'shippedSales') return 'Net unit price'
  return names[field] ?? field
}

/** A source identity as people read it: a JSON list becomes "Overflow · C-02". */
export function identity(value: unknown): string {
  const text = String(value ?? '')
  if (!text.startsWith('[')) return text
  try { const parts = JSON.parse(text); return Array.isArray(parts) ? parts.map(identity).join(' · ') : text } catch { return text }
}
