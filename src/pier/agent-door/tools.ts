import type { ToolDefinition } from '../../modules/agent-door/index.ts'
import { catalogTools } from './catalog-tools'
import type { DoorHost } from './native'
import { readTools } from './read-tools'
import { returnTools } from './return-tools'
import { salesTools } from './sales-tools'
import { stockTools } from './stock-tools'

export const pierTools = (host: DoorHost): ToolDefinition[] => [...readTools(host), ...catalogTools(host), ...salesTools(host),...returnTools(host), ...stockTools(host)]

/** The door's own words to a connecting agent. */
export const instructions = 'Pier keeps this company\'s stock, orders and purchases. The usual day: read pier.orders.read, send what is ready, oldest first, and record each parcel with pier.dispatch.post; enter new orders with pier.orders.create; record deliveries with pier.receiving.post, then set the new stock aside for waiting orders with pier.orders.reserve. When goods come back, record them with pier.returns.manage; when an order is called off before it leaves, cancel it with pier.orders.cancel. Add a new product with pier.catalog.update before you order, count or sell it. Before promising anything, read pier.stock.read and promise only what is available. Correct stock or write it off with pier.counts.manage. Prepare purchases with pier.purchasing.plan; a person approves and commits them in Pier. Read pier.books.read for Pier’s accounting queue only. It cannot verify Stall exports or payouts. Record only what physically happened. A refusal gives Pier\'s reason; a pending answer waits for a person on the Agents page.'
