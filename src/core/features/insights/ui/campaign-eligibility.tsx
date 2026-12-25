import { useEffect } from 'react';
import { useResource } from '@/core/app/client/lib/use-resource';
import type { Revision } from '@/core/app/client/lib/types';
import type { CampaignEligibility } from '../campaign-eligibility';

export function EmailEligibility({revision}: {revision: Revision}) {
  const {campaignId, id: revisionId} = revision;
  const query = new URLSearchParams({eligibilityRevisionId: revisionId});
  const {data, error, reload} = useResource<CampaignEligibility>(`/api/campaigns/${encodeURIComponent(campaignId)}/results?${query}`);
  const pending = data?.steps.some(step => step.pending > 0);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void reload(), 20_000);
    return () => clearInterval(timer);
  }, [pending, reload]);

  return <section className="panel" aria-labelledby="eligibility-title">
    <h2 id="eligibility-title">Email eligibility</h2>
    {error ? <p>Eligibility history is unavailable.</p> : !data ? <p>Loading eligibility…</p> : <>
      <p>Revision {revision.version} · Readers eligible at approval: <strong>{data.atApproval ?? 'Unknown'}</strong></p>
      <p>Each approved reader counts once per step. We record the first exclusion or successful check before handoff. A provider can still reject the message.</p>
      {data.steps.map(step => <div key={step.sequence}>
        <h3>Step {step.sequence}</h3>
        <p>Eligible at dispatch: <strong>{step.atDispatch ?? 'Unknown'}</strong> · Provider acceptances recorded: {step.recordedAcceptances ?? 'Unknown'}</p>
        {!step.complete && (step.pending && step.unknown !== null
          ? <p>{step.checked} of {step.checked + step.unknown} copies checked so far. Each one is checked just before it leaves.</p>
          : <p>{step.pending ? 'Dispatch unfinished.' : 'Incomplete history.'} Recorded decisions: {step.checked}. {step.unknown === null ? 'The approval total could not be verified.' : `Missing decisions: ${step.unknown}.`}</p>)}
        {step.observed && <dl className="disposition-counts">
          <div><dt>Passed checks</dt><dd>{step.observed.eligible}</dd></div>
          <div><dt>Permission, suppression or preferences</dt><dd>{step.observed.permission}</dd></div>
          <div><dt>No longer in audience</dt><dd>{step.observed.membership}</dd></div>
          <div><dt>Other exclusions</dt><dd>{step.observed.other}</dd></div>
        </dl>}
      </div>)}
    </>}
  </section>;
}
