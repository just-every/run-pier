import { useState } from "react";
import {
  records,
  type PierState,
  type RunCommand,
  type RecordData,
} from "../api";
import { Field, Form, Select, Table, Facts, text } from "../controls";
const choices = (values: string[]) =>
  values.map((id) => ({ id, version: 1, label: id }));
const tokens = (value: string) =>
  value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
function Priority({
  label,
  warehouses,
  value,
  onChange,
}: {
  label: string;
  warehouses: string[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      {warehouses.map((w) => (
        <label className="field" key={w}>
          <span>
            {w}
            {value.includes(w) ? ` · priority ${value.indexOf(w) + 1}` : ""}
          </span>
          <input
            aria-label={`${label} · ${w}`}
            type="checkbox"
            checked={value.includes(w)}
            onChange={(e) =>
              onChange(
                e.target.checked ? [...value, w] : value.filter((v) => v !== w),
              )
            }
          />
        </label>
      ))}
      {value.map((w, i) => (
        <button
          type="button"
          key={w}
          disabled={i === 0}
          onClick={() => {
            const next = [...value];
            [next[i - 1], next[i]] = [next[i], next[i - 1]];
            onChange(next);
          }}
        >
          Move {w} earlier
        </button>
      ))}
    </fieldset>
  );
}
export function WarehouseRouting({
  state,
  run,
  busy,
}: {
  state: PierState;
  run: RunCommand;
  busy: boolean;
}) {
  const [mode, setMode] = useState("fixed"),
    [defaults, setDefaults] = useState<string[]>([]),
    [zones, setZones] = useState([
      {
        name: "",
        zipPrefixes: "",
        states: "",
        countries: "",
        eligible: [] as string[],
      },
    ]),
    [locations, setLocations] = useState([{ key: "", warehouse: "" }]);
  const warehouses = [
    ...new Set<string>(
      records(state, "locations")
        .filter((l) => l.kind === "bin")
        .map((l) => l.warehouse),
    ),
  ];
  const sources = [
    { id: "manual", version: 1, label: "Manual orders" },
    { id: "file", version: 1, label: "Customer order files" },
    { id: "document", version: 1, label: "Reviewed document orders" },
    ...records(state, "channels").map((c) => ({
      id: `channel:${c.id}`,
      version: 1,
      label: `Channel · ${c.name}`,
    })),
    ...records(state, "ediPartners").map((c) => ({
      id: `edi:${c.id}`,
      version: 1,
      label: `EDI · ${c.name}`,
    })),
    ...records(state, "recurringOrders").map((c) => ({
      id: `recurring:${c.id}`,
      version: 1,
      label: `Recurring · ${c.name}`,
    })),
  ];
  return (
    <details className="panel">
      <summary>Warehouse routing rules</summary>
      <Form
        title="Prepare a warehouse routing rule"
        submit="Save routing draft"
        busy={busy}
        disabled={state.actor.role !== "owner"}
        note="A draft changes no current order or stock. Dry-run it, review affected orders, then activate the exact rule."
        onSubmit={(d) =>
          run("routing.save", {
            source: text(d, "source"),
            mode,
            shortage: text(d, "shortage"),
            eligible: mode === "fixed" ? [text(d, "warehouse")] : [],
            defaultEligible: defaults,
            zones: zones
              .filter((z) => z.name.trim())
              .map((z) => ({
                ...z,
                zipPrefixes: tokens(z.zipPrefixes),
                states: tokens(z.states.toUpperCase()),
                countries: tokens(z.countries.toUpperCase()),
              })),
            locationMappings: locations.filter((l) => l.key.trim()).map(l => ({ locationId: l.key.trim(), warehouse: l.warehouse })),
          })
        }
      >
        <Select label="Routing order source" name="source" rows={sources} />
        <Select
          label="Routing mode"
          name="mode"
          rows={choices(["fixed", "channel-location", "rules"])}
          value={mode}
          onChange={setMode}
        />
        <Select
          label="Shortage policy"
          name="shortage"
          rows={[
            { id: "hold", version: 1, label: "Hold at routed warehouse" },
            {
              id: "next",
              version: 1,
              label: "Next eligible warehouse with full stock",
            },
            {
              id: "split",
              version: 1,
              label: "Split by line when customer allows",
            },
          ]}
          defaultValue="hold"
        />
        {mode === "fixed" && (
          <Select
            label="Fixed routing warehouse"
            name="warehouse"
            rows={choices(warehouses)}
          />
        )}
        {mode === "rules" && (
          <>
            <Priority
              label="Default warehouse priority"
              warehouses={warehouses}
              value={defaults}
              onChange={setDefaults}
            />
            {zones.map((z, i) => (
              <fieldset key={i}>
                <legend>Destination zone {i + 1}</legend>
                {(["name", "zipPrefixes", "states", "countries"] as const).map(
                  (key) => (
                    <Field
                      key={key}
                      label={`${{ name: "Zone name", zipPrefixes: "ZIP prefixes, comma separated (900-961 allowed)", states: "US states, comma separated", countries: "Countries, comma separated" }[key]} ${i + 1}`}
                      value={z[key]}
                      required={key === "name"}
                      onChange={(value) =>
                        setZones(
                          zones.map((row, j) =>
                            i === j ? { ...row, [key]: value } : row,
                          ),
                        )
                      }
                    />
                  ),
                )}
                <Priority
                  label={`Zone ${i + 1} warehouse priority`}
                  warehouses={warehouses}
                  value={z.eligible}
                  onChange={(eligible) =>
                    setZones(
                      zones.map((row, j) =>
                        i === j ? { ...row, eligible } : row,
                      ),
                    )
                  }
                />
              </fieldset>
            ))}
            <button
              type="button"
              onClick={() =>
                setZones([
                  ...zones,
                  {
                    name: "",
                    zipPrefixes: "",
                    states: "",
                    countries: "",
                    eligible: [],
                  },
                ])
              }
            >
              Add destination zone
            </button>
          </>
        )}
        {mode === "channel-location" && (
          <>
            {locations.map((l, i) => (
              <fieldset key={i}>
                <legend>Channel location mapping {i + 1}</legend>
                <Field
                  label={`Channel location identifier ${i + 1}`}
                  value={l.key}
                  onChange={(key) =>
                    setLocations(
                      locations.map((row, j) =>
                        i === j ? { ...row, key } : row,
                      ),
                    )
                  }
                />
                <Select
                  label={`Mapped warehouse ${i + 1}`}
                  rows={choices(warehouses)}
                  value={l.warehouse}
                  onChange={(warehouse) =>
                    setLocations(
                      locations.map((row, j) =>
                        i === j ? { ...row, warehouse } : row,
                      ),
                    )
                  }
                />
              </fieldset>
            ))}
            <button
              type="button"
              onClick={() =>
                setLocations([...locations, { key: "", warehouse: "" }])
              }
            >
              Add channel location mapping
            </button>
          </>
        )}
      </Form>
      {records(state, "routingRules").map((rule) => (
        <section className="panel" key={rule.id}>
          <h2>
            {sources.find((s) => s.id === rule.source)?.label ?? rule.source} ·
            routing revision {rule.revision}
          </h2>
          <p>
            {rule.mode} · {rule.shortage} ·{" "}
            {rule.activeAt ? "Activated" : "Draft"}
          </p>
          {!rule.activeAt && (
            <div className="actions">
              <button
                disabled={busy || state.actor.role !== "owner"}
                onClick={() =>
                  run("routing.preview", {
                    ruleId: rule.id,
                    version: rule.version,
                  })
                }
              >
                Dry-run last 30 days
              </button>
              <button
                disabled={busy || state.actor.role !== "owner" || !rule.dryRun}
                onClick={() =>
                  run("routing.activate", {
                    ruleId: rule.id,
                    version: rule.version,
                  })
                }
              >
                Activate reviewed rule
              </button>
            </div>
          )}
          {rule.dryRun && (<p>Reviewed orders from {rule.dryRun.from} to {rule.dryRun.to}</p>)}
          {rule.dryRun && (
            <Table
              headings={[
                "Order",
                "Current warehouse",
                "Proposed warehouse",
                "Change",
              ]}
            >
              {rule.dryRun.orders.map((o: any) => (
                <tr key={o.orderId}>
                  <td>{o.reference}</td>
                  <td>{o.before ?? "Unassigned"}</td>
                  <td>{o.after ?? "Waiting for route"}</td>
                  <td>{o.changed ? "Warehouse changes" : "Same warehouse"}</td>
                </tr>
              ))}
            </Table>
          )}
        </section>
      ))}
    </details>
  );
}
export function OrderRouting({
  state,
  order,
  run,
  busy,
}: {
  state: PierState;
  order: RecordData;
  run: RunCommand;
  busy: boolean;
}) {
  if (!order.routing || order.fulfilment === "dropship") return null;
  const route = order.routing;
  return (
    <section className="panel">
      <h2>Warehouse routing</h2>
      <Facts
        values={[
          {
            label: "Selected warehouse",
            value: order.warehouse ?? "Waiting unreserved",
          },
          {
            label: "Rule",
            value: `${route.mode} · revision ${route.revision ?? "explicit choice"} · ${route.zone ?? "No zone"}`,
          },
          {
            label: "Eligible warehouses",
            value: route.eligible.join(" → ") || "None",
          },
          { label: "Shortage policy", value: route.shortage },
        ]}
      />
      <p>{route.reason}</p>
      {route.status === "waiting" && !route.ruleId && order.lines.some((line: RecordData) => line.backorder !== "0") && (
        <Form
          key={`warehouse-${order.id}-${order.version}`}
          title="Choose the warehouse"
          submit="Use this warehouse and reserve"
          busy={busy}
          onSubmit={(d) =>
            run("order.reserve", {
              orderId: order.id,
              warehouse: text(d, "warehouse"),
            })
          }
        >
          <Select
            label="Warehouse that ships this order"
            name="warehouse"
            rows={choices([
              ...new Set(
                records(state, "locations")
                  .filter((l) => l.kind === "bin")
                  .map((l) => l.warehouse),
              ),
            ])}
          />
        </Form>
      )}
      {state.actor.role === "owner" && (
        <>
          <Form
            key={`${order.id}-${order.version}`}
            title="Reroute an unpicked order"
            submit="Review and reroute"
            busy={busy}
            note="Old reservations release and new reservations post atomically. Picked or shipped orders cannot reroute."
            onSubmit={(d) =>
              run("order.reroute", {
                orderId: order.id,
                version: order.version,
                warehouse: text(d, "warehouse"),
                reason: text(d, "reason"),
              })
            }
          >
            <Select
              label="New eligible warehouse"
              name="warehouse"
              rows={choices(route.eligible)}
            />
            <Field label="Warehouse reroute reason" name="reason" />
          </Form>
          <Form
            key={`address-${order.id}-${order.version}`}
            title="Change ship-to before picking"
            submit="Review address and reroute"
            busy={busy}
            note="A quote-derived order returns to quote review when its address changes. Existing PDF and acceptance history stay retained."
            onSubmit={(d) =>
              run("order.shipTo", {
                orderId: order.id,
                version: order.version,
                reason: text(d, "reason"),
                shipTo: {
                  address1: text(d, "address1"),
                  state: text(d, "state").toUpperCase(),
                  postalCode: text(d, "postalCode"),
                  country: text(d, "country").toUpperCase(),
                },
              })
            }
          >
            <Field
              label="New ship-to address"
              name="address1"
              defaultValue={order.shipTo?.address1 ?? ""}
            />
            <Field
              label="New ship-to state"
              name="state"
              defaultValue={order.shipTo?.state ?? ""}
            />
            <Field
              label="New ship-to ZIP"
              name="postalCode"
              defaultValue={order.shipTo?.postalCode ?? ""}
            />
            <Field
              label="New ship-to country"
              name="country"
              defaultValue={order.shipTo?.country ?? "US"}
            />
            <Field label="Ship-to change reason" name="reason" />
          </Form>
          {route.status === "waiting" && (
            <button
              disabled={busy}
              onClick={() =>
                run("order.route", {
                  orderId: order.id,
                  version: order.version,
                  reason: "Review owner routing repair",
                })
              }
            >
              Retry current routing rule
            </button>
          )}
        </>
      )}
    </section>
  );
}
