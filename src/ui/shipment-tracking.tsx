import { useState } from 'react'
import { externalParcelTracking } from '../pier/floor/parcel-tracking'
import type { RecordData } from './api'

export function ShipmentTracking({ shipment, orderReference }: { shipment: RecordData; orderReference: string }) {
  const [copyState, setCopyState] = useState<'copied' | 'manual'>()
  const tracking = externalParcelTracking(shipment.tracking)
  if (!tracking.length) return null

  const lines = tracking.map(entry => ({ carton: entry.carton, text: `Carton ${entry.carton} · ${entry.carrier} · ${entry.trackingCode}` }))
  const notice = [
    `A shipment for order ${orderReference} has been dispatched.`,
    '',
    'Tracking for this shipment',
    ...lines.map(line => line.text),
    '',
    'You can look up each tracking number on the carrier’s website.',
  ].join('\n')
  async function copyNotice() {
    try {
      await navigator.clipboard.writeText(notice)
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    }
  }
  return <div className="shipment-tracking">
    <ul aria-label="Carton tracking">{lines.map(line => <li key={line.carton}>{line.text}</li>)}</ul>
    <button type="button" onClick={copyNotice}>Copy tracking notice</button>
    {copyState === 'copied' && <p role="status">Tracking notice copied.</p>}
    {copyState === 'manual' && <>
      <p role="status">Select and copy the tracking notice below.</p>
      <textarea aria-label="Tracking notice" readOnly value={notice} onFocus={event => event.currentTarget.select()} />
    </>}
  </div>
}
