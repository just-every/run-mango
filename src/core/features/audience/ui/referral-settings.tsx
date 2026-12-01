import { useState, type FormEvent } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import { useHydrated } from '@/core/app/client/lib/time-zone';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { LoadState } from '@/core/app/client/ui/layout';

type RewardKind = 'code' | 'file' | 'manual';
const kindLabel: Record<RewardKind, string> = {code: 'Code', file: 'Downloadable file', manual: 'Manual gift'};
const deliveryStatus = {
  queued: 'Email queued',
  sending: 'Sending email',
  sent: 'Email accepted by provider',
  failed: 'Email failed',
  uncertain: 'Email status unknown',
  withheld: 'Email withheld',
};

type ReferralSettingsData = {
  milestones: {id: string; threshold: number; title: string; kind: RewardKind}[];
  awards: {
    id: string;
    title: string;
    kind: RewardKind;
    reader: string;
    email: string | null;
    instructions: string | null;
    state: keyof typeof deliveryStatus;
    fulfilledAt: number | null;
  }[];
  more: boolean;
};

const path = '/api/audience/referrals';

export function ReferralSettings() {
  const hydrated = useHydrated();
  const [page, setPage] = useState(1);
  const {data, error, loading, reload} = useResource<ReferralSettingsData>(page === 1 ? path : `${path}?page=${page}`);
  const [kind, setKind] = useState<RewardKind>('code');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const formatDate = useDateFormatter();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      const response = await fetch(`${path}/milestones`, {method: 'POST', body: input});
      if (response.status === 401) window.dispatchEvent(new Event('mango-session-lost'));
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as {detail?: string};
        setFailure(data.detail ?? 'The milestone could not be added.');
        return;
      }
      form.reset();
      setKind('code');
      await reload();
      setNotice('Milestone added.');
    } catch {
      setFailure('The milestone could not be added. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function fulfill(id: string) {
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      const response = await requestJson(`${path}/awards/${id}/fulfill`, {method: 'POST'});
      if (response.status >= 400) throw new Error();
      await reload();
      setNotice('Gift marked fulfilled.');
    } catch {
      setFailure('Fulfillment could not be recorded. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel audience-signup-tools" aria-labelledby="referral-settings-title">
    <h2 id="referral-settings-title">Referral rewards</h2>
    <p className="muted-copy">Readers get a shareable link after confirming. Each milestone counts new subscribers who confirm through that link. Reward email uses your SendGrid or Resend connection.</p>
    <form className="signup-settings-form" method="post" onSubmit={event => void save(event)}>
      <h3>Add a milestone</h3>
      <fieldset className="referral-settings-fields" disabled={!hydrated || busy}>
        <label>Confirmed referrals required <input name="threshold" type="number" defaultValue={3} min={1} max={10000} required /></label>
        <label>Reward title <input name="title" maxLength={100} required /></label>
        <label>Reward type <select name="kind" value={kind} onChange={event => setKind(event.target.value as RewardKind)}>
          {Object.entries(kindLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {kind === 'file'
          ? <label>Reward file (PDF or plain text, up to 1 MB) <input name="file" type="file" accept="application/pdf,text/plain" required /></label>
          : kind === 'code'
            ? <label>Reward code <input name="reward" maxLength={200} required /></label>
            : <label>Gift instructions for the reader <textarea name="reward" rows={3} maxLength={1000} required /></label>}
        <button className="secondary-action" type="submit">Add milestone</button>
      </fieldset>
    </form>
    {notice ? <p role="status">{notice}</p> : null}
    {failure ? <p className="inline-error" role="alert">{failure}</p> : null}
    {loading || error ? <LoadState error={error} /> : null}
    {data ? <>
      {data.milestones.length ? <ul aria-label="Referral milestones">{data.milestones.map(milestone =>
        <li key={milestone.id}>{milestone.title} · {milestone.threshold} confirmed · {kindLabel[milestone.kind]}</li>)}</ul> : null}
      <h3>Earned rewards</h3>
      {data.awards.length ? <ul>{data.awards.map(award => <li key={award.id}>
        <strong>{award.title}</strong> · {award.reader}{award.email ? ` (${award.email})` : ''} · {deliveryStatus[award.state]}
        {award.instructions ? <p>{award.instructions}</p> : null}
        {award.fulfilledAt ? <p>Fulfilled {formatDate(new Date(award.fulfilledAt).toISOString())}</p> : award.kind === 'manual'
          ? <button className="secondary-action" type="button" disabled={!hydrated || busy} onClick={() => void fulfill(award.id)}>Mark gift fulfilled</button> : null}
      </li>)}</ul> : <p className="muted-copy">No rewards earned yet.</p>}
      {page > 1 ? <button className="secondary-action" type="button" onClick={() => setPage(page - 1)}>Previous rewards</button> : null}
      {data.more ? <button className="secondary-action" type="button" onClick={() => setPage(page + 1)}>More rewards</button> : null}
    </> : null}
  </section>;
}

export function ContactReferralLink({id}: {id: string}) {
  const hydrated = useHydrated();
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function loadLink() {
    setLoading(true);
    setError('');
    try {
      const {data, status} = await requestJson<{url?: string}>(`${path}/links/${encodeURIComponent(id)}`, {method: 'POST'});
      if (status >= 400 || !data.url) {
        setError(status === 404 ? 'This contact needs a confirmed email subscription to share a referral link.' : 'The referral link could not be loaded.');
      } else {
        setUrl(data.url);
      }
    } catch {
      setError('The referral link could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  return <section className="panel">
    <h2>Referral link</h2>
    {url ? <label>Shareable referral link <input type="url" value={url} readOnly onFocus={event => event.currentTarget.select()} /></label>
      : <button className="secondary-action" type="button" disabled={!hydrated || loading} onClick={() => void loadLink()}>Show referral link</button>}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
  </section>;
}
