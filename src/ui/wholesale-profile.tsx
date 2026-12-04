import { saveWholesaleProfile, wholesaleWebsiteLimit, type WholesaleProfile } from '../pier/wholesale-profile'
import type { PierState, RunCommand } from './api'
import { Field, Form, text } from './controls'

const profileFrom = (state: PierState): WholesaleProfile | undefined => state.wholesaleProfiles?.[0]

export function WholesaleStart({ state }: { state: PierState }) {
  const profile = profileFrom(state)
  if (!profile || !profile.published || state.items.length) return null
  return <section className="panel">
    <h2>{profile.name} wholesale workspace</h2>
    {profile.about && <p>{profile.about}</p>}
    {profile.offers.length > 0 && <ul>{profile.offers.map((offer, index) => <li key={index}>{offer}</li>)}</ul>}
    <p><a href="/">View wholesale page</a>{' · '}<a href="#stock">Open stock catalogue</a>
      {state.actor.role === 'owner' && <>{' · '}<a href="#imports">Import opening inventory</a>{' · '}<a href="#settings">Edit wholesale page</a></>}
    </p>
  </section>
}

export function WholesaleSettings({ state, run, busy }: { state: PierState; run: RunCommand; busy: boolean }) {
  if (state.actor.role !== 'owner') return null
  const profile = profileFrom(state)
  return <Form key={profile?.version ?? 0} title="Wholesale page" submit="Save wholesale page" busy={busy}
    note="Published details are visible to everyone who visits the installation."
    onSubmit={data => run(saveWholesaleProfile, {
      version: profile?.version ?? 0,
      name: text(data, 'name'), about: text(data, 'about'), email: text(data, 'email'), phone: text(data, 'phone'), website: text(data, 'website'),
      offers: text(data, 'offers').split(/\r?\n/).map(offer => offer.trim()).filter(Boolean), published: data.has('published'),
    })}>
    <Field label="Company name" name="name" maxLength={120} defaultValue={profile?.name} />
    <label className="field"><span>Wholesale introduction</span><textarea name="about" maxLength={500} defaultValue={profile?.about} /></label>
    <label className="field"><span>Offering names (one per line)</span><textarea name="offers" rows={4} defaultValue={profile?.offers.join('\n')} /></label>
    <Field label="Public email" name="email" type="email" required={false} maxLength={254} defaultValue={profile?.email} />
    <Field label="Public phone" name="phone" type="tel" required={false} maxLength={40} defaultValue={profile?.phone} />
    <Field label="Public website" name="website" type="url" required={false} maxLength={wholesaleWebsiteLimit} defaultValue={profile?.website} />
    <label><input type="checkbox" name="published" defaultChecked={profile?.published} /> Publish wholesale page</label>
  </Form>
}
