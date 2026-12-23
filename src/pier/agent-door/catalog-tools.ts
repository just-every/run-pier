import type { ToolDefinition } from '../../modules/agent-door/index.ts'
import { get } from '../model'
import { load } from '../storage'
import { command, object, quantity, text, type DoorHost } from './native'
import { write } from './write-tool'

/** Saving an item clears what the form leaves empty, so a correction carries the fields the agent did not name. */
const kept = ['packSize', 'barcode', 'caseBarcode', 'archived']

export function catalogTools(host: DoorHost): ToolDefinition[] {
  return [
    write(host, {
      name: 'pier.catalog.update', title: 'Add or correct an item', clauses: ['PIER-001'],
      description: 'Adds an item the company sells or keeps, or with itemId and its current version from pier.stock.read corrects one: a field left out keeps what it says. A SKU or barcode belongs to one item, so adding it again is refused and names the item that has it. An item starts without stock: goods come in with pier.receiving.post or are found with pier.counts.manage. Once stock or an order uses it, its unit and pack size stay as they are.',
      inputSchema: object({ sku: text, name: text, unit: { ...text, description: 'What one is counted in, such as each. Every quantity of this item uses it.' }, packSize: { ...quantity, description: 'Units in a pack; 1 when left out' },
        barcode: text, caseBarcode: { ...text, description: 'The barcode on a full pack' }, category: text, variantFamily: { ...text, description: 'A name shared by the sizes or colours of one product' },
        itemId: text, version: { type: 'integer', minimum: 1 } }, ['sku', 'name', 'unit']),
      summary: async args => ({ items: [`${args.itemId ? 'Correct' : 'Add'} item ${args.sku} ${args.name}, counted in ${args.unit}`,
        ...['packSize', 'barcode', 'caseBarcode', 'category', 'variantFamily'].filter(field => args[field] !== undefined).map(field => `${field} ${args[field]}`)] }),
      run: async (args, ctx) => {
        const { itemId, ...fields } = args
        const old = itemId ? get(await load(host.env.DB), 'items', String(itemId)) : undefined
        const saved = await command(host, ctx, 'item.save', { packSize: '1', ...(old ? { ...Object.fromEntries(kept.map(field => [field, old[field]])), id: old.id } : {}), ...fields })
        return { item: Object.fromEntries(['id', 'version', 'sku', 'name', 'unit', 'packSize', 'barcode', 'caseBarcode', 'category', 'variantFamily'].map(field => [field, saved[field] ?? null])) }
      },
    }),
  ]
}
