import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { installation, basics, buy, receive, parse } from "./harness.mjs";

const history = (state) => Object.fromEntries([
  "items", "locations", "positions", "movements", "reservations", "supplierItems",
  "purchaseOrders", "receipts", "orders", "shipments", "returns", "transfers", "counts", "commands",
].map((key) => [key, state[key]]));
const exportedHistory = async (h) => {
  const response = await h.request("/api/pier/export");
  assert.equal(response.status, 200);
  return history(await response.json());
};
const refusesHistory = async (h, type, payload) => {
  const before = history(await h.state()), exported = await exportedHistory(h);
  await h.command(type, payload, { error: "HISTORY" });
  assert.deepEqual(history(await h.state()), before, "refusal preserves definitions and all physical and document effects");
  assert.deepEqual(await exportedHistory(h), exported, "refusal preserves exact successful command results and history");
};
async function exactNativeProposalConsequences(h) {
  const b = await basics(h);
  const supply = await buy(h, b, '10');
  await receive(h, b, supply, '10');
  const from = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '6' }] });
  const to = await h.command('order.create', { customerId: b.customer.id, lines: [{ itemId: b.item.id, quantity: '7' }] });
  const entered = await fetch(`${h.origin}/auth/dev/enter?as=member`, { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const agent = await (await h.request('/auth/session', { as })).json();
  const human = await (await h.request('/auth/session')).json();
  assert.notEqual(agent.operator.id, human.operator.id);
  const grantIds = [b.item.id, b.source.id, b.destination.id, b.supplier.id, supply.id, from.id, to.id];
  await h.command('role.set', { operatorId: agent.operator.id, role: 'agent', preparationGrant: { evidenceIds: grantIds } });
  const exported = async () => {
    const response = await h.request('/api/pier/export');
    assert.equal(response.status, 200);
    const { exportedAt, ...business } = await response.json();
    return business;
  };
  const prepare = (kind, plan, evidence) => h.command('proposal.prepare', {
    kind, plan, evidence, assumptions: 'Observed physical stock and exact current customer demand',
  }, { as });
  const apply = async proposal => {
    await h.command('proposal.approve', { proposalId: proposal.id, version: proposal.version });
    const commandId = randomUUID(), payload = { proposalId: proposal.id, version: proposal.version };
    const result = await h.command('proposal.execute', payload, { commandId });
    const after = await exported();
    assert.deepEqual(await h.command('proposal.execute', payload, { commandId }), result);
    assert.deepEqual(await exported(), after, 'identical application recovery adds no second business effect');
    await h.command('proposal.execute', payload, { error: 'STALE' });
    assert.deepEqual(await exported(), after, 'an old proposal version cannot apply again under a new command identity');
    return after;
  };
  const initial = await exported();
  const quantity = (state, orderId) => state.reservations.filter(row => row.orderId === orderId).reduce((n, row) => n + BigInt(row.quantity), 0n);
  assert.equal(quantity(initial, from.id), 6000000n);
  assert.equal(quantity(initial, to.id), 4000000n);
  const allocation = await prepare('reallocation', { fromOrderId: from.id, toOrderId: to.id, itemId: b.item.id, quantity: '2' }, [from.id, to.id]);
  const reallocated = await apply(allocation);
  assert.equal(quantity(reallocated, from.id), 4000000n);
  assert.equal(quantity(reallocated, to.id), 6000000n);
  assert.ok(reallocated.reservations.every(row => row.itemId === b.item.id && row.locationId === b.source.id));
  for (const key of ['movements', 'purchaseOrders', 'receipts', 'counts', 'shipments', 'imports'])
    assert.deepEqual(reallocated[key], initial[key], 'reallocation changes reservations only');
  for (const original of [from, to]) {
    const changed = reallocated.orders.find(row => row.id === original.id);
    const before = initial.orders.find(row => row.id === original.id);
    assert.deepEqual(changed, { ...before, version: before.version + 1 });
  }
  assert.equal(reallocated.proposals.find(row => row.id === allocation.id).approval.actorId, human.operator.id);
  let count = await h.command('count.capture', { locationId: b.source.id });
  count = await h.command('count.record', { countId: count.id, version: count.version, lines: [{ itemId: b.item.id, status: 'sellable', quantity: '12' }], reason: 'synthetic-pier: physical recount found two extra units' });
  await h.command('role.set', { operatorId: agent.operator.id, role: 'agent', preparationGrant: { evidenceIds: [...grantIds, count.id] } });
  const old = await prepare('count-drift', { countId: count.id, version: count.version }, [count.id]);
  await h.command('proposal.approve', { proposalId: old.id, version: old.version });
  count = await h.command('count.record', { countId: count.id, version: count.version, lines: [{ itemId: b.item.id, status: 'sellable', quantity: '13' }], reason: 'synthetic-pier: corrected physical recount found three extra units' });
  const beforeRefusal = await exported();
  await h.command('proposal.execute', { proposalId: old.id, version: old.version }, { error: 'STALE' });
  assert.deepEqual(await exported(), beforeRefusal, 'changed count input refuses with no stock, approval or successful command effect');
  const current = await prepare('count-drift', { countId: count.id, version: count.version }, [count.id]);
  const beforeCount = await exported();
  const counted = await apply(current);
  const added = counted.movements.filter(row => !beforeCount.movements.some(old => old.id === row.id));
  assert.equal(added.length, 1);
  assert.equal(added[0].quantity, '3000000');
  assert.equal(added[0].itemId, b.item.id);
  assert.equal(added[0].locationId, b.source.id);
  assert.equal(added[0].status, 'sellable');
  assert.equal(added[0].documentId, count.id);
  assert.equal(added[0].actorId, human.operator.id);
  assert.equal(counted.movements.reduce((n, row) => n + BigInt(row.quantity), 0n), 13000000n);
  const posted = counted.counts.find(row => row.id === count.id);
  assert.equal(posted.status, 'posted');
  assert.equal(posted.version, count.version + 1);
  assert.deepEqual(posted.approval, { actorId: human.operator.id, version: count.version, at: added[0].createdAt });
  for (const key of ['orders', 'reservations', 'purchaseOrders', 'receipts', 'shipments', 'imports'])
    assert.deepEqual(counted[key], beforeCount[key], 'count application posts only the reviewed count consequence');
  await h.invariant();
}

test("Pier public Worker and D1 wholesale journey", async (t) => {
  const outbound = [];
  const outboundService = request => { outbound.push(new URL(request.url).origin); throw new Error('Native stock does not authorize external access.'); };
  const h = await installation({ outboundService });
  t.after(async () => { assert.deepEqual(outbound, [], "the complete native stock/import/return/count journey requires no external account or outbound request"); await h.close(); });
  let b, po, receipt, order, shipment, returned;
  await t.test(
    "01 item definitions and archive preserve used history",
    async (t) => {
      assert.equal((await h.state()).items.length, 0);
      b = await basics(h);
      await h.command(
        "item.save",
        { sku: "BOLT", name: "Duplicate", unit: "each", packSize: "1" },
        { error: "DUPLICATE" },
      );
      await h.command(
        "item.save",
        { sku: "BAD", name: "Bad", unit: "each", packSize: "0.0000001" },
        { error: "DECIMAL" },
      );
      const definitions = await installation({ outboundService });
      t.after(() => definitions.close());
      const d = await basics(definitions);
      // Each item has only the named reference: one guard cannot mask another.
      const referenced = [];
      const terms = await definitions.command("supplierItem.save", {
        supplierId: d.supplier.id, itemId: d.item.id, code: "synthetic-pier-1-terms",
        packSize: "0.5", price: "0.25", minimum: "0", leadDays: 3,
      });
      assert.equal(terms.itemId, d.item.id);
      referenced.push(d.item);
      const createItem = (suffix) => definitions.command("item.save", {
        sku: `synthetic-pier-1-${suffix}`, name: `Definition ${suffix}`, unit: "each", packSize: "0.5",
      });
      const purchaseItem = await createItem("purchase");
      const draft = await definitions.command("po.draft", {
        supplierId: d.supplier.id, promiseDate: "2026-11-01", reason: "Definition reference",
        lines: [{ itemId: purchaseItem.id, quantity: "1.25", price: "0.25" }],
      });
      assert.equal(draft.lines[0].quantity, "1.25");
      referenced.push(purchaseItem);
      const salesItem = await createItem("sales");
      const demand = await definitions.command("order.create", {
        customerId: d.customer.id, lines: [{ itemId: salesItem.id, quantity: "0.75" }],
      });
      assert.equal(demand.lines[0].backorder, "0.75");
      referenced.push(salesItem);
      const countItem = await createItem("count");
      const captured = await definitions.command("count.capture", { locationId: d.destination.id });
      const count = await definitions.command("count.record", {
        countId: captured.id, version: captured.version, reason: "Physical empty-bin count",
        lines: [{ itemId: countItem.id, status: "sellable", quantity: "0" }],
      });
      assert.equal(count.lines[0].quantity, "0");
      referenced.push(countItem);
      let opening = await definitions.command("import.stage", {
        namespace: "synthetic-pier-1", sourceVersion: "1", exportedAt: "2026-10-13T00:00:00Z",
        filters: "one physical opening", cutoffTimezone: "America/Chicago", currency: "USD", mappingRevision: "1",
        files: [
          { name: "items.csv", kind: "items", csv: "key,sku,name,barcode,unit,packSize\nstock,synthetic-pier-1-movement,Movement only,,each,0.5\n" },
          { name: "locations.csv", kind: "locations", csv: "key,name,warehouse,kind\nbin,synthetic-pier-1-bin,North,bin\n" },
          { name: "positions.csv", kind: "positions", csv: "key,itemKey,locationKey,status,quantity,unit,cost\nopening,stock,bin,sellable,1.25,each,0.25\n" },
        ],
      });
      assert.deepEqual(opening.errors, []);
      for (const stage of ["mapped", "reconciled", "shadow", "frozen"])
        opening = await definitions.command("import.review", {
          batchId: opening.id, version: opening.version, stage, reason: "Reconciled physical opening",
        });
      await definitions.command("import.commit", { batchId: opening.id, version: opening.version });
      const seeded = await definitions.state();
      const movementItem = seeded.items.find((item) => item.sku === "synthetic-pier-1-movement");
      const movementBin = seeded.locations.find((location) => location.name === "synthetic-pier-1-bin");
      assert.equal(seeded.movements.find((movement) => movement.itemId === movementItem.id).quantity, "1250000");
      referenced.push(movementItem);
      for (const item of referenced) {
        assert.equal(item.unit, "each");
        assert.equal(item.packSize, "0.5");
        await refusesHistory(definitions, "item.save", { ...item, unit: "kg" });
        await refusesHistory(definitions, "item.save", { ...item, packSize: "0.25" });
      }
      // A count alone freezes an empty bin; movement alone freezes a stock bin and transit.
      await refusesHistory(definitions, "location.save", { ...d.destination, kind: "transit" });
      await refusesHistory(definitions, "location.save", { ...movementBin, kind: "transit" });
      const transfer = await definitions.command("transfer.send", {
        itemId: movementItem.id, fromLocationId: movementBin.id, toLocationId: d.source.id,
        transitLocationId: d.transit.id, quantity: "0.5", reason: "Physical transit reference",
      });
      assert.equal(transfer.quantity, "0.5");
      const transitState = await definitions.invariant();
      assert.equal(transitState.positions.find((position) => position.itemId === movementItem.id && position.locationId === d.transit.id).quantity, "0.5");
      assert.equal(transitState.positions.find((position) => position.itemId === movementItem.id && position.locationId === movementBin.id).quantity, "0.75");
      await refusesHistory(definitions, "location.save", { ...d.transit, kind: "bin" });
      await h.invariant();
    },
  );
  await t.test("02 supplier terms are exact snapshots", async (t) => {
    const terms = await h.command("supplierItem.save", {
      supplierId: b.supplier.id,
      itemId: b.item.id,
      code: "M-B",
      packSize: "0.5",
      price: "0.25",
      minimum: "0",
      leadDays: 3,
    });
    po = await buy(h, b);
    assert.equal(po.lines[0].terms.id, terms.id);
    assert.equal(po.lines[0].terms.price, "0.25");
    const historyInstallation = await installation({ outboundService });
    t.after(() => historyInstallation.close());
    const historyBasics = await basics(historyInstallation);
    const historyItem = await historyInstallation.command("item.save", {
      sku: "synthetic-pier-2", name: "Historical supplier terms", unit: "each", packSize: "1",
    });
    const originalTerms = await historyInstallation.command("supplierItem.save", {
      supplierId: historyBasics.supplier.id, itemId: historyItem.id, code: "synthetic-pier-2-original",
      packSize: "1", price: "2.5", minimum: "1", leadDays: 3,
    });
    const historicalPo = await historyInstallation.command("po.draft", {
      supplierId: historyBasics.supplier.id, promiseDate: "2026-11-01", reason: "Retain agreed supplier terms",
      lines: [{ itemId: historyItem.id, quantity: "4", price: "2.5" }],
    });
    await historyInstallation.command("po.approve", { poId: historicalPo.id, version: historicalPo.version });
    await historyInstallation.command("po.commit", { poId: historicalPo.id, version: historicalPo.version });
    const historicalReceipt = await historyInstallation.command("receipt.create", {
      poId: historicalPo.id, supplierReference: "synthetic-pier-2-receipt",
      lines: [{ poLineId: historicalPo.lines[0].id, locationId: historyBasics.source.id, quantity: "2", cost: "2.5" }],
    });
    const originalState = await historyInstallation.state();
    const originalPo = originalState.purchaseOrders.find((p) => p.id === historicalPo.id);
    const changedTerms = await historyInstallation.command("supplierItem.save", {
      ...originalTerms, code: "synthetic-pier-2-revised", packSize: "2", price: "3.75", minimum: "2", leadDays: 8,
    });
    assert.equal(changedTerms.version, originalTerms.version + 1);
    assert.equal(changedTerms.price, "3.75");
    const revisedState = await historyInstallation.state();
    assert.deepEqual(revisedState.supplierItems.find((r) => r.id === changedTerms.id), changedTerms);
    assert.deepEqual(revisedState.purchaseOrders.find((p) => p.id === historicalPo.id), originalPo);
    assert.deepEqual(revisedState.receipts.find((r) => r.id === historicalReceipt.id), historicalReceipt);
    const exportedResponse = await historyInstallation.request("/api/pier/export");
    assert.equal(exportedResponse.status, 200);
    const exported = await exportedResponse.json();
    const retainedLine = exported.purchaseOrders.find((p) => p.id === historicalPo.id).lines[0];
    assert.equal(retainedLine.quantity, "4");
    assert.equal(retainedLine.received, "2");
    assert.equal(retainedLine.price, "2.5");
    assert.deepEqual(retainedLine.terms, originalTerms);
    const retainedReceipt = exported.receipts.find((r) => r.id === historicalReceipt.id);
    assert.equal(retainedReceipt.poId, historicalPo.id);
    assert.equal(retainedReceipt.lines[0].poLineId, retainedLine.id);
    assert.equal(retainedReceipt.lines[0].quantity, "2");
    assert.equal(retainedReceipt.lines[0].cost, "2.5");
    assert.equal(retainedReceipt.lines[0].costTotal, "5.000000000000");
    assert.equal(exported.movements.find((m) => m.id === retainedReceipt.lines[0].movementId).documentId, historicalReceipt.id);
    const history = (s) => ({ supplierItems: s.supplierItems, purchaseOrders: s.purchaseOrders,
      receipts: s.receipts, movements: s.movements, positions: s.positions, commands: s.commands });
    const beforeDuplicate = history(await historyInstallation.state());
    await historyInstallation.command("supplierItem.save", {
      supplierId: historyBasics.supplier.id, itemId: historyItem.id, code: "synthetic-pier-2-duplicate",
      packSize: "1", price: "1", minimum: "1", leadDays: 1,
    }, { error: "DUPLICATE" });
    assert.deepEqual(history(await historyInstallation.state()), beforeDuplicate);
    await historyInstallation.invariant();
    await h.invariant();
  });
  await t.test(
    "03 CSV preview review opening inventory and original custody",
    async () => {
      const batch = await h.command("import.stage", {
        namespace: "opening",
        sourceVersion: "sheet-1",
        exportedAt: "2026-10-13T00:00:00Z",
        filters: "all",
        cutoffTimezone: "Australia/Brisbane",
        currency: "USD",
        mappingRevision: "1",
        files: [
          {
            name: "items.csv",
            kind: "items",
            csv: "key,sku,name,barcode,unit,packSize\nbolt2,NUT,Nut,,each,1\n",
          },
          {
            name: "locations.csv",
            kind: "locations",
            csv: "key,name,warehouse,kind\nbin2,C1,North,bin\n",
          },
          {
            name: "positions.csv",
            kind: "positions",
            csv: "key,itemKey,locationKey,status,quantity,unit,cost\nopening1,bolt2,bin2,sellable,0.3,each,0.2\n",
          },
        ],
      });
      assert.deepEqual(batch.errors, []);
      assert.equal((await h.state()).movements.length, 0);
      let review = batch;
      for (const stage of ["mapped", "reconciled", "shadow", "frozen"])
        review = await h.command("import.review", {
          batchId: batch.id,
          version: review.version,
          stage,
          reason: "Reviewed source and reconciled physical count",
        });
      const committed = await h.command("import.commit", {
        batchId: batch.id,
        version: review.version,
      });
      assert.equal(committed.status, "committed");
      assert.equal(committed.source.artifacts.length, 3);
      const replay = await h.command("import.stage", {
        namespace: "opening",
        sourceVersion: "sheet-1",
        exportedAt: "2026-10-13T00:00:00Z",
        filters: "all",
        cutoffTimezone: "Australia/Brisbane",
        currency: "USD",
        mappingRevision: "1",
        files: batch.source.artifacts.map((a, i) => ({
          name: a.name,
          kind: ["items", "locations", "positions"][i],
          csv: Buffer.from(a.original.base64, "base64").toString(),
        })),
      });
      assert.equal(replay.reconciliation.unchangedRows, 3);
      await h.invariant();
    },
  );
  await t.test(
    "04 simultaneous sales reserve last fractional units with durable outcomes",
    async () => {
      receipt = await receive(h, b, po, "1.25");
      const payload = {
          customerId: b.customer.id,
          lines: [{ itemId: b.item.id, quantity: "1" }],
        },
        keys = [randomUUID(), randomUUID()];
      const [a, z] = await Promise.all(
        keys.map((commandId) =>
          h.command("order.create", payload, { commandId }),
        ),
      );
      const s = await h.invariant();
      assert.equal(
        s.reservations
          .filter((r) => r.itemId === b.item.id)
          .reduce((n, r) => n + BigInt(r.quantity), 0n),
        1250000n,
      );
      assert.equal(
        parse(a.lines[0].backorder) + parse(z.lines[0].backorder),
        750000n,
      );
      assert.deepEqual(
        await h.command("order.create", payload, { commandId: keys[0] }),
        a,
      );
      await h.command(
        "order.create",
        { ...payload, promiseDate: "changed" },
        { commandId: keys[0], error: "IDEMPOTENCY" },
      );
      order = a.lines[0].reserved === "1" ? a : z;
    },
  );
  await t.test(
    "05 exact purchase approval and agent preparation leave expected separate",
    async () => {
      const draft = await h.command("po.draft", {
        supplierId: b.supplier.id,
        promiseDate: "2026-12-01",
        reason: "More demand",
        lines: [{ itemId: b.item.id, quantity: "2", price: "0.3" }],
      });
      await h.command(
        "po.commit",
        { poId: draft.id, version: draft.version },
        { error: "APPROVAL" },
      );
      await h.command("po.approve", { poId: draft.id, version: draft.version });
      const revised = await h.command("po.revise", {
        poId: draft.id,
        version: draft.version,
        supplierId: b.supplier.id,
        promiseDate: "2026-12-02",
        reason: "Changed promise",
        lines: [{ itemId: b.item.id, quantity: "3", price: "0.3" }],
      });
      await h.command(
        "po.commit",
        { poId: draft.id, version: draft.version },
        { error: "STALE" },
      );
      await h.command(
        "po.commit",
        { poId: draft.id, version: revised.version },
        { error: "APPROVAL" },
      );
      const proposal = await h.command("proposal.prepare", {
        kind: "replenishment",
        assumptions:
          "Observed backorders and supplier lead time; censored sales are not demand.",
        evidence: [order.id],
        plan: { poId: draft.id },
      });
      await h.command("proposal.approve", {
        proposalId: proposal.id,
        version: proposal.version,
      });
      await h.command("proposal.execute", {
        proposalId: proposal.id,
        version: proposal.version,
      });
      await h.invariant();
      const proposalInstallation = await installation({ outboundService });
      try { await exactNativeProposalConsequences(proposalInstallation); }
      finally { await proposalInstallation.close(); }
    },
  );
  await t.test(
    "05b documents carry their own references and changes name who made them",
    async () => {
      const s = await h.state();
      for (const [rows, prefix] of [
        [s.orders, "SO-"],
        [s.purchaseOrders, "PO-"],
      ]) {
        const references = rows.map((row) => row.reference);
        assert.ok(rows.length >= 2);
        assert.ok(references.every((value) => value.startsWith(prefix)));
        assert.equal(new Set(references).size, rows.length);
      }
      const names = new Map(s.people.map((person) => [person.id, person.name]));
      assert.ok(s.movements.length);
      assert.ok(
        s.movements.every((movement) => names.get(movement.actorId) === "Owner"),
      );
    },
  );
  await t.test(
    "06 partial receipts and failed multi-line receipt are atomic",
    async () => {
      const key = randomUUID(),
        payload = {
          poId: po.id,
          supplierReference: "Partial 2",
          lines: [
            {
              poLineId: po.lines[0].id,
              locationId: b.source.id,
              quantity: "0.1",
              cost: "0.2",
            },
          ],
        };
      const r = await h.command("receipt.create", payload, { commandId: key });
      assert.deepEqual(
        await h.command("receipt.create", payload, { commandId: key }),
        r,
      );
      assert.equal(r.lines[0].costTotal, "0.020000000000");
      const businessState = async () => {
        const response = await h.request("/api/pier/export");
        assert.equal(response.status, 200);
        const { exportedAt, auditEvents, ...business } = await response.json();
        return business;
      };
      const beforeInvalid = await businessState();
      const before = (await h.state()).movements.length;
      await h.command(
        "receipt.create",
        {
          ...payload,
          lines: [
            ...payload.lines,
            {
              poLineId: "missing",
              locationId: b.source.id,
              quantity: "1",
              cost: "1",
            },
          ],
        },
        { error: "LINE" },
      );
      assert.equal((await h.state()).movements.length, before);
      assert.deepEqual(await businessState(), beforeInvalid);
      { // Retain main’s independent two-line receipt scenario.

      const receiptItems = await Promise.all([1, 2].map((n) => h.command("item.save", {
        sku: `synthetic-pier-6-${n}`, name: `Partial receipt item ${n}`, unit: "each", packSize: "0.1",
      })));
      const multiPo = await h.command("po.draft", {
        supplierId: b.supplier.id, destinationWarehouse: "North", promiseDate: "2026-11-01",
        reason: "Receive both lines in parts",
        lines: [{ itemId: receiptItems[0].id, quantity: "3", price: "0.2" },
          { itemId: receiptItems[1].id, quantity: "5", price: "0.35" }],
      });
      await h.command("po.approve", { poId: multiPo.id, version: multiPo.version });
      await h.command("po.commit", { poId: multiPo.id, version: multiPo.version });
      const receiptLines = [{ poLineId: multiPo.lines[0].id, locationId: b.source.id, quantity: "1.2", cost: "0.2" },
        { poLineId: multiPo.lines[1].id, locationId: b.source.id, quantity: "2.5", cost: "0.35" }];
      const multiPayload = { poId: multiPo.id, supplierReference: "synthetic-pier-6-receipt", lines: receiptLines };
      const multiKey = randomUUID();
      const posted = await h.command("receipt.create", multiPayload, { commandId: multiKey });
      const received = await h.state();
      const receivedPo = received.purchaseOrders.find((p) => p.id === multiPo.id);
      for (const [index, expected] of [[0, "1.8"], [1, "2.5"]]) {
        const itemId = receiptItems[index].id;
        const line = receivedPo.lines[index];
        assert.equal(line.received, receiptLines[index].quantity);
        assert.equal(parse(line.quantity) - parse(line.received), parse(expected));
        assert.equal(received.warehouseStocks.find((s) => s.itemId === itemId && s.warehouse === "North").expected, expected);
        assert.equal(received.companyStocks.find((s) => s.itemId === itemId).expected, expected);
        assert.equal(received.movements.filter((m) => m.itemId === itemId && m.status === "sellable").reduce((n, m) => n + BigInt(m.quantity), 0n), parse(receiptLines[index].quantity));
        assert.equal(received.positions.find((p) => p.itemId === itemId && p.locationId === b.source.id && p.status === "sellable").quantity, receiptLines[index].quantity);
        assert.equal(posted.lines[index].poLineId, line.id);
        assert.equal(posted.lines[index].cost, receiptLines[index].cost);
        assert.equal(posted.lines[index].costTotal, ["0.240000000000", "0.875000000000"][index]);
      }
      const receiptBusiness = (s) => ({ purchaseOrders: s.purchaseOrders, receipts: s.receipts,
        movements: s.movements, positions: s.positions, reservations: s.reservations, commands: s.commands });
      assert.deepEqual(await h.command("receipt.create", multiPayload, { commandId: multiKey }), posted);
      assert.deepEqual(receiptBusiness(await h.state()), receiptBusiness(received));
      const secondReceipt = await h.command("receipt.create", {
        ...multiPayload, supplierReference: "synthetic-pier-6-second-receipt",
        lines: [{ ...receiptLines[0], quantity: "0.3" }, { ...receiptLines[1], quantity: "0.5" }],
      });
      const cumulative = await h.state();
      const cumulativePo = cumulative.purchaseOrders.find((p) => p.id === multiPo.id);
      for (const [index, quantity, expected] of [[0, "1.5", "1.5"], [1, "3", "2"]]) {
        const itemId = receiptItems[index].id;
        assert.equal(cumulativePo.lines[index].received, quantity);
        assert.equal(parse(cumulativePo.lines[index].quantity) - parse(quantity), parse(expected));
        assert.equal(cumulative.warehouseStocks.find((s) => s.itemId === itemId && s.warehouse === "North").expected, expected);
        assert.equal(cumulative.movements.filter((m) => m.itemId === itemId && m.status === "sellable").reduce((n, m) => n + BigInt(m.quantity), 0n), parse(quantity));
        assert.equal(cumulative.positions.find((p) => p.itemId === itemId && p.locationId === b.source.id && p.status === "sellable").quantity, quantity);
        assert.equal(secondReceipt.lines[index].costTotal, ["0.060000000000", "0.175000000000"][index]);
      }
      const beforeLimit = receiptBusiness(await h.state());
      await h.command("receipt.create", {
        ...multiPayload, lines: [{ ...receiptLines[0], quantity: "0.1" }, { ...receiptLines[1], quantity: "2.6" }],
      }, { error: "RECEIPT_LIMIT" });
      assert.deepEqual(receiptBusiness(await h.state()), beforeLimit);
      await h.invariant();
      }
      { // Add the candidate’s full-export and cost-link reconciliation.

      const first = await h.command("item.save", {
        sku: "synthetic-pier-1", name: "Partial receipt first SKU", unit: "each", packSize: "1",
      });
      const second = await h.command("item.save", {
        sku: "synthetic-pier-2", name: "Partial receipt second SKU", unit: "each", packSize: "1",
      });
      const multi = await h.command("po.draft", {
        supplierId: b.supplier.id,
        destinationWarehouse: b.source.warehouse,
        promiseDate: "2026-11-01",
        reason: "Reconcile independent partial deliveries for two SKUs",
        lines: [
          { itemId: first.id, quantity: "3.5", price: "0.2" },
          { itemId: second.id, quantity: "7.25", price: "1.2" },
        ],
      });
      await h.command("po.approve", { poId: multi.id, version: multi.version });
      await h.command("po.commit", { poId: multi.id, version: multi.version });
      const assertRemaining = async (received, remaining) => {
        const state = await h.invariant();
        const current = state.purchaseOrders.find(row => row.id === multi.id);
        assert.equal(current.status, "committed");
        for (const [index, item, original] of [[0, first, "3.5"], [1, second, "7.25"]]) {
          const line = current.lines.find(row => row.id === multi.lines[index].id);
          assert.equal(line.itemId, item.id);
          assert.equal(line.quantity, original);
          assert.equal(line.received, received[index]);
          assert.equal(parse(original) - parse(line.received), parse(remaining[index]));
          const company = state.companyStocks.find(row => row.itemId === item.id);
          const warehouse = state.warehouseStocks.find(row => row.itemId === item.id && row.warehouse === b.source.warehouse);
          assert.equal(company.expected, remaining[index]);
          assert.equal(warehouse.expected, remaining[index]);
          assert.equal(company.onHand, received[index]);
          assert.equal(company.available, received[index]);
          assert.equal(company.reserved, "0");
          const movements = state.movements.filter(row => row.itemId === item.id);
          assert.equal(movements.reduce((sum, row) => sum + BigInt(row.quantity), 0n), parse(received[index]));
          assert.ok(movements.every(row => row.locationId === b.source.id && row.status === "sellable"));
          const positions = state.positions.filter(row => row.itemId === item.id);
          assert.equal(positions.length, received[index] === "0" ? 0 : 1);
          if (positions.length) assert.equal(positions[0].quantity, received[index]);
        }
        return state;
      };
      await assertRemaining(["0", "0"], ["3.5", "7.25"]);
      const partial = {
        poId: multi.id,
        supplierReference: "synthetic-pier-3",
        lines: [
          { poLineId: multi.lines[0].id, locationId: b.source.id, quantity: "0.75", cost: "0.2" },
          { poLineId: multi.lines[1].id, locationId: b.source.id, quantity: "2.5", cost: "1.2" },
        ],
      };
      const partialKey = randomUUID();
      const posted = await h.command("receipt.create", partial, { commandId: partialKey });
      const assertReceipt = (state, receipt, quantities, costs, totals) => {
        const retained = state.receipts.find(row => row.id === receipt.id);
        assert.equal(retained.poId, multi.id);
        assert.equal(retained.supplierReference, receipt.supplierReference);
        assert.equal(retained.status, "posted");
        assert.equal(retained.lines.length, 2);
        for (const [index, item] of [first, second].entries()) {
          const line = retained.lines.find(row => row.poLineId === multi.lines[index].id);
          assert.equal(line.itemId, item.id);
          assert.equal(line.locationId, b.source.id);
          assert.equal(line.quantity, quantities[index]);
          assert.equal(line.cost, costs[index]);
          assert.equal(line.costTotal, totals[index]);
          assert.equal(line.costTotalScale, 12);
          const movements = state.movements.filter(row => row.documentId === receipt.id && row.itemId === item.id);
          assert.equal(movements.length, 1);
          assert.equal(movements[0].id, line.movementId);
          assert.equal(movements[0].quantity, parse(quantities[index]).toString());
        }
      };
      assertReceipt(await assertRemaining(["0.75", "2.5"], ["2.75", "4.75"]), posted,
        ["0.75", "2.5"], ["0.2", "1.2"], ["0.150000000000", "3.000000000000"]);
      const beforeReplay = await businessState();
      assert.equal(beforeReplay.commands.filter(row => row.id === partialKey).length, 1);
      assert.deepEqual(await h.command("receipt.create", partial, { commandId: partialKey }), posted);
      assert.deepEqual(await businessState(), beforeReplay, "replay adds no receipt, stock movement or successful command result");

      const next = await h.command("receipt.create", {
        ...partial,
        supplierReference: "synthetic-pier-4",
        lines: [
          { ...partial.lines[0], quantity: "0.5", cost: "0.3" },
          { ...partial.lines[1], quantity: "1.25", cost: "1.6" },
        ],
      });
      assertReceipt(await assertRemaining(["1.25", "3.75"], ["2.25", "3.5"]), next,
        ["0.5", "1.25"], ["0.3", "1.6"], ["0.150000000000", "2.000000000000"]);
      const beforeExcess = await businessState();
      const beforeExcessView = await h.state();
      const excessKey = randomUUID();
      await h.command("receipt.create", {
        ...partial,
        supplierReference: "synthetic-pier-5",
        lines: [
          { ...partial.lines[0], quantity: "0.25" },
          { ...partial.lines[1], quantity: "3.75" },
        ],
      }, { commandId: excessKey, error: "RECEIPT_LIMIT" });
      const afterExcess = await businessState();
      assert.deepEqual(afterExcess, beforeExcess, "valid first line and excessive second line post no business effects");
      assert.ok(!afterExcess.commands.some(row => row.id === excessKey));
      const afterExcessView = await assertRemaining(["1.25", "3.75"], ["2.25", "3.5"]);
      for (const key of ["positions", "companyStocks", "warehouseStocks", "movements", "reservations", "receipts", "purchaseOrders", "commands"])
        assert.deepEqual(afterExcessView[key], beforeExcessView[key], key);
      }
    },
  );
  await t.test(
    "07 receipt reversal preserves original evidence and guards reservations",
    async () => {
      const safe = await receive(h, b, po, "0.2");
      await h.command("receipt.reverse", {
        receiptId: safe.id,
        reason: "Duplicate physical receipt, corrected",
      });
      await h.command(
        "receipt.reverse",
        { receiptId: receipt.id, reason: "Cannot remove reserved goods" },
        { error: "DEPENDENCY" },
      );
      await h.invariant();
    },
  );
  await t.test(
    "08 transfer conserves stock and transit cannot be sold",
    async () => {
      await receive(h, b, po, "2");
      const transfer = await h.command("transfer.send", {
        itemId: b.item.id,
        fromLocationId: b.source.id,
        toLocationId: b.destination.id,
        transitLocationId: b.transit.id,
        quantity: "0.5",
        reason: "Move to South",
      });
      assert.equal(
        (await h.state()).positions.find((p) => p.locationId === b.transit.id)
          .available,
        "0",
      );
      const receiptKey = randomUUID();
      const partial = { transferId: transfer.id, version: transfer.version, quantity: "0.2" };
      const arrived = await h.command("transfer.receive", partial, { commandId: receiptKey });
      assert.equal(arrived.received, "0.2");
      assert.equal(arrived.status, "transit");
      assert.deepEqual(await h.command("transfer.receive", partial, { commandId: receiptKey }), arrived);
      const midway = await h.invariant();
      assert.equal(midway.positions.find(p => p.locationId === b.transit.id).quantity, "0.3");
      assert.equal(midway.positions.find(p => p.locationId === b.destination.id).quantity, "0.2");
      const beforeDenied = midway.movements;
      await h.command("transfer.receive", partial, { error: "STALE" });
      await h.command("transfer.receive", { ...partial, version: arrived.version, quantity: "0.4" }, { error: "TRANSFER_QUANTITY" });
      assert.deepEqual((await h.state()).movements, beforeDenied);
      await h.command("transfer.receive", { transferId: transfer.id });
      await h.command("transfer.receive", { transferId: transfer.id }, { error: "TRANSFER_STATE" });

      const transferItem = await h.command("item.save", {
        sku: "synthetic-pier-8", name: "Isolated in-transit stock", unit: "each", packSize: "1",
      });
      const transferBasics = { ...b, item: transferItem };
      const transferPo = await buy(h, transferBasics, "5");
      await receive(h, transferBasics, transferPo, "5");
      const transferEffects = async () => {
        const state = await h.state();
        const response = await h.request("/api/pier/export");
        assert.equal(response.status, 200);
        const exported = await response.json();
        for (const field of ["movements", "reservations", "shipments", "transfers"])
          assert.deepEqual(exported[field], state[field]);
        return { version: state.version, positions: state.positions, movements: exported.movements,
          reservations: exported.reservations, shipments: exported.shipments, transfers: exported.transfers,
          orders: state.orders, exportedOrders: exported.orders, commands: exported.commands };
      };
      const conserved = (state, sourceQuantity, transitQuantity, destinationQuantity) => {
        const stock = state.movements.filter((m) => m.itemId === transferItem.id);
        let total = 0n;
        for (const [locationId, status, expected] of [[b.source.id, "sellable", sourceQuantity],
          [b.transit.id, "transit", transitQuantity], [b.destination.id, "sellable", destinationQuantity]]) {
          const sum = stock.filter((m) => m.locationId === locationId && m.status === status)
            .reduce((n, m) => n + BigInt(m.quantity), 0n);
          assert.equal(sum, parse(expected));
          const position = state.positions.find((p) => p.itemId === transferItem.id && p.locationId === locationId && p.status === status);
          assert.equal(position?.quantity ?? "0", expected);
          if (status === "transit") assert.equal(position?.available ?? "0", "0");
          total += sum;
        }
        assert.equal(total, parse("5"));
        assert.equal(stock.reduce((n, m) => n + BigInt(m.quantity), 0n), parse("5"));
      };
      conserved(await transferEffects(), "5", "0", "0");
      const isolatedTransfer = await h.command("transfer.send", {
        itemId: transferItem.id, fromLocationId: b.source.id, toLocationId: b.destination.id,
        transitLocationId: b.transit.id, quantity: "5", reason: "Move the only stock through transit",
      });
      conserved(await transferEffects(), "0", "5", "0");
      const transitDemand = await h.command("order.create", {
        customerId: b.customer.id, warehouse: "North", promiseDate: "2026-11-02",
        lines: [{ itemId: transferItem.id, quantity: "2" }],
      });
      const beforeTransitRefusal = await transferEffects();
      const waitingLine = beforeTransitRefusal.orders.find((o) => o.id === transitDemand.id).lines[0];
      assert.equal(waitingLine.reserved, "0");
      assert.equal(waitingLine.backorder, "2");
      assert.deepEqual(beforeTransitRefusal.reservations.filter((r) => r.itemId === transferItem.id), []);
      await h.command("dispatch.create", {
        orderId: transitDemand.id, shipmentReference: "synthetic-pier-8-transit-sale",
        lines: [{ orderLineId: waitingLine.id, quantity: "1" }],
      }, { error: "RESERVATION" });
      assert.deepEqual(await transferEffects(), beforeTransitRefusal);
      const isolatedReceiptKey = randomUUID();
      const isolatedPartial = { transferId: isolatedTransfer.id, version: isolatedTransfer.version, quantity: "2" };
      const isolatedArrival = await h.command("transfer.receive", isolatedPartial, { commandId: isolatedReceiptKey });
      const afterPartial = await transferEffects();
      conserved(afterPartial, "0", "3", "2");
      assert.equal(afterPartial.transfers.find((t) => t.id === isolatedTransfer.id).received, "2");
      assert.deepEqual(await h.command("transfer.receive", isolatedPartial, { commandId: isolatedReceiptKey }), isolatedArrival);
      assert.deepEqual(await transferEffects(), afterPartial);
      const completeKey = randomUUID();
      const completePayload = { transferId: isolatedTransfer.id, version: isolatedArrival.version, quantity: "3" };
      const completeArrival = await h.command("transfer.receive", completePayload, { commandId: completeKey });
      const afterComplete = await transferEffects();
      conserved(afterComplete, "0", "0", "5");
      assert.equal(completeArrival.status, "received");
      assert.equal(afterComplete.transfers.find((t) => t.id === isolatedTransfer.id).received, "5");
      assert.deepEqual(await h.command("transfer.receive", completePayload, { commandId: completeKey }), completeArrival);
      assert.deepEqual(await transferEffects(), afterComplete);
      await h.invariant();
    },
  );
  await t.test(
    "09 partial dispatch consumes only owned reservations and retries once",
    async () => {
      const key = randomUUID(),
        payload = {
          orderId: order.id,
          shipmentReference: "SHIP-1",
          lines: [{ orderLineId: order.lines[0].id, quantity: "0.4" }],
        };
      shipment = await h.command("dispatch.create", payload, {
        commandId: key,
      });
      assert.deepEqual(
        await h.command("dispatch.create", payload, { commandId: key }),
        shipment,
      );
      assert.ok(shipment.lines[0].reservations[0].reservationId);
      await h.command(
        "dispatch.create",
        {
          ...payload,
          lines: [{ orderLineId: order.lines[0].id, quantity: "10" }],
        },
        { error: "RESERVATION" },
      );
      await h.command(
        "receipt.reverse",
        { receiptId: receipt.id, reason: "Would invalidate dispatch" },
        { error: "DEPENDENCY" },
      );

      const dispatchItem = await h.command("item.save", {
        sku: "synthetic-pier-9", name: "Isolated dispatch stock", unit: "each", packSize: "0.25",
      });
      const dispatchBasics = { ...b, item: dispatchItem };
      const dispatchPo = await buy(h, dispatchBasics, "5.5");
      await receive(h, dispatchBasics, dispatchPo, "5.5");
      const owningOrder = await h.command("order.create", {
        customerId: b.customer.id, warehouse: "North", promiseDate: "2026-11-02",
        lines: [{ itemId: dispatchItem.id, quantity: "8" }],
      });
      const waitingOrder = await h.command("order.create", {
        customerId: b.customer.id, warehouse: "North", promiseDate: "2026-11-02",
        lines: [{ itemId: dispatchItem.id, quantity: "3" }],
      });
      const dispatchEffects = async () => {
        const state = await h.state();
        const response = await h.request("/api/pier/export");
        assert.equal(response.status, 200);
        const exported = await response.json();
        for (const field of ["movements", "reservations", "shipments"])
          assert.deepEqual(exported[field], state[field], `business export retains exact ${field}`);
        return { version: state.version, positions: state.positions, movements: state.movements,
          orders: state.orders, reservations: state.reservations, shipments: state.shipments,
          exportedOrders: exported.orders, commands: exported.commands };
      };
      const beforeForeign = await dispatchEffects();
      const owned = beforeForeign.reservations.filter((r) => r.itemId === dispatchItem.id);
      assert.equal(owned.length, 1);
      assert.equal(owned[0].orderId, owningOrder.id);
      assert.equal(owned[0].orderLineId, owningOrder.lines[0].id);
      assert.equal(owned[0].locationId, b.source.id);
      assert.equal(BigInt(owned[0].quantity), parse("5.5"));
      assert.equal(owningOrder.lines[0].reserved, "5.5");
      assert.equal(owningOrder.lines[0].backorder, "2.5");
      assert.equal(waitingOrder.lines[0].reserved, "0");
      assert.equal(waitingOrder.lines[0].backorder, "3");
      const foreignDispatch = {
        orderId: waitingOrder.id, shipmentReference: "synthetic-pier-9-foreign",
        lines: [{ orderLineId: waitingOrder.lines[0].id, quantity: "1" }],
      };
      await h.command("dispatch.create", foreignDispatch, { error: "RESERVATION" });
      assert.deepEqual(await dispatchEffects(), beforeForeign);
      const beforeWrongLine = await dispatchEffects();
      await h.command("dispatch.create", {
        ...foreignDispatch, lines: [{ orderLineId: owningOrder.lines[0].id, quantity: "1" }],
      }, { error: "LINE" });
      assert.deepEqual(await dispatchEffects(), beforeWrongLine);

      const dispatchKey = randomUUID();
      const partialDispatch = {
        orderId: owningOrder.id, shipmentReference: "synthetic-pier-9-partial",
        lines: [{ orderLineId: owningOrder.lines[0].id, quantity: "2.25" }],
      };
      const postedShipment = await h.command("dispatch.create", partialDispatch, { commandId: dispatchKey });
      const afterDispatch = await dispatchEffects();
      const remainingOrder = afterDispatch.orders.find((o) => o.id === owningOrder.id);
      const remaining = remainingOrder.lines[0];
      assert.equal(remaining.quantity, "8");
      assert.equal(remaining.dispatched, "2.25");
      assert.equal(remaining.cancelled, "0");
      assert.equal(remaining.reserved, "3.25");
      assert.equal(remaining.backorder, "2.5");
      const exportedLine = afterDispatch.exportedOrders.find((o) => o.id === owningOrder.id).lines[0];
      assert.equal(exportedLine.id, remaining.id);
      assert.equal(exportedLine.quantity, "8");
      assert.equal(exportedLine.dispatched, "2.25");
      assert.equal(exportedLine.cancelled, "0");
      assert.equal(parse(remaining.quantity) - parse(remaining.dispatched) - parse(remaining.cancelled), parse("5.75"));
      assert.equal(parse(remaining.reserved) + parse(remaining.backorder), parse("5.75"));
      assert.equal(remainingOrder.version, owningOrder.version + 1);
      assert.deepEqual(afterDispatch.orders.find((o) => o.id === waitingOrder.id),
        beforeForeign.orders.find((o) => o.id === waitingOrder.id));
      const remainingReservations = afterDispatch.reservations.filter((r) => r.itemId === dispatchItem.id);
      assert.deepEqual(remainingReservations, [{ ...owned[0], quantity: parse("3.25").toString() }]);
      const position = afterDispatch.positions.find((p) => p.itemId === dispatchItem.id && p.locationId === b.source.id && p.status === "sellable");
      assert.equal(position.quantity, "3.25");
      assert.equal(position.reserved, "3.25");
      assert.equal(position.available, "0");
      assert.equal(afterDispatch.movements.filter((m) => m.itemId === dispatchItem.id)
        .reduce((sum, m) => sum + BigInt(m.quantity), 0n), parse("3.25"));
      const retainedShipment = afterDispatch.shipments.find((s) => s.id === postedShipment.id);
      assert.deepEqual(retainedShipment, postedShipment);
      assert.equal(retainedShipment.orderId, owningOrder.id);
      assert.equal(retainedShipment.warehouse, "North");
      assert.equal(retainedShipment.lines.length, 1);
      assert.equal(retainedShipment.lines[0].orderLineId, remaining.id);
      assert.equal(retainedShipment.lines[0].itemId, dispatchItem.id);
      assert.equal(retainedShipment.lines[0].quantity, "2.25");
      const links = retainedShipment.lines[0].reservations;
      assert.equal(links.length, 1);
      assert.equal(links[0].reservationId, owned[0].id);
      assert.equal(links[0].locationId, owned[0].locationId);
      assert.equal(links[0].quantity, "2.25");
      const dispatchMovements = afterDispatch.movements.filter((m) => m.documentId === postedShipment.id);
      assert.equal(dispatchMovements.length, 1);
      assert.equal(dispatchMovements[0].id, links[0].movementId);
      assert.equal(dispatchMovements[0].commandId, dispatchKey);
      assert.equal(dispatchMovements[0].itemId, dispatchItem.id);
      assert.equal(dispatchMovements[0].locationId, owned[0].locationId);
      assert.equal(dispatchMovements[0].status, "sellable");
      assert.equal(BigInt(dispatchMovements[0].quantity), -parse("2.25"));
      assert.equal(BigInt(owned[0].quantity) - BigInt(remainingReservations[0].quantity), parse("2.25"));
      assert.equal(afterDispatch.version, beforeForeign.version + 1);
      assert.equal(afterDispatch.commands.length, beforeForeign.commands.length + 1);
      assert.deepEqual(afterDispatch.commands.find((c) => c.id === dispatchKey).result.result, postedShipment);
      assert.deepEqual(await h.command("dispatch.create", partialDispatch, { commandId: dispatchKey }), postedShipment);
      assert.deepEqual(await dispatchEffects(), afterDispatch);
      await h.invariant();
    },
  );
  await t.test(
    "10 cancellation preserves shipment and returns remain quarantine until review",
    async () => {
      const cancelled = await h.command("order.cancel", {
        orderId: order.id,
        reason: "Customer cancels remainder",
      });
      assert.equal(cancelled.lines[0].dispatched, "0.4");
      assert.equal(cancelled.lines[0].cancelled, "0.6");
      const cancelledState = await h.state();
      assert.deepEqual(cancelledState.shipments.find((s) => s.id === shipment.id), shipment);
      assert.deepEqual(cancelledState.reservations.filter((r) => r.orderId === order.id), []);
      returned = await h.command("return.create", {
        shipmentId: shipment.id,
        shipmentLineId: shipment.lines[0].id,
        locationId: b.source.id,
        quantity: "0.2",
        reason: "Customer return",
      });
      await h.command(
        "return.restock",
        { returnId: returned.id, version: returned.version },
        { error: "APPROVAL" },
      );
      const review = { returnId: returned.id, version: returned.version, quantity: "0.1" };
      await h.command("return.approve", review);
      const beforeMismatch = (await h.state()).movements;
      await h.command("return.restock", { ...review, quantity: "0.2" }, { error: "RETURN_QUANTITY" });
      await h.command("return.restock", { returnId: returned.id, version: returned.version }, { error: "RETURN_QUANTITY" });
      assert.deepEqual((await h.state()).movements, beforeMismatch);
      const restockKey = randomUUID();
      const partial = await h.command("return.restock", review, { commandId: restockKey });
      assert.equal(partial.restocked, "0.1");
      assert.equal(partial.status, "quarantine");
      assert.deepEqual(await h.command("return.restock", review, { commandId: restockKey }), partial);
      const beforeDenied = (await h.state()).movements;
      await h.command("return.restock", { returnId: returned.id, version: partial.version }, { error: "APPROVAL" });
      await h.command("return.approve", { returnId: returned.id, version: partial.version, quantity: "0.2" }, { error: "RETURN_QUANTITY" });
      assert.deepEqual((await h.state()).movements, beforeDenied);
      await h.command("return.approve", { returnId: returned.id, version: partial.version });
      const complete = await h.command("return.restock", { returnId: returned.id, version: partial.version });
      assert.equal(complete.restocked, returned.quantity);
      assert.equal(complete.status, "restocked");
      await h.command(
        "return.create",
        {
          shipmentId: shipment.id,
          shipmentLineId: shipment.lines[0].id,
          locationId: b.source.id,
          quantity: "0.3",
          reason: "Too much",
        },
        { error: "RETURN_LIMIT" },
      );

      // No other SKU or leftover sellable stock can satisfy this demand.
      const isolatedItem = await h.command("item.save", {
        sku: "synthetic-pier-10", name: "Quarantine isolation", unit: "each", packSize: "0.1",
      });
      const isolated = { ...b, item: isolatedItem };
      const isolatedPo = await buy(h, isolated, "0.3");
      await receive(h, isolated, isolatedPo, "0.3");
      const originalOrder = await h.command("order.create", {
        customerId: b.customer.id, lines: [{ itemId: isolatedItem.id, quantity: "0.3" }],
      });
      const originalShipment = await h.command("dispatch.create", {
        orderId: originalOrder.id, shipmentReference: "synthetic-pier-10-dispatch",
        lines: [{ orderLineId: originalOrder.lines[0].id, quantity: "0.3" }],
      });
      const quarantined = await h.command("return.create", {
        shipmentId: originalShipment.id, shipmentLineId: originalShipment.lines[0].id,
        locationId: b.source.id, quantity: "0.3", reason: "Inspect returned units before release",
      });
      assert.equal(quarantined.shipmentId, originalShipment.id);
      assert.equal(quarantined.shipmentLineId, originalShipment.lines[0].id);
      const stock = (s, sellable, quarantine, reserved) => {
        const movements = s.movements.filter((m) => m.itemId === isolatedItem.id);
        const reservations = s.reservations.filter((r) => r.itemId === isolatedItem.id);
        for (const [status, quantity] of [["sellable", sellable], ["quarantine", quarantine]]) {
          const sum = movements.filter((m) => m.status === status).reduce((n, m) => n + BigInt(m.quantity), 0n);
          assert.equal(sum, parse(quantity), status);
          const positions = s.positions.filter((p) => p.itemId === isolatedItem.id && p.status === status);
          assert.equal(positions.reduce((n, p) => n + parse(p.quantity), 0n), sum);
          assert.equal(positions.reduce((n, p) => n + parse(p.available), 0n), status === "sellable" ? sum - parse(reserved) : 0n);
        }
        assert.equal(reservations.reduce((n, r) => n + BigInt(r.quantity), 0n), parse(reserved));
      };
      const business = (s) => ({
        positions: s.positions, movements: s.movements, reservations: s.reservations,
        shipments: s.shipments, orders: s.orders, returns: s.returns, commands: s.commands,
      });
      stock(await h.state(), "0", "0.3", "0");
      const demand = await h.command("order.create", {
        customerId: b.customer.id, lines: [{ itemId: isolatedItem.id, quantity: "0.3" }],
      });
      assert.equal(demand.lines[0].reserved, "0");
      assert.equal(demand.lines[0].backorder, "0.3");
      stock(await h.state(), "0", "0.3", "0");
      const dispatch = {
        orderId: demand.id, shipmentReference: "synthetic-pier-10-new-demand",
        lines: [{ orderLineId: demand.lines[0].id, quantity: "0.1" }],
      };
      const beforeDispatch = business(await h.state());
      await h.command("dispatch.create", dispatch, { error: "RESERVATION" });
      assert.deepEqual(business(await h.state()), beforeDispatch);

      const exactReview = { returnId: quarantined.id, version: quarantined.version, quantity: "0.1" };
      await h.command("return.approve", exactReview);
      const approvedOnly = await h.command("order.reserve", { orderId: demand.id });
      assert.equal(approvedOnly.lines[0].reserved, "0");
      assert.equal(approvedOnly.lines[0].backorder, "0.3");
      stock(await h.state(), "0", "0.3", "0");
      const released = await h.command("return.restock", exactReview);
      assert.equal(released.status, "quarantine");
      assert.equal(released.restocked, "0.1");
      assert.equal(released.restockReviews[0].quantity, "0.1");
      assert.equal(released.restockReviews[0].actorId, released.restockReviews[0].postedBy);
      stock(await h.state(), "0.1", "0.2", "0");
      const allocated = await h.command("order.reserve", { orderId: demand.id });
      assert.equal(allocated.lines[0].reserved, "0.1");
      assert.equal(allocated.lines[0].backorder, "0.2");
      stock(await h.state(), "0.1", "0.2", "0.1");
      const beforeExcessDispatch = business(await h.state());
      await h.command("dispatch.create", {
        ...dispatch, lines: [{ orderLineId: demand.lines[0].id, quantity: "0.2" }],
      }, { error: "RESERVATION" });
      assert.deepEqual(business(await h.state()), beforeExcessDispatch);
      const allowedShipment = await h.command("dispatch.create", dispatch);
      assert.equal(allowedShipment.lines[0].quantity, "0.1");
      stock(await h.state(), "0", "0.2", "0");
      const stillShort = await h.command("order.reserve", { orderId: demand.id });
      assert.equal(stillShort.lines[0].reserved, "0");
      assert.equal(stillShort.lines[0].backorder, "0.2");
      const finalState = await h.state();
      assert.deepEqual(finalState.shipments.find((s) => s.id === originalShipment.id), originalShipment);
      assert.deepEqual(finalState.returns.find((r) => r.id === quarantined.id), released);
      assert.equal(finalState.movements.filter((m) => m.itemId === isolatedItem.id && m.status === "quarantine").every((m) => m.documentId === quarantined.id), true);
      await h.invariant();
    },
  );
  await t.test(
    "11 count frontier prevents overwriting intervening movement",
    async () => {
      const countEffects = async () => {
        const state = await h.invariant();
        const response = await h.request("/api/pier/export");
        assert.equal(response.status, 200);
        const exported = await response.json();
        return {
          version: state.version,
          positions: state.positions,
          movements: state.movements,
          reservations: state.reservations,
          counts: state.counts,
          commands: exported.commands,
        };
      };
      let count = await h.command("count.capture", {
        locationId: b.destination.id,
      });
      count = await h.command("count.record", {
        countId: count.id,
        version: count.version,
        lines: count.lines.map((l) => ({ ...l, quantity: "0.4" })),
        reason: "Physical shelf count",
      });
      await h.command("count.approve", {
        countId: count.id,
        version: count.version,
      });
      let stale = await h.command("count.capture", { locationId: b.source.id });
      stale = await h.command("count.record", {
        countId: stale.id,
        version: stale.version,
        lines: stale.lines,
        reason: "Physical count",
      });
      await receive(h, b, po, "0.1");
      const beforeRefusal = await countEffects();
      const staleReview = beforeRefusal.counts.find((count) => count.id === stale.id);
      assert.equal(staleReview.status, "review");
      assert.equal(staleReview.approval, undefined);
      assert.equal(staleReview.stale, true);
      await h.command(
        "count.approve",
        { countId: stale.id, version: stale.version },
        { error: "COUNT_FRONTIER" },
      );
      assert.deepEqual(await countEffects(), beforeRefusal,
        "stale approval changes no stock, movements, reservations, count review or successful command results");
      let revision = await h.command("import.stage", {
        namespace: "opening",
        sourceVersion: "corrected-opening",
        exportedAt: "2026-10-13T00:00:00Z",
        filters: "corrected row",
        cutoffTimezone: "Australia/Brisbane",
        currency: "USD",
        mappingRevision: "1",
        files: [
          {
            name: "positions.csv",
            kind: "positions",
            csv: "key,itemKey,locationKey,status,quantity,unit,cost\nopening1,bolt2,bin2,sellable,0.5,each,0.2\n",
          },
        ],
      });
      revision = await h.command("import.revise", {
        batchId: revision.id,
        version: revision.version,
        decisions: [{ kind: "positions", key: "opening1", action: "replace" }],
        reason: "Correct source opening row",
      });
      for (const stage of ["mapped", "reconciled", "shadow", "frozen"])
        revision = await h.command("import.review", {
          batchId: revision.id,
          version: revision.version,
          stage,
          reason: "Review corrected opening row",
        });
      revision = await h.command("import.commit", {
        batchId: revision.id,
        version: revision.version,
      });
      const native = await h.state();
      const imported = {
        ...b,
        item: native.items.find((item) => item.sku === "NUT"),
        source: native.locations.find((location) => location.name === "C1"),
      };
      let aba = await h.command("count.capture", {
        locationId: imported.source.id,
      });
      aba = await h.command("count.record", {
        countId: aba.id,
        version: aba.version,
        lines: aba.lines,
        reason: "Physical capture before revision undo",
      });
      await h.command("import.undo", {
        batchId: revision.id,
        version: revision.version,
        reason: "Restore prior source opening count",
      });
      const freshPO = await buy(h, imported, "1");
      await receive(h, imported, freshPO, "0.1");
      const intervened = await h.state();
      assert.equal(
        intervened.movements.filter(
          (movement) => movement.locationId === imported.source.id,
        ).length,
        aba.frontierCount,
      );
      assert.equal(
        intervened.counts.find((count) => count.id === aba.id).stale,
        true,
      );
      const beforeReplacedFrontier = await countEffects();
      const rejected = await h.command(
        "count.approve",
        { countId: aba.id, version: aba.version },
        { error: "COUNT_FRONTIER" },
      );
      assert.deepEqual(await countEffects(), beforeReplacedFrontier,
        "a replaced movement frontier also refuses without business effects");
      assert.equal(rejected.error.details.removedMovementIds.length, 1);
      assert.equal(
        intervened.positions.find(
          (position) => position.itemId === imported.item.id,
        ).quantity,
        "0.4",
      );
      let correction = await h.command("count.capture", {
        locationId: b.source.id,
      });
      correction = await h.command("count.record", {
        countId: correction.id,
        version: correction.version,
        lines: correction.lines.map((line) => {
          if (line.itemId !== b.item.id || line.status !== "sellable")
            return line;
          const quantity = parse(line.quantity) + 100000n;
          return {
            ...line,
            quantity: `${quantity / 1000000n}.${(quantity % 1000000n).toString().padStart(6, "0")}`,
          };
        }),
        reason:
          "Physical count confirms one additional tenth after downstream work",
      });
      const corrected = await h.command("receipt.correct", {
        receiptId: receipt.id,
        countId: correction.id,
        version: correction.version,
        reason: "Reconcile receipt using the current physical count",
      });
      assert.equal(corrected.status, "posted");
      const evidence = await h.state();
      const adjustment = evidence.movements.find(
        (movement) => movement.documentId === correction.id,
      );
      assert.equal(adjustment.quantity, "100000");
      assert.equal(adjustment.reversalId, receipt.lines[0].movementId);
      assert.ok(
        evidence.receipts
          .find((r) => r.id === receipt.id)
          .corrections.some((c) => c.countId === correction.id),
      );
      await h.invariant();
    },
  );
  await t.test(
    "12 investigation export preserves every ledger and review link",
    async () => {
      const state = await h.invariant(),
        exported = await (await h.request("/api/pier/export")).json();
      assert.deepEqual(exported.movements, state.movements);
      assert.deepEqual(exported.reservations, state.reservations);
      assert.ok(exported.imports[0].source.artifacts[0].original.base64);
      assert.ok(exported.purchaseOrders[0].approval.actorId);
      assert.ok(exported.movements.some((m) => m.reversalId));
      const used = await h.command("item.save", {
        ...b.item,
        version: b.item.version,
        archived: true,
      });
      assert.equal(used.archived, true);
      const archived = await h.state(), archivedExport = await exportedHistory(h);
      assert.deepEqual(archived.items.find((item) => item.id === used.id), { ...b.item, version: b.item.version + 1, archived: true });
      for (const key of ["locations", "positions", "movements", "reservations", "supplierItems", "purchaseOrders", "receipts", "orders", "shipments", "returns", "transfers", "counts"]) {
        assert.deepEqual(archived[key], state[key], `archiving retains ${key}`);
        assert.deepEqual(archivedExport[key], exported[key], `business export retains ${key}`);
      }
      const originalReceipt = archivedExport.receipts.find((row) => row.id === receipt.id);
      assert.equal(originalReceipt.poId, po.id);
      assert.equal(originalReceipt.lines[0].poLineId, po.lines[0].id);
      assert.equal(originalReceipt.lines[0].quantity, "1.25");
      assert.equal(originalReceipt.lines[0].cost, "0.25");
      assert.equal(originalReceipt.lines[0].costTotal, "0.312500000000");
      const originalMovement = archivedExport.movements.find((row) => row.id === receipt.lines[0].movementId);
      assert.equal(originalMovement.itemId, b.item.id);
      assert.equal(originalMovement.locationId, b.source.id);
      assert.equal(originalMovement.documentId, receipt.id);
      assert.equal(originalMovement.quantity, "1250000");
      assert.equal(archivedExport.shipments.find((row) => row.id === shipment.id).orderId, order.id);
      assert.equal(archivedExport.orders.find((row) => row.id === order.id).lines[0].itemId, b.item.id);
      for (const command of exported.commands)
        assert.deepEqual(archivedExport.commands.find((saved) => saved.id === command.id), command);
      const beforeRefusal = history(archived), beforeRefusalExport = archivedExport;
      await h.command(
        "order.create",
        {
          customerId: b.customer.id,
          lines: [{ itemId: b.item.id, quantity: "1" }],
        },
        { error: "ARCHIVED" },
      );
      assert.deepEqual(history(await h.state()), beforeRefusal);
      assert.deepEqual(await exportedHistory(h), beforeRefusalExport);
      await h.invariant();
    },
  );
  await t.test(
    "authorization fails before stock or command writes",
    async () => {
      const before = await h.state();
      const response = await h.request("/api/pier/commands", {
        method: "POST",
        as: "",
        body: {
          commandId: randomUUID(),
          type: "order.cancel",
          payload: { orderId: order.id, reason: "Unauthorized" },
        },
      });
      assert.equal(response.status, 401);
      assert.equal((await h.state()).version, before.version);
      await h.request("/auth/signout", { method: "POST", body: {} });
      assert.equal((await h.request("/api/pier/state")).status, 401);
    },
  );
});

test('owners value stocktake gains before approval and later shipments consume the reviewed cost', async t => {
  const h = await installation(); t.after(() => h.close());
  const { item, source, customer } = await basics(h);
  const { actor } = await h.state();
  let take = await h.command('stocktake.start', { warehouse: source.warehouse, frozen: true, quantityThreshold: '5', valueThreshold: '6.19', reason: 'Year-end found stock' });
  const current = () => ({ stocktakeId: take.id, version: take.version });
  take = await h.command('stocktake.zone', { ...current(), zone: 'Unzoned', uncounted: 'unchanged', assignedTo: actor.id });
  const record = quantity => h.command('stocktake.record', { ...current(), locationId: source.id, binCode: source.name, lines: [{ itemCode: item.barcode, status: 'sellable', quantity }], reason: 'Physical shelf count' });
  const cost = () => ({ ...current(), locationId: source.id, itemId: item.id, status: 'sellable', unitCost: '2.475', reference: 'Reviewed supplier invoice G-1' });
  await h.command('stocktake.valueGain', cost(), { error: 'COUNT_GAIN' });
  take = await record('2.5');
  assert.equal(take.preview[0].valueCents, null);
  assert.equal(take.preview[0].recountRequired, true);

  const entered = await fetch(`${h.origin}/auth/dev/enter?as=member`, { redirect: 'manual', headers: { 'x-rer-dev-key': h.devKey } });
  assert.equal(entered.status, 303);
  const as = entered.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const member = await (await h.request('/auth/session', { as })).json();
  await h.command('role.set', { operatorId: member.operator.id, role: 'warehouse' });
  await h.command('stocktake.valueGain', cost(), { as, error: 'FORBIDDEN' });
  await h.command('stocktake.valueGain', { ...cost(), stocktakeId: randomUUID() }, { as, error: 'FORBIDDEN' });
  await h.command('stocktake.valueGain', { ...cost(), itemId: [item.id] }, { error: 'COUNT_GAIN' });
  await h.command('stocktake.valueGain', { ...cost(), unitCost: '-1' }, { error: 'DECIMAL' });
  await h.command('stocktake.valueGain', { ...cost(), reference: ' ' }, { error: 'INPUT' });
  take = await h.command('stocktake.valueGain', { ...cost(), unitCost: '3.5' });
  await h.command('stocktake.approve', current(), { error: 'COUNT_RECOUNT' });
  take = await record('2.5');
  assert.equal(take.preview[0].valueCents, '875');
  assert.equal(take.preview[0].recountRequired, false, 'a matching recount retains the documented cost');
  take = await record('3');
  assert.equal(take.preview[0].valueCents, null, 'a changed physical quantity invalidates the earlier cost review');
  take = await record('2.5');
  assert.equal(take.preview[0].gainCost, undefined);
  const beforeCost = current();
  take = await h.command('stocktake.valueGain', cost());
  await h.command('stocktake.approve', beforeCost, { error: 'STALE' });

  const state = await h.state();
  const [preview] = state.stocktakes.find(row => row.id === take.id).preview;
  assert.equal(preview.delta, '2.5');
  assert.equal(preview.gainCost.unitCost, '2.475');
  assert.equal(preview.gainCost.currency, 'USD');
  assert.equal(preview.gainCost.reference, 'Reviewed supplier invoice G-1');
  assert.equal(preview.gainCost.reviewedBy, actor.id);
  assert.equal(preview.valueCents, '619');
  assert.equal(preview.recountRequired, false, 'equality with the USD threshold is within review limits');
  assert.equal(state.movements.length, 0, 'review alone does not post stock');

  const approval = current(), commandId = randomUUID();
  const approved = await h.command('stocktake.approve', approval, { commandId });
  assert.deepEqual(await h.command('stocktake.approve', approval, { commandId }), approved);
  const { movements } = await h.invariant();
  assert.equal(movements.length, 1);
  const [movement] = movements;
  assert.equal(movement.documentId, take.id);
  assert.equal(movement.quantity, '2500000');
  assert.deepEqual(approved.result, [{ ...preview, movementId: movement.id }]);
  const exported = await h.request('/api/pier/export');
  assert.equal(exported.status, 200);
  assert.deepEqual((await exported.json()).stocktakes.find(row => row.id === take.id).result, approved.result);
  assert.equal((await h.request('/api/pier/export', { as })).status, 403);

  const report = async () => {
    const response = await h.request('/api/pier/reports');
    assert.equal(response.status, 200);
    return response.json();
  };
  let { valuation } = await report();
  assert.equal(valuation.total, '6.190000000000');
  assert.equal(valuation.reconciliation.adjustments, valuation.total);
  assert.equal(valuation.rows[0].layers[0].sourceId, movement.id);

  const order = await h.command('order.create', { customerId: customer.id, lines: [{ itemId: item.id, quantity: '1', price: '10' }] });
  const shipment = await h.command('dispatch.create', { orderId: order.id, shipmentReference: 'Found stock shipment', lines: [{ orderLineId: order.lines[0].id, quantity: '1' }] });
  const after = await report();
  assert.equal(after.margin.rows.find(row => row.shipmentId === shipment.id).cost, '2.480000000000');
  assert.equal(after.valuation.total, '3.710000000000');
  assert.equal(after.valuation.reconciliation.difference, '0.000000000000');

  const snapshot = await (await h.request('/api/pier/native-export')).json();
  assert.match(snapshot.filters, /CSV positions carry zero cost.*omit receipt and stocktake valuation history/);
  const target = await installation(); t.after(() => target.close());
  await target.command('stocktake.valueGain', cost(), { error: 'NOT_FOUND' });
  let batch = await target.command('import.stage', snapshot);
  assert.deepEqual(batch.errors, []);
  assert.equal(batch.filters, snapshot.filters);
  for (const stage of ['mapped', 'reconciled', 'shadow', 'frozen']) {
    batch = await target.command('import.review', { batchId: batch.id, version: batch.version, stage, reason: 'Reconcile CSV cutover quantities and valuation omissions' });
  }
  await target.command('import.commit', { batchId: batch.id, version: batch.version });
  const targetState = await target.state();
  assert.equal(targetState.positions[0].quantity, '1.5');
  assert.deepEqual(targetState.stocktakes, []);
  const targetReports = await (await target.request('/api/pier/reports')).json();
  assert.equal(targetReports.valuation.total, '0.000000000000');
});

test('warehouse stocktakes freeze only their scope, retain blind counts and zone decisions, require recounts and reject stale live approval', async t => {
  const h = await installation(); t.after(() => h.close());
  const b = await basics(h), bins = [];
  for (let i = 0; i < 20; i++) bins.push(await h.command('location.save', { name: `synthetic-pier-${i}`, warehouse: 'Count warehouse', kind: 'bin', zone: i === 19 ? 'Keep' : 'Zero' }));
  const po = await buy(h, b, '220');
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-20', lines: [...bins, b.destination].map(bin => ({ poLineId: po.lines[0].id, locationId: bin.id, quantity: bin.id === bins[18].id ? '0.5' : '10', cost: '0.25' })) });
  let countRule = await h.command('routing.save', { source: 'manual', mode: 'fixed', shortage: 'hold', eligible: ['Count warehouse'] });
  countRule = await h.command('routing.preview', { ruleId: countRule.id, version: countRule.version });
  await h.command('routing.activate', { ruleId: countRule.id, version: countRule.version });
  const order = await h.command('order.create', { customerId: b.customer.id, warehouse: 'Count warehouse', lines: [{ itemId: b.item.id, quantity: '1' }] });
  const carrier = await h.command('carrier.save', { name: 'synthetic-pier-carrier', warehouse: 'Count warehouse', dock: 'A', cutoff: '16:00', timeZone: 'UTC' });
  const wave = await h.command('wave.release', { carrierId: carrier.id, orderIds: [order.id] });
  // Count scope also fences reservations, independently of the UI.
  let take = await h.command('stocktake.start', { warehouse: 'Count warehouse', frozen: true, quantityThreshold: '1', valueThreshold: '100', reason: 'Year-end physical stocktake' });
  assert.equal(take.bins.length, 20);
  const unchanged = await h.state();
  await h.command('pick.scan', { waveId: wave.id, lineId: wave.lines[0].id, binCode: bins.find(b => b.id === wave.lines[0].locationId).name, itemCode: b.item.barcode }, { error: 'STOCKTAKE_FROZEN' });
  await h.command('order.create', { customerId: b.customer.id, warehouse: 'Count warehouse', lines: [{ itemId: b.item.id, quantity: '1' }] }, { error: 'STOCKTAKE_FROZEN' });
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-21', lines: [{ poLineId: po.lines[0].id, locationId: bins[0].id, quantity: '1', cost: '0.25' }] }, { error: 'STOCKTAKE_FROZEN' });
  await h.command('transfer.send', { itemId: b.item.id, fromLocationId: bins[0].id, toLocationId: b.destination.id, transitLocationId: b.transit.id, quantity: '1', reason: 'Frozen refusal' }, { error: 'STOCKTAKE_FROZEN' });
  assert.equal((await h.state()).version, unchanged.version);
  await h.command('transfer.send', { itemId: b.item.id, fromLocationId: b.destination.id, toLocationId: b.source.id, transitLocationId: b.transit.id, quantity: '1', reason: 'Other warehouse continues' });
  for (const zone of ['Zero', 'Keep']) take = await h.command('stocktake.zone', { stocktakeId: take.id, version: take.version, zone, uncounted: zone === 'Zero' ? 'zero' : 'unchanged', assignedTo: unchanged.actor.id });
  const record = async (i, quantity) => take = await h.command('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: bins[i].id, binCode: bins[i].name, lines: [{ itemCode: b.item.barcode, status: 'sellable', quantity }], reason: 'Scanned physical count' });
  for (let i = 0; i < 18; i++) await record(i, i === 0 ? '8' : '10');
  await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version }, { error: 'COUNT_RECOUNT' });
  await record(0, '8');
  const review = (await h.state()).stocktakes.find(takeRow => takeRow.id === take.id);
  assert.equal(review.preview.find(l => l.locationId === bins[0].id).valueCents, '-50');
  assert.equal(review.preview.find(l => l.locationId === bins[18].id).quantity, '0');
  assert.equal(review.preview.find(l => l.locationId === bins[19].id).quantity, '10');
  const commandId = randomUUID();
  const approved = await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version }, { commandId });
  assert.deepEqual(await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version }, { commandId }), approved);
  assert.equal(approved.status, 'posted'); assert.equal(approved.ledgerStatus, 'not-posted');
  const state = await h.state();
  assert.equal(state.movements.filter(m => m.documentId === take.id).length, 2);
  assert.equal(state.stocktakes.find(r => r.id === take.id).result.length, 20);
  assert.equal(state.stocktakes.find(r => r.id === take.id).bins[0].history.length, 2);
  let liveLoss = await h.command('stocktake.start', { warehouse: 'Count warehouse', zones: ['Keep'], frozen: false, quantityThreshold: '100', valueThreshold: '100', reason: 'Live count of a loss' });
  const lossVersion = () => ({ stocktakeId: liveLoss.id, version: liveLoss.version });
  liveLoss = await h.command('stocktake.zone', { ...lossVersion(), zone: 'Keep', uncounted: 'unchanged', assignedTo: state.actor.id });
  const recordLoss = () => h.command('stocktake.record', { ...lossVersion(), locationId: bins[19].id, binCode: bins[19].name, lines: [{ itemCode: b.item.barcode, status: 'sellable', quantity: '10' }], reason: 'Physical recount of a loss' });
  liveLoss = await recordLoss();
  await h.command('receipt.create', { poId: po.id, supplierReference: 'Live loss receipt', lines: [{ poLineId: po.lines[0].id, locationId: bins[19].id, quantity: '1', cost: '0.25' }] });
  await h.command('stocktake.approve', lossVersion(), { error: 'COUNT_FRONTIER' });
  liveLoss = await recordLoss();
  liveLoss = await h.command('stocktake.approve', lossVersion());
  assert.equal(liveLoss.result[0].expected, '11');
  assert.equal(liveLoss.result[0].delta, '-1');
  assert.equal(liveLoss.result[0].valueCents, '-25');

  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-22', lines: [{ poLineId: po.lines[0].id, locationId: bins[0].id, quantity: '1', cost: '0.25' }] });
  take = await h.command('stocktake.start', { warehouse: 'Count warehouse', zones: ['Keep'], frozen: false, quantityThreshold: '100', valueThreshold: '100', reason: 'Live frontier count' });
  take = await h.command('stocktake.zone', { stocktakeId: take.id, version: take.version, zone: 'Keep', uncounted: 'unchanged', assignedTo: state.actor.id });
  const liveRecord = () => h.command('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: bins[19].id, binCode: bins[19].name, lines: [{ itemCode: b.item.barcode, status: 'sellable', quantity: '12' }], reason: 'Fresh physical observation' });
  const liveCost = () => h.command('stocktake.valueGain', { stocktakeId: take.id, version: take.version, locationId: bins[19].id, itemId: b.item.id, status: 'sellable', unitCost: '0.25', reference: 'Delivery invoice' });
  take = await liveRecord();
  take = await liveCost();
  assert.equal(take.preview[0].valueCents, '50');
  await h.command('receipt.create', { poId: po.id, supplierReference: 'synthetic-pier-23', lines: [{ poLineId: po.lines[0].id, locationId: bins[19].id, quantity: '1', cost: '0.25' }] });
  await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version }, { error: 'COUNT_FRONTIER' });
  take = await liveRecord();
  assert.equal(take.bins[0].history.filter(h => h.stale).length, 1);
  assert.equal(take.preview[0].valueCents, null, 'an unchanged observation at a new frontier requires a new cost review');
  take = await liveCost();
  take = await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version });
  assert.equal(take.result[0].expected, '11'); assert.equal(take.result[0].delta, '1');
  const exported = await h.request('/api/pier/export');
  assert.equal(exported.status, 200);
  assert.ok((await exported.text()).includes(take.id));

  const { traceStock } = await import('./trace-fixture.mjs');
  const traced = await traceStock(h);
  await h.command('receipt.create', { poId: traced.po.id, supplierReference: 'synthetic-pier-24', lines: [
    { poLineId: traced.po.lines[0].id, locationId: traced.source.id, quantity: '4', cost: '2', trace: [{ lot: 'synthetic-pier-25', expiry: '2027-12-31', quantity: '4' }] },
    { poLineId: traced.po.lines[1].id, locationId: traced.source.id, quantity: '1', cost: '3', trace: [{ serial: 'synthetic-pier-26', quantity: '1' }] },
  ] });
  const identities = (await h.state()).traceIdentities;
  const lot = identities.find(i => i.itemId === traced.lot.id), serial = identities.find(i => i.itemId === traced.serial.id);
  take = await h.command('stocktake.start', { warehouse: 'Trace North', frozen: true, quantityThreshold: '10', valueThreshold: '100', reason: 'Identity count' });
  take = await h.command('stocktake.zone', { stocktakeId: take.id, version: take.version, zone: 'Unzoned', uncounted: 'unchanged', assignedTo: state.actor.id });
  take = await h.command('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: traced.source.id, binCode: traced.source.name, lines: [
    { itemCode: traced.lot.barcode, identityCode: lot.code, status: 'sellable', quantity: '3' },
    { itemCode: serial.code, status: 'sellable', quantity: '0' },
  ], reason: 'Counted retained lot and absent serial' });
  take = await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version });
  const tracedState = await h.state();
  assert.equal(tracedState.tracePositions.find(p => p.identityId === lot.id).quantity, '3');
  assert.equal(tracedState.tracePositions.find(p => p.identityId === serial.id).quantity, '0');
  assert.deepEqual(take.result.map(l => l.valueCents).sort(), ['-200', '-300']);
  take = await h.command('stocktake.start', { warehouse: 'Trace North', frozen: true, quantityThreshold: '10', valueThreshold: '100', reason: 'Found a retained lot unit' });
  take = await h.command('stocktake.zone', { stocktakeId: take.id, version: take.version, zone: 'Unzoned', uncounted: 'unchanged', assignedTo: state.actor.id });
  take = await h.command('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: traced.source.id, binCode: traced.source.name, lines: [
    { itemCode: traced.lot.barcode, identityCode: lot.code, status: 'sellable', quantity: '4' },
  ], reason: 'Found another unit from the scanned lot' });
  take = await h.command('stocktake.valueGain', { stocktakeId: take.id, version: take.version, locationId: traced.source.id, itemId: traced.lot.id, identityId: lot.id, status: 'sellable', unitCost: '4.25', reference: 'Reviewed lot cost' });
  take = await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version });
  const reports = await (await h.request('/api/pier/reports')).json();
  const gainLayer = reports.valuation.rows.find(r => r.itemId === traced.lot.id).layers.find(l => l.sourceId === take.result.find(l => l.identityId === lot.id).movementId);
  assert.equal(gainLayer.traceId, lot.id);
  assert.equal(gainLayer.value, '4.250000000000');

  take = await h.command('stocktake.start', { warehouse: 'Trace North', frozen: true, quantityThreshold: '10', valueThreshold: '100', reason: 'Serial identity conflict review' });
  take = await h.command('stocktake.zone', { stocktakeId: take.id, version: take.version, zone: 'Unzoned', uncounted: 'unchanged', assignedTo: state.actor.id });
  for (const bin of [traced.source, traced.destination]) for (let attempt = 0; attempt < 2; attempt++) take = await h.command('stocktake.record', { stocktakeId: take.id, version: take.version, locationId: bin.id, binCode: bin.name, lines: [{ itemCode: serial.code, status: 'sellable', quantity: '1' }], reason: 'Repeated physical serial observation' });
  const beforeConflict = await h.state();
  await h.command('stocktake.approve', { stocktakeId: take.id, version: take.version }, { error: 'TRACE_SERIAL' });
  assert.equal((await h.state()).movements.length, beforeConflict.movements.length);
  await h.command('stocktake.cancel', { stocktakeId: take.id, version: take.version, reason: 'Resolve duplicate physical serial before posting' });

});
