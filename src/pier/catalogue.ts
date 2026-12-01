import { parsePreparationGrant } from './preparation-scope';
import { typedFields } from './custom-fields';
import { parseCustomerGrant, parsePermissions } from './permissions';
import { parseVisibility } from './role-visibility';
import { committedSalesHistory } from './import-sales-history';
import {
  decimal,
  format,
  get,
  id,
  item,
  row,
  text,
  fresh,
  fail,
  requireRole,
  type Context,
  type Row,
} from "./model";
import { barcodesOf, same } from "./floor/codes";
import { catalogueFields, codeOwners, uniqueItemCodes } from "./catalogue-fields";
export function catalogue(c: Context, type: string, p: any): Row | undefined {
  if (type === "role.set") {
    requireRole(c, []);
    if (
      !["buyer", "operator", "sales", "finance", "warehouse", "viewer", "agent", "owner"].includes(
        p.role,
      )
    )
      fail("ROLE", "Unknown role");
    if (p.operatorId === c.actor.id)
      fail("ROLE", "Use native owner management to change your own authority.");
    if (p.role === "owner" && p.permissions !== undefined) fail("ROLE", "Owner authority cannot be restricted by a physical stock grant. Choose a staff role.");
    const preparationGrant = parsePreparationGrant(p.preparationGrant, p.role, c.s);
    if (preparationGrant && p.permissions !== undefined) fail("SCOPE", "Preparation and physical work use separate grants.");
    const old = c.s.roles.find((r) => r.id === p.operatorId);
    const customerGrant = parseCustomerGrant(p.customerGrant, p.role, c.s) ??
      (p.role === 'sales' && old?.role === 'sales' ? old.customerGrant : undefined);
    if (customerGrant && p.permissions !== undefined) fail("CUSTOMER_SCOPE", "Customer and physical work use separate grants.");
    const permissions = parsePermissions(p.permissions, c.s);
    const visibility = parseVisibility(p.visibility, p.role);
    if (old) {
      old.role = p.role;
      old.permissions = permissions;
      old.customerGrant = customerGrant;
      old.visibility = visibility;
      old.preparationGrant = preparationGrant;
      old.version++;
      return old;
    }
    return row(c, "roles", { id: text(p.operatorId), role: p.role, permissions, customerGrant, visibility, preparationGrant });
  }
  if (
    !["item.save", "location.save", "party.save", "supplierItem.save"].includes(
      type,
    )
  )
    return;
  requireRole(c, ["operator", "buyer", "warehouse"]);
  const collection =
    type === "item.save"
      ? "items"
      : type === "location.save"
        ? "locations"
        : type === "party.save"
          ? "parties"
          : "supplierItems";
  const old = p.id ? get(c.s, collection, p.id) : undefined;
  if (old) fresh(old, p.version);
  let data: any;
  if (p.customFields !== undefined) requireRole(c,[]);
  if (type === "item.save") {
    data = {
      ...(p.customFields === undefined ? old?.customFields ? {customFields:old.customFields} : {} : {customFields:typedFields(c.s,"item",p.customFields)}),
      sku: text(p.sku, "SKU"),
      name: text(p.name, "Name"),
      barcode: p.barcode ? text(p.barcode) : null,
      // A case barcode (GTIN-14/ITF-14) scans as one pack of packSize base units.
      caseBarcode: p.caseBarcode ? text(p.caseBarcode) : null,
      unit: text(p.unit, "Base unit"),
      packSize: format(decimal(p.packSize, true)),
      archived: p.archived === true,
      ...catalogueFields(c, p, old),
    };
    uniqueItemCodes(c.s, { ...data, id: old?.id ?? "new", version: 1 }, old);
    if (old && old.unit !== data.unit && committedSalesHistory(c.s).some(({ history }) => history.itemId === old.id))
      fail("HISTORY", "An item referenced by approved sales history cannot change its base unit. Create a new SKU.");
    if (
      old &&
      (c.s.movements.some((m) => m.itemId === old.id) ||
        c.s.kitDefinitions.some(k=>k.itemId===old.id || k.components.some((part:any)=>part.itemId===old.id)) ||
        c.s.supplierItems.some((terms) => terms.itemId === old.id) ||
        [...c.s.orders, ...c.s.purchaseOrders, ...c.s.counts].some((document) =>
          document.lines.some((line: any) => line.itemId === old.id),
        )) &&
      (old.unit !== data.unit || old.packSize !== data.packSize ||
        barcodesOf(old).some(b => barcodesOf({ ...data, id: old.id, version: 1 }).some(n => same(b.code, n.code) && b.quantity !== n.quantity)))
    )
      fail(
        "HISTORY",
        "An item referenced by stock, counts, supplier terms or orders cannot change its base unit or pack conversion. Create a new SKU.",
      );
  }
  if (type === "location.save") {
    data = {
      name: text(p.name),
      warehouse: text(p.warehouse),
      kind: p.kind,
      barcode: p.barcode ? text(p.barcode) : null,
      zone: p.zone === undefined ? old?.zone ?? null : p.zone ? text(p.zone, "Picking zone") : null,
    };
    for (const code of [data.barcode, data.name].filter(Boolean)) {
      const owners = codeOwners(c.s, code, undefined, old?.id).filter(o => code === data.barcode || o.kind !== 'bin');
      if (owners.length) fail("DUPLICATE", `Bin ${data.name}: code ${code} already belongs to ${owners.map(o => `${o.kind} ${o.name}`).join(', ')}.`, { owners });
    }
    if (!["bin", "transit"].includes(p.kind))
      fail("LOCATION", "Choose bin or transit.");
    if (
      old &&
      old.kind !== p.kind &&
      (c.s.movements.some((m) => m.locationId === old.id) ||
        c.s.counts.some((count) => count.locationId === old.id) ||
        committedSalesHistory(c.s).some(({ history }) => history.locationId === old.id))
    )
      fail("HISTORY", "Used location kind is immutable.");
  }
  if (type === "party.save") {
    data = {
      ...(p.customFields === undefined ? old?.customFields ? {customFields:old.customFields} : {} : {customFields:typedFields(c.s,p.kind,p.customFields)}), name: text(p.name), kind: p.kind, email: p.email ? text(p.email, "Email") : old?.email ?? null };
    if (data.email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(data.email)) fail("EMAIL", "Enter one valid email address.");
    if (!["supplier", "customer"].includes(p.kind))
      fail("PARTY", "Choose supplier or customer.");
    if (old && old.kind !== p.kind) fail("HISTORY", "Party kind is immutable.");
  }
  if (type === "supplierItem.save") {
    item(c.s, p.itemId);
    if (get(c.s, "parties", p.supplierId).kind !== "supplier")
      fail("SUPPLIER", "Select a supplier.");
    data = {
      supplierId: p.supplierId,
      itemId: p.itemId,
      code: text(p.code),
      packSize: format(decimal(p.packSize, true)),
      price: format(decimal(p.price)),
      minimum: format(decimal(p.minimum)),
      leadDays: Number(p.leadDays),
      ...(p.reorderQuantity !== undefined ? { reorderQuantity: p.reorderQuantity === null || p.reorderQuantity === '' ? null : format(decimal(p.reorderQuantity)) } : {}),
      ...(p.minimumValue !== undefined ? { minimumValue: p.minimumValue === null || p.minimumValue === '' ? null : format(decimal(p.minimumValue)) } : {}),
    };
    if (
      c.s.supplierItems.some(
        (terms) =>
          terms.id !== old?.id &&
          terms.itemId === data.itemId &&
          terms.supplierId === data.supplierId,
      )
    )
      fail(
        "DUPLICATE",
        "This supplier already has terms for the item. Update the current version explicitly.",
      );
    if (
      !Number.isSafeInteger(data.leadDays) ||
      data.leadDays < 0 ||
      data.leadDays > 3650
    )
      fail("LEAD", "Lead days must be 0–3650.");
  }
  if (old) {
    Object.assign(old, data, { version: old.version + 1 });
    return old;
  }
  return row(c, collection, data);
}
