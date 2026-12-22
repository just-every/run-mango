import { useState } from 'react';
import { Link, useLoaderData, useRouter } from '@tanstack/react-router';
import { requestJson } from '@/core/app/client/lib/api';
import { browserZone, useHydrated, useZoneChoices } from '@/core/app/client/lib/time-zone';
import { useResource } from '@/core/app/client/lib/use-resource';
import { ValidationForm } from '@/core/app/client/ui/validation-form';
import { Can } from '@/core/features/auth/ui/permissions';
import { zoneChangeWords, type NewsletterZone, type ZoneChange } from './newsletter-zone';

const endpoint = '/api/settings/newsletter-time-zone';

/** The owner's newsletter setting, never the reader's own display choice in the footer. */
export const useNewsletterZone = () => useLoaderData({ from: '/app' }).newsletterZone;

export async function saveNewsletterZone(timeZone: string) {
  const response = await requestJson<ZoneChange>(endpoint, { method: 'PUT', body: JSON.stringify({ timeZone }) });
  if (response.status >= 400) throw new Error('The newsletter time zone could not be saved. Sign in again if your session has ended, then try once more.');
  return response.data;
}

export function NewsletterZoneSelect({ value, change }: { value: string; change: (zone: string) => void }) {
  const zones = useZoneChoices(value);
  return <label className="settings-field" htmlFor="newsletter-time-zone">Newsletter time zone (required)
    <select id="newsletter-time-zone" value={value} onChange={event => change(event.target.value)}>
      {zones.map(name => <option key={name} value={name}>{name.replaceAll('_', ' ')}</option>)}
    </select>
  </label>;
}

function ZoneForm({ setting, updated }: { setting: NewsletterZone; updated: (setting: NewsletterZone) => void }) {
  const router = useRouter(), hydrated = useHydrated();
  const [zone, setZone] = useState(setting.timeZone), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const own = hydrated ? browserZone() : zone;
  async function save() {
    setBusy(true); setError(''); setNotice('');
    try {
      const change = await saveNewsletterZone(zone);
      updated(change); setNotice(zoneChangeWords(change));
      // The app shell names this zone on every page.
      void router.invalidate().catch(() => undefined);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The newsletter time zone could not be saved.'); }
    finally { setBusy(false); }
  }
  return <ValidationForm className="settings-sender-form" onValidSubmit={() => void save()} aria-busy={busy}>
    <p className="settings-sender-form__intro">One zone for the whole newsletter. New send times, the calendar, new recurring drafts and times your agent proposes are read in it.
      {setting.chosen ? null : <> Nobody has chosen one yet, so Mango started with <strong>{setting.timeZone}</strong>.</>}</p>
    <fieldset disabled={busy || !hydrated}><legend className="sr-only">Newsletter time zone</legend>
      <NewsletterZoneSelect value={zone} change={setZone} />
      {own === zone ? null : <p className="muted-copy">This browser is set to {own}. <button type="button" className="text-link" onClick={() => setZone(own)}>Use {own}</button></p>}
      <p className="muted-copy">A change never moves a letter that is scheduled or approved. Drafts with a proposed time and recurring schedules also keep their own time and zone until someone edits them. “Times shown in” at the foot of each page is separate: it changes only what you see.</p>
      <button className="primary-action" type="submit">{busy ? 'Saving…' : 'Save newsletter time zone'}</button>
    </fieldset>
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {notice ? <p className="action-notice" role="status">{notice}</p> : null}
  </ValidationForm>;
}

export function SettingsNewsletterZone() {
  const setting = useResource<NewsletterZone>(endpoint);
  return <section className="panel settings-sender" id="newsletter-time-zone-setting" aria-labelledby="newsletter-zone-title" aria-busy={setting.loading}>
    <p className="eyebrow">Send times</p><h2 id="newsletter-zone-title">Newsletter time zone</h2>
    {setting.error ? <p className="inline-error" role="alert">Unable to load the newsletter time zone. <button className="secondary-action" onClick={() => void setting.reload()}>Try again</button></p> : null}
    {setting.data ? <ZoneForm setting={setting.data} updated={setting.replace} /> : null}
  </section>;
}

/** Installations that never showed first-run setup, or began before it asked, are asked once here. */
export function NewsletterZoneQuestion() {
  const { timeZone, chosen } = useNewsletterZone(), hydrated = useHydrated();
  if (chosen || !hydrated || browserZone() === timeZone) return null;
  return <Can permission="settings.manage"><section className="notice-warning desk-attention__line" aria-label="Newsletter time zone"><div className="desk-attention__row">
    <span>Newsletters are timed in {timeZone}, and this browser is in {browserZone()}. Choose the newsletter time zone.</span>
    <span className="desk-attention__actions"><Link className="text-link" to="/app/settings" hash="newsletter-time-zone-setting" aria-label="Choose the newsletter time zone">Choose</Link></span>
  </div></section></Can>;
}
