import { localDateTime } from '@/core/app/client/lib/time-zone';
import { timeRemaining } from '@/core/app/client/lib/format';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import type { Step } from '@/core/app/client/lib/types';
import type { CampaignResults } from '../result-model';
import type { FlowKind } from '@/core/features/lifecycle/flow-revisions';
import { flowWords } from './flow-letter';
import { dispositionLabel, pauseWords } from './result-copy';
import { goesOnByItself, stepStateLabel } from '../result-model';

export function StepResults({steps,results,now,awaitingFirstTick=false,flow}:{steps:Step[];results:CampaignResults;now:number;awaitingFirstTick?:boolean;flow?:FlowKind|null}) {
  const formatDate = useDateFormatter();
  return <section className="panel" aria-labelledby="step-results-title">
    <h2 id="step-results-title">Every scheduled step</h2>
    <ol className="step-results">
      {results.steps.map(outcome => {
        const step = steps.find(step => step.id === outcome.stepId);
        if (!step) return null;
        const first = step.dispatchAt ?? step.scheduledAt, deadline = step.dispatchUntil ?? step.sendByAt;
        const closed = Date.parse(deadline) <= now, waits = outcome.counts.some(bucket => bucket.disposition === 'queued');
        return <li key={step.id} data-step-id={step.id}>
          <div className="step-result__head">
            <h3>Step {step.sequence} · {step.channel === 'sms' ? 'SMS' : 'Email'}</h3>
            {flow && !['Cancelled','Failed','Paused'].includes(outcome.state) ? null
              : <p className={`step-result-state status-pill status-pill--${outcome.state.toLowerCase()}`}>{stepStateLabel(outcome)}</p>}
          </div>
          {flow ? <p>{flowWords[flow].when}</p> : <div className="step-result__timing">
            <div>
              <p>{step.scheduleMode === 'recipient-local' ? 'First time zone sends at ' : null}<time dateTime={first}>{formatDate(first)}</time></p>
              {step.scheduleMode === 'recipient-local' ? <p>{localDateTime(step.scheduledAt,step.timezone).replace('T',' at ')} in each recipient's time zone.</p> : null}
              {outcome.state === 'Scheduled' && !(awaitingFirstTick && Date.parse(first)<=now) ? <p className="step-result__countdown">{timeRemaining(first,now)}</p> : null}
            </div>
            <div>
              <p>{step.scheduleMode === 'recipient-local' ? 'Final send window' : 'Send window'}{closed ? ' closed at ' : ' closes at '}<time dateTime={deadline}>{formatDate(deadline)}</time></p>
            </div>
          </div>}
          <div className="step-result__notes">
            {outcome.estimatedCompletionAt?<p>Estimated time to finish handing messages to the provider: <time dateTime={outcome.estimatedCompletionAt}>{formatDate(outcome.estimatedCompletionAt)}</time>. Delivery awaits provider confirmation.</p>:null}
            {outcome.pauses?.map(p => p.reason === 'reconciliation-authority' && !p.resumedAt && step.channel === 'email' && outcome.unclearCount > 0
              ? <p key={p.reason} data-pause-reason={p.reason} data-pause-state="paused">The original mail account is unavailable. Leave the connection to the owner. Recheck this revision if the owner confirms the account is back or matching evidence arrives.</p>
              : <p key={p.reason} data-pause-reason={p.reason} data-pause-state={p.resumedAt?'recovered':waits?'paused':'ended'}>{p.reason==='operator-pause' ? p.resumedAt ? 'Resumed by an operator.' : `Paused by an operator. Use Resume ${flow ? 'series' : 'campaign'} to continue remaining sends.` : <>{p.resumedAt?'Recovered':waits?'Paused':'Was paused'}: {pauseWords(p.reason)}. {p.resumedAt&&p.reason==='company-mail-limit'?'It opened again and sending went on.':waits||p.resumedAt?p.detail:'No copy waits for it any more.'}</>} {p.reason!=='operator-pause'&&p.nextProbeAt&&!p.resumedAt?`Next authenticated reachability probe: ${formatDate(p.nextProbeAt)}.`:''} {p.reason==='provider-outage'?'Reachability recovery does not clear source, sender or provider compliance restrictions.':''}</p>)}
            {outcome.outageNotices?.map(n=><p key={`${n.state}:${n.code}`}>Operator outage notices: {n.count} {n.state==='handoff-unknown'?'with unconfirmed acceptance; no duplicate notice will be sent':n.state==='pending'?'pending a reachable provider and shared send allowance':n.state==='failed'?'failed':n.state==='outcome-unconfirmed'?'with outcome unconfirmed after the lookup window':n.state}. {n.code?`Provider status: ${n.code}.`:''}</p>)}
            {outcome.expiredQueuedCount > 0 ? <p>Queued records remain unsent: {outcome.expiredQueuedCount}. Their closed windows cannot dispatch them.</p> : null}
            {outcome.inFlightCount > 0 ? <p>{outcome.inFlightCount} queued messages are with the provider and awaiting confirmation. A closed window cannot recall them.</p> : null}
            {outcome.outcomesComplete === false ? <p role="status">{outcome.outcomeGaps
              ? <>Incomplete provider handoff records for <strong>{outcome.outcomeGaps}</strong> {outcome.outcomeGaps === 1 ? 'copy' : 'copies'}.</>
              : 'Mango cannot verify handoff records for the full approved audience.'}</p> : null}
            {outcome.unclearCount > 0 ? <p>{outcome.unclearCount === 1 ? '1 copy has' : `${outcome.unclearCount} copies have`} no clear answer from the mail provider. {outcome.unclearCount === 1 ? 'It' : 'Each'} may or may not have arrived. Mango never sends {outcome.unclearCount === 1 ? 'it' : 'them'} again.</p> : null}
            {outcome.state === 'Sent' ? <p>At least one copy was handed to the provider. Only the Delivered count confirms delivery.</p> : null}
            {outcome.failures.map(failure => <p key={`${failure.code}:${failure.detail}`}>Failure: {failure.detail} ({failure.code}) · {failure.count}</p>)}
            {outcome.state === 'Failed' && !outcome.failures.length ? <p>The campaign failed; no recipient failure cause was recorded.</p> : null}
            {outcome.state === 'Paused' && !goesOnByItself(outcome) ? <p>Dispatch is paused. Resume an operator hold above, or resolve the provider or source hold before remaining sends continue.</p> : null}
          </div>
          <dl className="disposition-counts" aria-label={`Step ${step.sequence} recipient outcomes`}>
            {outcome.counts.filter(bucket => bucket.count > 0).map(bucket => <div key={`${bucket.disposition}:${bucket.reason}`} data-disposition={bucket.disposition} data-skip-reason={bucket.reason ?? undefined}>
              <dt>{dispositionLabel(bucket)}</dt><dd>{bucket.count}</dd>
            </div>)}
          </dl>
          {outcome.complainedCount || outcome.suppressedCount ? <div className="step-result__notes">
            {outcome.complainedCount ? <p>Complaints: {outcome.complainedCount}</p> : null}
            {outcome.suppressedCount ? <p>Suppressions: {outcome.suppressedCount}</p> : null}
          </div> : null}
        </li>;
      })}
    </ol>
  </section>;
}
