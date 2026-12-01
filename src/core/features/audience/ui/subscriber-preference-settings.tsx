import { useState } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import { preferenceFrequencies, type PreferenceOptions } from '../preference-options';

const path = '/api/settings/subscriber-preferences';
type Settings = { options: PreferenceOptions; textFields: { key: string; label: string }[] };

export function SubscriberPreferenceSettings() {
  const { data, error } = useResource<Settings>(path);
  return <section className="panel" aria-labelledby="preference-settings-title">
    <h2 id="preference-settings-title">Subscriber preference center</h2>
    <p>Choose the frequency limits and profile fields subscribers can edit from their marketing emails. Topics come from the consent recorded for each reader.</p>
    {error ? <p role="alert">{error}</p> : data ? <PreferenceSettingsForm {...data} /> : <p>Loading preference settings…</p>}
  </section>;
}

function PreferenceSettingsForm({ options, textFields }: Settings) {
  const [frequencies, setFrequencies] = useState(options.frequencies);
  const [displayName, setDisplayName] = useState(options.displayName);
  const available = new Set(textFields.map(field => field.key));
  const [fields, setFields] = useState(options.textFields.filter(field => available.has(field)));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();

  return <form className="signup-settings-form" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await requestJson(path, { method: 'PUT', body: JSON.stringify({ frequencies, displayName, textFields: fields }) });
      if (result.status >= 400) throw new Error('Preference settings were refused.');
      setNotice({ text: 'Subscriber preference settings saved.', error: false });
    } catch {
      setNotice({ text: 'Preference settings could not be saved. Reload the settings and try again.', error: true });
    } finally {
      setBusy(false);
    }
  }}>
    <fieldset disabled={busy}>
      <legend>Offered email frequency limits</legend>
      {[7, 30].map(value => {
        const days = value as 7 | 30;
        return <div key={days}><label>
          <input type="checkbox" checked={frequencies.includes(days)} onChange={event => setFrequencies(event.target.checked ? [...frequencies, days] : frequencies.filter(day => day !== days))} />
          {' '}{preferenceFrequencies[days]}
        </label></div>;
      })}
    </fieldset>
    <fieldset disabled={busy}>
      <legend>Editable profile fields</legend>
      <div><label><input type="checkbox" checked={displayName} onChange={event => setDisplayName(event.target.checked)} /> Display name</label></div>
      {textFields.map(({ key, label }) => <div key={key}><label>
        <input type="checkbox" checked={fields.includes(key)} disabled={fields.length >= 12 && !fields.includes(key)}
          onChange={event => setFields(event.target.checked ? [...fields, key] : fields.filter(field => field !== key))} />
        {' '}{label}
      </label></div>)}
    </fieldset>
    <div><button className="secondary-action" type="submit" disabled={busy}>Save preference settings</button></div>
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
  </form>;
}
