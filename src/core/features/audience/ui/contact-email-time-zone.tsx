import './manual-entry-form.css';
import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { localDateTime, useTimeZone, useZoneChoices } from '@/core/app/client/lib/time-zone';
import { usePermissions } from '@/core/features/auth/ui/permissions';
import { emailTimeZoneFreshnessDays, resolveLocalInstant } from '@/core/features/lifecycle/schedule';

export function ContactEmailTimeZone({contact, reload}: {
  contact: {id:string; emailTimeZone?:string|null; emailTimeZoneSource?:string|null; emailTimeZoneRecordedAt?:string|null};
  reload: () => Promise<unknown>;
}) {
  const {can} = usePermissions();
  const viewerZone = useTimeZone(), zones = useZoneChoices(contact.emailTimeZone ?? viewerZone);
  const formatDate = useDateFormatter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const saved = contact.emailTimeZoneRecordedAt ?? '';
  const [evidenceZone, setEvidenceZone] = useState(contact.emailTimeZone ?? '');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setNotice('');
    try {
      const timeZone = String(form.get('emailTimeZone') ?? '');
      let evidence = null;
      if (timeZone) {
        const local = String(form.get('recordedAt') ?? '');
        const result = resolveLocalInstant(local, viewerZone);
        if (result.status !== 'resolved') throw new Error(result.detail);
        evidence = {timeZone, source:String(form.get('source') ?? ''), recordedAt:result.instant};
      }
      const response = await requestJson(`/api/contacts/${contact.id}/email-time-zone`, {
        method:'PATCH', body:JSON.stringify({evidence}),
      });
      if (response.status !== 200) throw new Error('Check the time zone, evidence source and recorded time.');
      await reload();
      setNotice('Email time zone saved.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Email time zone could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel">
    <h2>Email time zone</h2>
    <p>{contact.emailTimeZone && saved ? <>{contact.emailTimeZone}, recorded <time dateTime={saved}>{formatDate(saved)}</time> from {contact.emailTimeZoneSource}.</> : 'No email time zone is recorded.'}</p>
    {can('contact.subscribe') ? <form className="manual-entry-form" onSubmit={save}>
      <label>Recipient time zone<select name="emailTimeZone" value={evidenceZone} onChange={event => setEvidenceZone(event.target.value)}>
        <option value="">Use newsletter time zone</option>
        {[...new Set(['UTC', ...zones])].map(zone => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
      </select></label>
      {evidenceZone ? <>
        <label>Location evidence source<input name="source" defaultValue={contact.emailTimeZoneSource ?? ''} maxLength={200} required /></label>
        <label>When the location was recorded ({viewerZone})<input name="recordedAt" type="datetime-local"
          key={viewerZone + saved} defaultValue={localDateTime(saved || new Date().toISOString(), viewerZone)} required /></label>
      </> : null}
      <p>For recipient-local email, missing evidence or evidence older than {emailTimeZoneFreshnessDays} days uses the newsletter time zone.</p>
      <button type="submit" className="secondary-action" disabled={busy}>{busy ? 'Saving…' : 'Save email time zone'}</button>
    </form> : null}
    {notice ? <p role="status">{notice}</p> : null}
  </section>;
}
