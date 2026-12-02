import {useState, type FormEvent} from 'react';
import {requestJson} from '@/core/app/client/lib/api';
import {useResource} from '@/core/app/client/lib/use-resource';
import type {HoldoutSettings} from '../global-holdout';

const path = '/api/settings/global-holdout';

export function GlobalHoldoutSettings() {
  const resource = useResource<{policy: HoldoutSettings}>(path);
  const [percentage, setPercentage] = useState<string>();
  const [endDate, setEndDate] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const policy = resource.data?.policy;
  const configuredPercentage = percentage ?? String(policy?.percentage ?? 0);
  const off = Number(configuredPercentage) === 0;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const response = await requestJson<{policy?: HoldoutSettings; error?: string}>(path, {
        method: 'PUT',
        body: JSON.stringify({percentage: Number(configuredPercentage), endDate: off ? null : endDate ?? policy?.endDate}),
      });
      if (response.status === 200 && response.data.policy) {
        resource.replace({policy: response.data.policy});
        setPercentage(undefined);
        setEndDate(undefined);
        setSaved(true);
      } else if (response.data.error === 'holdout_end_in_past') {
        setError('Choose today or a future UTC end date.');
      } else if (response.status === 409) {
        setError('The holdout settings changed. Check the current settings and try again.');
        setPercentage(undefined);
        setEndDate(undefined);
        void resource.reload();
      } else {
        setError('Unable to save the marketing holdout.');
      }
    } catch {
      setError('Unable to save the marketing holdout.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel page-flow" aria-labelledby="global-holdout-title">
    <h2 id="global-holdout-title">Marketing holdout</h2>
    <p>Randomly withhold marketing campaigns through the end date in UTC. Held-out contacts stay subscribed.</p>
    <p>Set the percentage to 0 to end the holdout. A different percentage starts a new cohort.</p>
    {resource.error && <p role="alert">{resource.error} <button className="secondary-action" onClick={() => void resource.reload()}>Try again</button></p>}
    {resource.loading && <p role="status">Loading holdout settings…</p>}
    {policy && <form className="test-send-fields" onSubmit={save}>
      <label>Holdout percentage<input type="number" min="0" max="100" step="1" required disabled={busy || resource.loading}
        value={configuredPercentage} onChange={event => {setPercentage(event.target.value); setSaved(false);}} /></label>
      <label>End date (UTC)<input type="date" required={!off} disabled={off || busy || resource.loading}
        value={endDate ?? policy.endDate ?? ''} onChange={event => {setEndDate(event.target.value); setSaved(false);}} /></label>
      <button className="primary-action" disabled={busy || resource.loading}>Save holdout</button>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {saved && <p role="status">Holdout settings saved.</p>}
    </form>}
  </section>;
}
