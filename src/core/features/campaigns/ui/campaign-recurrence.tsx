import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useZoneChoices } from '@/core/app/client/lib/time-zone';
import { useResource } from '@/core/app/client/lib/use-resource';
import type { Revision, Step } from '@/core/app/client/lib/types';
import { Disclosure } from '@/core/app/client/ui/disclosure';
import { Can } from '@/core/features/auth/ui/permissions';
import { productConfig } from '@/ext/config';
import type { createRecurrenceService } from '../recurrence-service';
import type { Cadence } from '../recurrence-time';

type Recurrence = Awaited<ReturnType<ReturnType<typeof createRecurrenceService>['read']>>;

function formatSend(instant: string, timezone: string) {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(instant));
}

function RecurrenceForm({ path, value, defaultZone, disabled, replace }: {
  path: string; value: Recurrence; defaultZone: string; disabled: boolean; replace: (result: Recurrence) => void;
}) {
  const { schedule, latestDraft } = value;
  const [cadence, setCadence] = useState<Cadence>(schedule?.cadence ?? 'weekly');
  const [timezone, setTimezone] = useState(schedule?.timezone ?? defaultZone);
  const [firstLocalSend, setFirstLocalSend] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const zones = useZoneChoices(timezone);

  async function change(method: 'PUT' | 'DELETE') {
    setBusy(true);
    setNotice(undefined);
    try {
      const response = await requestJson<Recurrence & { detail?: string }>(path, { method,
        body: method === 'PUT' ? JSON.stringify({ cadence, timezone, firstLocalSend }) : undefined });
      if (response.status !== 200) throw new Error(response.data.detail ?? 'The recurrence could not be saved.');
      replace(response.data);
      setFirstLocalSend('');
      setNotice({ text: method === 'PUT' ? 'Recurrence saved.' : 'Recurring drafts stopped.' });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : 'The recurrence could not be saved.', error: true });
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void change('PUT');
  }

  return <>
    {schedule?.enabled && !schedule.pausedReason ? <p>Next planned send {formatSend(schedule.nextSendAt, schedule.timezone)} ({schedule.timezone}).</p> : null}
    {schedule?.pausedReason ? <p role="status">{schedule.pausedReason === 'email-too-large'
      ? 'Draft preparation paused. Reduce the size of the saved newsletter and update the recurrence.'
      : 'Draft preparation paused. Save a newsletter with one email step or no delivery steps, then update the recurrence.'}</p> : null}
    {latestDraft ? <p><Link to="/app/campaigns/$id/review" params={{ id: latestDraft.campaignId }}>Review latest recurring draft</Link></p> : null}
    <form className="draft-fields" onSubmit={save}>
      <label>Cadence<select value={cadence} onChange={event => setCadence(event.target.value as Cadence)}>
        <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
      </select></label>
      <label>Newsletter time zone<select value={timezone} onChange={event => setTimezone(event.target.value)}>
        {[...new Set(['UTC', ...zones])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
      </select></label>
      <label>First planned send<input type="datetime-local" value={firstLocalSend} onChange={event => setFirstLocalSend(event.target.value)} required /></label>
      <button type="submit" className="secondary-action" disabled={disabled || busy}>{schedule?.enabled ? 'Update recurrence' : 'Start recurring drafts'}</button>
      {schedule?.enabled ? <button type="button" className="secondary-action" disabled={busy} onClick={() => void change('DELETE')}>Stop recurring drafts</button> : null}
    </form>
    {notice ? <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
  </>;
}

function RecurrencePanel({ campaignId, defaultZone, disabled, eligible }: {
  campaignId: string; defaultZone: string; disabled: boolean; eligible: boolean;
}) {
  const path = `/api/campaigns/${campaignId}/recurrence`;
  const { data, error, replace } = useResource<Recurrence>(path);
  if (!eligible && !data?.schedule) return null;
  return <Disclosure className="panel" title="Recurring drafts">
    <p>Mango copies the campaign’s saved content and audience 24 hours before each planned send. Review and approve every draft.</p>
    {!eligible ? <p>Recurring drafts require a saved newsletter with one email step or no delivery steps.</p>
      : disabled ? <p>Save your campaign changes before setting a cadence.</p> : null}
    {error ? <p role="alert">Recurrence settings could not be loaded.</p> : null}
    {data ? <RecurrenceForm key={path} path={path} value={data} defaultZone={defaultZone} disabled={disabled || !eligible} replace={replace} /> : null}
  </Disclosure>;
}

export function CampaignRecurrence({ campaignId, revision, steps, disabled = false }: {
  campaignId: string; revision: Revision; steps: Step[]; disabled?: boolean;
}) {
  const settings = steps.length ? steps : revision.stepSettings ?? [];
  const eligible = revision.state !== 'erasure-invalidated' && revision.messageCategory === 'newsletter'
    && settings.length <= 1 && settings.every(step => step.channel === 'email');
  return <Can permission="draft.write"><RecurrencePanel campaignId={campaignId} disabled={disabled} eligible={eligible}
    defaultZone={settings[0]?.timezone ?? productConfig.storeTimezone} /></Can>;
}
