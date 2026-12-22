# Staff authority

The owner invites native members in Activity and assigns their Pier role in
Operator roles. New members are viewers. An invitation is not an active session.
Current native session, role revision and grant expiry are checked again inside
the atomic admission that writes stock, documents, audit and a successful result.

| Role | Business reads | Changes |
| --- | --- | --- |
| Owner | Complete business records, originals, typed fields, financial views and exports | Current owner commands and explicit provider approvals |
| Purchasing | Physical stock, supplier identities, purchasing cost evidence and supplier invoice matching | Purchase preparation and exact human approval, subject to owner spend routing, and supplier invoice review and credit release |
| Sales and Sales operations | Physical stock, basic customer identities, sales orders and customer prices | Native sales orders and quotes, subject to exact quote approval |
| Sales with a named customer grant | Contacts, payment terms, orders and shipments for assigned customers | Read only |
| Warehouse | Physical stock and operational receipt, pick, pack and dispatch records | Existing warehouse commands; an explicit physical grant narrows the operations below |
| Finance | Physical stock | No new financial authority; receivables remain owner-only |
| Viewer | Physical stock | No stock or commercial mutation |
| Agent | Physical stock and supplier identities; prepared results omit hidden costs | Existing preparation commands; no self-approval or stock posting |

The owner can hide purchasing costs from Purchasing and hide sales prices from
Sales. These switches remove role authority. They cannot confer costs on a
viewer, sales prices on warehouse staff, or private profiles on an accountant.
Hiding a commercial field also removes commands that require that field and
invalidates approval and send authority that depends on it. Role changes are
audited. A previous result can be recovered only by its original person under
the same current role revision, or reconciled by the current owner using that
person's original provenance. An owner cannot take another person's command
identity as their own.

An explicit physical grant names warehouses and optionally exact locations. It
may expire at an explicit UTC instant. Empty warehouses revoke physical access;
empty locations permit all locations in the named warehouses. Such a grant never
exposes cost, sales price, customer identity, arbitrary custom fields, supplier
originals or commercial exports. It permits stock reads and the physical scope
export, counts, scan receiving, picking, packing, dispatch and physical slips.
Only a committed purchase with a named permitted receiving warehouse is shown.
An ambiguous destination, foreign bin, mixed warehouse order or outside allocation
is refused. A wave release requires every bin in its warehouse; a short pick
cannot move a reservation to a bin outside the current grant. Receiving a raw
supplier notice, changing costs, setting up a carrier and closing or emailing an
installation-wide dispatch day still require wider authority.

Physical packing slips contain item identities, quantities, cartons and admitted
bins. They contain no customer identity, sales prices, costs or arbitrary fields.
They are freshly projected under current authority; a retained commercial PDF,
EDI original, carrier label, report, accounting file or full native export is an
owner door. Removing a grant denies the next read, action, document download and
recovered result. Refused admission writes no partial task, stock or successful
command result.

To grant named customer access, open Activity → Operator roles, choose the
operator and select Sales. Enable **Limit sales access to named customers**,
check the customers by name, and save. The rep opens **Customers** to read
their contacts, payment terms and order and shipment history. Clearing all
selections and saving revokes the grant on the next request. An open Customers
screen refreshes automatically while the operator stays signed in and hides
customer records if it cannot confirm access.

The grant covers a finite set of fields for those customers. Customer
addresses, receivables, sales prices, costs, private documents and typed fields
remain outside the grant. Export, agent and write doors require separate
authority. Wider sales and accountant delegation and typed-field grants remain
ADMIN-001 gaps. SEC-002 inherits the separate connection and egress
obligations, and DATA-001 and DATA-002 preserve the archive and custody
obligations. Restored role assignments are inactive. The latest archived list
and any earlier lists from past restores remain in the role’s historical
evidence. The receiving owner must issue a fresh grant.

The Agent role is for an agent with its own Pier sign-in. A company's agent that connects at `/mcp` has no sign-in or role of its own: it acts for one person, within that person's role and the company's policy. See [Agent access](agent-access.md).

Agents can follow ordinary purchase drafts and commitments by supplier, reference, quantities, dates and approval status. Costs, supplier snapshots, private originals and dropship customer addresses stay hidden. Two different agents do not create human authority: neither can approve or commit the other's preparation. An owner or current purchasing approver reviews the exact commercial record.
