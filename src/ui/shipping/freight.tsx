import { Fragment, useState } from 'react'
import { freightAccessorials, freightClasses, freightTerms, type PalletFreight, type PalletManifest } from '../../pier/shipping/freight-model'
import { records, type RecordData } from '../api'
import { Amount, Badge, Facts, Field, Form, Select, Table, text } from '../controls'
import { reference, when } from '../display'
import { canShip, type ShippingProps } from './model'

const measurements = [['weight', 'Weight (lb)'], ['length', 'Length (in)'], ['width', 'Width (in)'], ['height', 'Height (in)']] as const
const options = (values: string[]) => values.map(value => ({ id: value, label: value, version: 1 }))

function Address({ label, name, value, required = true }: { label: string; name: string; value?: string; required?: boolean }) {
  return <label className="field"><span>{label}</span><textarea aria-label={label} name={name} defaultValue={value} rows={3} maxLength={2000} required={required} /></label>
}

function FreightForm({ pack, owner, run, busy }: Pick<ShippingProps, 'run' | 'busy'> & { pack: RecordData; owner: boolean }) {
  const freight = pack.palletFreight as PalletFreight | undefined
  const manifest = (freight ?? pack.palletManifest) as PalletManifest | undefined
  const cartons: { number: number; weight: string }[] = pack.cartons
  const [count, setCount] = useState(manifest?.pallets.length ?? 1)
  const [terms, setTerms] = useState(freight?.terms ?? 'Prepaid')
  const palletNumbers = Array.from({ length: count }, (_, index) => index + 1)
  const palletChoices = options(palletNumbers.map(String))
  const save = (data: FormData) => run(owner ? 'shipping.freight.save' : 'shipping.freight.pack', {
    packId: pack.id, version: pack.version,
    pallets: palletNumbers.map(number => ({
      cartons: cartons.filter(carton => Number(text(data, `carton-${carton.number}`)) === number).map(carton => carton.number),
      ...Object.fromEntries(measurements.map(([key]) => [key, text(data, `${key}-${number}`)])),
    })),
    ...(owner && {
      ...Object.fromEntries(['carrier', 'quoteUsd', 'scac', 'proNumber', 'pickupDate', 'shipFrom', 'shipTo', 'commodity', 'nmfc', 'freightClass', 'billTo'].map(key => [key, text(data, key)])),
      terms, accessorials: data.getAll('accessorial'),
    }),
  })

  return <details><summary>{freight ? 'Edit pallet manifest and quote' : manifest ? owner ? 'Record carrier quote' : 'Edit pallet manifest' : 'Set up pallet freight'}</summary>
    <Form title={owner ? 'Pallet manifest and carrier quote' : 'Pallet manifest'} submit={owner ? 'Save pallet freight' : 'Save pallet manifest'} busy={busy} onSubmit={save} note="Assign every carton and enter each loaded pallet’s weight and dimensions.">
      <Select label="Number of pallets" rows={options(cartons.map((_, index) => String(index + 1)))} value={String(count)} onChange={value => setCount(Number(value) || 1)} />
      {cartons.map(carton => <Select key={carton.number} label={`Pallet for carton ${carton.number} (${carton.weight} lb)`} name={`carton-${carton.number}`}
        defaultValue={String((manifest?.pallets.findIndex(pallet => pallet.cartons.includes(carton.number)) ?? 0) + 1)} rows={palletChoices} />)}
      {palletNumbers.map(number => <Fragment key={number}>{measurements.map(([key, label]) => <Field key={key} label={`Pallet ${number} ${label.toLowerCase()}`} name={`${key}-${number}`} defaultValue={manifest?.pallets[number - 1]?.[key]} inputMode="decimal" />)}</Fragment>)}
      {owner && <>
      <Field label="Freight carrier" name="carrier" defaultValue={freight?.carrier} />
      <Field label="Carrier quote (USD)" name="quoteUsd" inputMode="decimal" defaultValue={freight?.quoteUsd} />
      <Field label="Carrier SCAC" name="scac" maxLength={4} defaultValue={freight?.scac} />
      <Field label="PRO number" name="proNumber" defaultValue={freight?.proNumber} />
      <Field label="Scheduled pickup date" name="pickupDate" type="date" defaultValue={freight?.pickupDate} />
      <Select label="Freight charge terms" rows={options(freightTerms)} value={terms} onChange={setTerms} />
      <Address label="Ship from name and address" name="shipFrom" value={freight?.shipFrom} />
      <Address label="Ship to name and address" name="shipTo" value={freight?.shipTo} />
      {terms === 'Third party' && <Address label="Third-party bill-to name and address" name="billTo" value={freight?.billTo} />}
      <Field label="Commodity description" name="commodity" defaultValue={freight?.commodity} />
      <Field label="NMFC number" name="nmfc" defaultValue={freight?.nmfc} />
      <Select label="NMFC freight class" name="freightClass" rows={options(freightClasses)} defaultValue={freight?.freightClass} />
      <fieldset><legend>Accessorials</legend>{freightAccessorials.map(value =>
        <label key={value} className="check"><input name="accessorial" value={value} type="checkbox" defaultChecked={freight?.accessorials.includes(value)} />{value}</label>)}</fieldset>
      </>}
    </Form>
  </details>
}

