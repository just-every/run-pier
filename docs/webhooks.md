# Signed order and stock webhooks

An installation owner opens **Activity → Settings → Outbound webhooks**. Choose one event type, select the allowed fields and save a draft with an exact public HTTPS destination and a private randomly generated signing secret of at least 32 characters. Store the same secret securely at the receiver.

- **Order changes** (`order.changed`). Preview an existing accepted sales order. The envelope identifies the order, order version and command. Choose fulfillment status (open, partly shipped or closed), line quantities or both.
- **Stock changes** (`stock.changed`). Preview a SKU, physical bin and sellable or quarantine position. The sample shows the current quantities, including zero for an empty position. Approve the scope for future changes across the installation's physical bins. Each changed position queues one event. The event includes the SKU, bin name, warehouse and base unit, plus your selection of on-hand (`quantity`), `reserved`, `held` and `available` quantities as decimal strings. Its source identifies the item, location, stock status, committing command and resulting `stateVersion`. When keeping a stock mirror, apply only newer state versions for each item, location and status. A position removed by a reviewed import undo publishes zero. The event ID matches the corresponding entry in the [stock change feed](../API.md#incremental-stock-changes-and-acknowledged-resume).

Inspect the payload and destination, then explicitly approve. Only changes committed after approval queue notifications. See each attempt and its result under **Delivery outcomes**.

Use `webhook.save`, `webhook.preview`, `webhook.approve`, `webhook.rotate`, `webhook.revoke` and `webhook.recover` at the authenticated `/api/pier/commands` door with a unique command identity. For stock, pass `events: ["stock.changed"]` on save and `itemId`, `locationId` and `status` on preview. Pass the subscription version, exact destination, fields, preview digest and `confirm: true` on approval. Repeat an interrupted command with the identical identity and payload to recover its existing result. Use `webhook.process` to process approved queued work immediately. Scheduled processing also checks the approving owner's current authority, exact scope, destination and key.

## Receiver verification

The POST body is UTF-8 JSON with schema `pier-order-webhook-v1` or `pier-stock-webhook-v1`. Verify its exact received bytes before parsing or acting.

- `x-pier-timestamp` is the timestamp used to sign this attempt. Check a bounded timestamp window at the receiver.
- Compute HMAC SHA-256 with the current signing secret over the timestamp, a literal period and the exact body bytes. Compare the hexadecimal result in constant time with `x-pier-signature`, whose prefix is `v1=`.
- Require the signed body's event identity to equal `x-pier-event-id`. Deduplicate by that signed event identity. A reviewed recovery retains the same event and body; it creates a new `x-pier-attempt-id` and timestamp.
- `x-pier-key-version` identifies the signing key revision. Rotation takes effect immediately for future attempts, including queued notifications; coordinate the new secret with the receiver before confirming rotation. Old secrets do not authenticate new attempts.

A 2xx response records HTTP acceptance only. It proves no shipment, physical receipt or accounting outcome. Redirects are not followed. Other responses, lost responses and interrupted attempts stay visible in Delivery outcomes. Response bodies are not retained. No failed or uncertain attempt is automatically resent, including after a restart.

## Recovery and revocation

Inspect the event identity at the receiver before recovering a delivery. Record receiver evidence and explicitly choose either confirmed acceptance, which sends nothing, or confirmed non-acceptance, which queues one new attempt under the same event identity. Blind recovery can duplicate a receiver's effect; keep receiver deduplication even when no acceptance was found. Historical attempts and owner review remain inspectable.

Revocation stops queued work and removes the signing credential. Replacing a subscription scope also stops its queued deliveries, which remain visible as superseded. Delivery already transmitted is irreversible. A removed owner's authority blocks delivery even when the subscription was approved earlier. Restoring an archive excludes signing credentials and pauses subscriptions and pending deliveries. The backup's delivery status and problem remain visible alongside the pause. Save fresh scope and a fresh secret, then preview and approve again to receive future events.

The API-002 acceptance record lists the remaining Zapier and event-family work. Local tests use a simulated receiver to verify the signed protocol and delivery outcomes.
