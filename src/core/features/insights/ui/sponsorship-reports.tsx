import { useState } from 'react';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';
import type { SponsoredIssue, SponsorshipReport } from '../sponsorship-report';

const reportsPath = '/api/insights/sponsorships';

function SponsorClickReport({ id }: { id: string }) {
  const path = `${reportsPath}/${encodeURIComponent(id)}`;
  const { data, error } = useResource<SponsorshipReport>(path);
  if (!data) return <LoadState error={error} />;
  return <div className="detail-actions">
    <p>Recorded human clicks <strong>{data.clicks.toLocaleString()}</strong></p>
    <a className="secondary-action" href={`${path}?format=csv`}>Download sponsor report CSV</a>
  </div>;
}

export function SponsorshipReports() {
  const { data, error } = useResource<{ issues: SponsoredIssue[] }>(reportsPath);
  const [selected, setSelected] = useState('');
  if (data?.issues.length === 0) return null;
  const id = data?.issues.find(issue => issue.id === selected)?.id ?? data?.issues[0]?.id;
  return <section className="panel" aria-labelledby="sponsorship-reports-title">
    <h2 id="sponsorship-reports-title">Newsletter sponsorship reports</h2>
    {!data ? <LoadState error={error} /> : id ? <>
      <label>Sponsored issue
        <select value={id} onChange={event => setSelected(event.target.value)}>
          {data.issues.map(issue => <option key={issue.id} value={issue.id}>{issue.issueName} · {issue.sponsorName}</option>)}
        </select>
      </label>
      <SponsorClickReport key={id} id={id} />
    </> : null}
  </section>;
}
