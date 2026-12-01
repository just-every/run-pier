import type { Preset, SystemGuide } from './import-presets';
import { fail } from './model';

export const zohoItemFields = ['key', 'sku', 'name', 'barcode', 'unit', 'packSize'];

export const zohoInventory = {
  id: 'zoho-inventory',
  name: 'Zoho Inventory',
  guide: {
    menu: 'In Zoho Inventory, go to Items → Items → menu → Export Items. Choose CSV and leave the password blank. Exclude services and inactive items from your cutover.',
    exports: [{ label: 'Items', how: 'Include Item ID, Item Name, SKU, Usage unit (Unit), Item Type, Status and UPC. Created Time and other source columns stay with the original.' }],
  } satisfies SystemGuide,
  presets: [{
    id: 'items',
    label: 'Items',
    kind: 'items',
    signature: [['Item ID'], ['Item Name'], ['SKU'], ['Usage unit', 'Usage Unit', 'Unit'], ['Item Type', 'Type'], ['Status']],
    columns: { key: ['Item ID'], sku: ['SKU'], name: ['Item Name'], unit: ['Usage unit', 'Usage Unit', 'Unit'], barcode: ['UPC'] },
    constants: { packSize: '1' },
    reasons: {
      'Item Type': 'Checked for inventory items; other item types stay in the original.',
      Type: 'Checked for inventory items; other item types stay in the original.',
      Status: 'Checked for active items; inactive items stay in the original.',
      'Created Time': 'The original creation time stays in the export. Pier records when the item is imported.',
    },
  }] satisfies Preset[],
};

export function validateZohoItem(row: Record<string, string>) {
  const itemType = (row['Item Type'] ?? row.Type)?.trim().toLowerCase();
  if (itemType !== 'inventory' || row['Product Type']?.trim().toLowerCase() === 'service')
    fail('ZOHO_ITEM_TYPE', 'Only Zoho Inventory items of type Inventory can become Pier SKUs. Include Item Type and retain other rows with a reason.');
  if (row.Status?.trim().toLowerCase() !== 'active')
    fail('ZOHO_ITEM_STATUS', 'Only active Zoho Inventory items can become Pier SKUs. Include Status and retain inactive rows with a reason.');
}
