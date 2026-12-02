import { useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';
import { sponsorNameLimit } from '../sponsorships';

type Slot = { campaignId: string; revisionId: string; name: string; scheduledAt: number | null };

export function SponsorshipSlots() {
  const { data, loading, error, reload } = useResource<{ slots: Slot[] }>('/api/sponsorship-slots');
  const [selected, setSelected] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const formatDate = useDateFormatter();
  const navigate = useNavigate();
  const slot = data?.slots.find(row => row.revisionId === selected);

  async function book(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!slot || busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setFailure('');
    try {
      const result = await requestJson<{ campaignId?: string; detail?: string; error?: string }>('/api/sponsorship-slots', {
        method: 'POST',
        body: JSON.stringify({
          revisionId: slot.revisionId, sponsorName: values.get('sponsorName'), destinationUrl: values.get('destinationUrl'),
        }),
      });
      if (result.status === 201 && result.data.campaignId) {
        await navigate({ to: '/app/campaigns/$id/review', params: { id: result.data.campaignId }, reloadDocument: true });
        return;
      }
      setFailure(result.data.detail ?? 'Check the sponsor name and HTTPS link, then try again.');
      if (result.data.error === 'slot_booked' || result.data.error === 'slot_unavailable') await reload();
    } catch {
      setFailure('Unable to book this slot. Reload Campaigns and try again.');
    }
    setBusy(false);
  }

  return <section className="panel" aria-labelledby="sponsorship-slots-title">
    <h2 id="sponsorship-slots-title">Newsletter sponsorship slots</h2>
    {!data ? <LoadState error={error} /> : data.slots.length ? (
      <form className="sponsorship-form" onSubmit={book}>
        <fieldset disabled={busy || loading}>
          <legend>Available issue slots</legend>
          <ul className="sponsorship-agenda">
            {data.slots.map(row => <li key={row.revisionId}>
              <label>
                <input type="radio" name="issue" value={row.revisionId} checked={slot?.revisionId === row.revisionId}
                  onChange={() => setSelected(row.revisionId)} required />
                <span>{row.name || 'Untitled campaign'}</span>
                {row.scheduledAt === null ? <span>Unscheduled</span>
                  : <time dateTime={new Date(row.scheduledAt).toISOString()}>{formatDate(row.scheduledAt)}</time>}
              </label>
            </li>)}
          </ul>
        </fieldset>
        <label>Sponsor name<input name="sponsorName" type="text" required maxLength={sponsorNameLimit} disabled={busy} /></label>
        <label>Sponsor link<input name="destinationUrl" type="url" required maxLength={2000} disabled={busy} /></label>
        <p className="muted-copy">Booking adds a labeled sponsor block and enables click tracking for the issue.</p>
        <div className="detail-actions"><button type="submit" className="secondary-action" disabled={!slot || busy}>Book sponsor slot</button></div>
      </form>
    ) : <p className="muted-copy">No available slots. Start a newsletter draft or use an unbooked email draft.</p>}
    {failure ? <p className="inline-error" role="alert">{failure}</p> : null}
  </section>;
}
