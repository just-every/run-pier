export interface ChannelConfig {
  provider: 'stall' | 'woocommerce' | 'shopify' | 'amazon'
  baseUrl: string
  credentials: Record<string, string>
}

export interface Listing {
  externalId: string
  sku: string
  title: string
  inventoryItemId?: string
  locationId?: string
}

/** What the customer paid for the whole order: goods at full price, less their discount, then all that came on top. */
export interface ChannelCharges {
  goods: string
  discount: string
  downloads: string
  postage: string
  tax: string
  total: string
}

/** Money the shop sent back. `waiting` has not reached the buyer; `failed` never did, or came back. */
export interface ChannelRefund {
  id: string
  amount: string
  at?: string
  status: 'paid' | 'waiting' | 'failed'
  /** Made at the card provider itself. The shop's order does not know yet what it was for. */
  unrecorded?: true
}

export interface ChannelOrder {
  externalId: string
  charges?: ChannelCharges
  refunds?: ChannelRefund[]
  /** Why no money came in here for this order, though the shop calls it paid. */
  notPaidHere?: string
  /** The prices already contain sales tax. */
  taxInside?: true
  /** The day staff received a payment that no provider confirms. No bank entry follows from it, so the invoice stays owed. */
  paidOn?: string
  payment?: { provider: 'stripe'; reference: string; amount: string; currency: string; paidAt: string; orderReference: string }
  reservationId?: string
  shipTo?: {address1?:string;state?:string;postalCode?:string;country?:string}
  channelLocation?: string
  reference: string
  customer: string
  currency: string
  lines: { externalId: string; listingExternalId?: string; sku: string; quantity: string; price?: string }[]
}

/** stock resolves on provider acceptance, which is not proof of asynchronous processing. */
export interface Adapter {
  listings(): Promise<Listing[]>
  orders(): Promise<ChannelOrder[]>
  stock(listing: Listing, quantity: string, admission?: { idempotencyKey: string; beforeWrite: () => Promise<void> }): Promise<void>
}
