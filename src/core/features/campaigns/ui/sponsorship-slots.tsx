import { useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';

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
        <label>Available issue
          <select required value={slot?.revisionId ?? ''} disabled={busy || loading} onChange={event => setSelected(event.target.value)}>
            <option value="">Choose an issue</option>
            {data.slots.map(row => <option key={row.revisionId} value={row.revisionId}>
              {row.name || 'Untitled campaign'} · {row.scheduledAt === null ? 'Unscheduled' : formatDate(row.scheduledAt)}
            </option>)}
          </select>
        </label>
        <label>Sponsor name<input name="sponsorName" type="text" required maxLength={160} disabled={busy} /></label>
        <label>Sponsor link<input name="destinationUrl" type="url" required maxLength={2000} disabled={busy} /></label>
        <p className="muted-copy">Booking adds a labeled sponsor block and enables click tracking for the issue.</p>
        <div className="detail-actions"><button type="submit" className="secondary-action" disabled={!slot || busy}>Book sponsor slot</button></div>
      </form>
    ) : <p className="muted-copy">No available slots. Start a newsletter draft or use an unbooked email draft.</p>}
    {failure ? <p className="inline-error" role="alert">{failure}</p> : null}
  </section>;
}
