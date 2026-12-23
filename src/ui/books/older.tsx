import { useState } from 'react'
import { Field, Form, text } from '../controls'
import type { BookJob, BooksProps } from './model'

/** Records that were in Pier before it entered them in Pantry. The owner decides about all of them at once. */
export function OlderDocuments({ rows, run, busy }: { rows: BookJob[]; run: BooksProps['run']; busy: boolean }) {
  const [skipping, setSkipping] = useState(false)
  return <div className="record"><h3>{rows.length} records wait for your decision</h3>
    <p>Pier did not enter these in Pantry when you made them. Enter them now if Pantry does not have them. If you or your accountant entered them by hand, skip them. When only some are in Pantry, decide in the table for each one. The table also names those that Pier cannot enter.</p>
    <p className="muted">Each invoice goes in under its own date, with its credit notes and payments. A date in a month you locked in Pantry is refused and stays in this queue.</p>
    <div className="actions">{rows.some(row => row.wait === 'owner') && <button disabled={busy} onClick={() => void run('book.older', { action: 'enter' })}>Enter all in Pantry</button>}<button disabled={busy} onClick={() => setSkipping(true)}>Skip all…</button></div>
    {skipping && <Form title={`Skip all ${rows.length} records`} submit="Skip all" secondary busy={busy} note="Pier sends none of them. They stay listed with your reason." onSubmit={async data => {
      const ok = await run('book.older', { action: 'skip', reason: text(data, 'reason') })
      if (ok) setSkipping(false)
      return ok
    }}>
      <Field label="Reason for skipping all" name="reason" disabled={busy} maxLength={2000} />
      <button type="button" disabled={busy} onClick={() => setSkipping(false)}>Cancel</button>
    </Form>}
  </div>
}