export function FreightRecord({ pack, state, run, busy }: ShippingProps & { pack: RecordData }) {
  const freight = pack.palletFreight as PalletFreight | undefined
  const manifest = (freight ?? pack.palletManifest) as PalletManifest | undefined
  const order = records(state, 'orders').find(row => row.id === pack.orderId)
  const owner = state.actor.role === 'owner'
  const editable = canShip(state) && pack.status === 'packed'
  if (!freight && !editable) return null
  return <section className="record">
    <h3>Pallet freight · {reference(order)} {manifest && <Badge>{freight ? freight.pickedUpAt ? 'Picked up' : 'Awaiting pickup' : 'Awaiting owner quote'}</Badge>}</h3>
    {manifest && <>
      {freight && <Facts values={[
        { label: 'Carrier', value: freight.carrier },
        ...(owner ? [{ label: 'Quote (USD)', value: <Amount value={freight.quoteUsd} dollars /> }] : []),
        { label: 'PRO number', value: freight.proNumber },
        { label: 'Freight class', value: freight.freightClass },
        { label: 'Scheduled pickup', value: freight.pickupDate },
        ...(freight.pickedUpAt ? [{ label: 'Pickup confirmed', value: when(freight.pickedUpAt) }] : []),
      ]} />}
      <Table headings={['Pallet', 'Cartons', 'Loaded weight', 'Dimensions']}>{manifest.pallets.map((pallet, index) => <tr key={index}>
        <td>{index + 1}</td><td>{pallet.cartons.join(', ')}</td><td>{pallet.weight} lb</td><td>{pallet.length} × {pallet.width} × {pallet.height} in</td>
      </tr>)}</Table>
    </>}
    {freight && <>
      {freight.accessorials.length > 0 && <p>Accessorials · {freight.accessorials.join(', ')}</p>}
      <div className="actions">
        {owner && !pack.privacyErasedAt && <a className="button" href={`/api/pier/packs/${encodeURIComponent(pack.id)}/bill-of-lading.pdf`} target="_blank" rel="noreferrer">Open VICS bill of lading</a>}
        {editable && <button className="primary" disabled={busy} onClick={() => run('shipping.freight.pickup', { packId: pack.id, version: pack.version })}>Confirm carrier pickup</button>}
      </div>
      {editable && <p className="muted">Confirm after the carrier takes the pallets. This posts the shipment and consumes its reserved stock.</p>}
    </>}
    {editable && !pack.privacyErasedAt && (owner || !freight) && <FreightForm key={`${pack.id}:${pack.version}`} pack={pack} owner={owner} run={run} busy={busy} />}
    {editable && pack.palletManifest && <div className="actions"><button disabled={busy} onClick={() => run('shipping.freight.discardDraft', { packId: pack.id, version: pack.version })}>Discard pallet draft</button></div>}
  </section>
}
