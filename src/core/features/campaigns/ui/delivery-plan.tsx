import { localDateTime } from '@/core/app/client/lib/time-zone';
import { titleCase } from '@/core/app/client/lib/format';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import type { ProposalStep, Step } from '@/core/app/client/lib/types';
import type { FlowKind } from '@/core/features/lifecycle/flow-revisions';
import { flowWords } from './flow-letter';

type DeliveryStep = Step | ProposalStep;

export function DeliveryPlan({ steps, flow }: { steps: DeliveryStep[]; flow?: FlowKind | null }) {
  const formatDate = useDateFormatter();
  return (
    <section className="panel" aria-labelledby="delivery-plan-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Channel & timing</p>
          <h2 id="delivery-plan-title">Resolved delivery plan</h2>
        </div>
      </div>
      <div className="delivery-plan">
        {steps.length ? (
          steps.map((step) => (
            <div key={step.id}>
              <strong>{titleCase(step.channel)}</strong>
              {flow ? <p>{flowWords[flow].when}</p> : step.scheduleMode === 'recipient-local' ? <>
                <p>{localDateTime(step.scheduledAt,step.timezone).replace('T',' at ')} in each recipient's time zone</p>
                <small>Local deadline {localDateTime(step.sendByAt,step.timezone).replace('T',' at ')}. Fallback zone {step.timezone}.</small>
                {step.dispatchAt ? <small>First handoff scheduled for <time dateTime={step.dispatchAt}>{formatDate(step.dispatchAt)}</time>.</small> : null}
              </> : <>
                <time dateTime={step.scheduledAt}>{formatDate(step.scheduledAt)}</time>
                <small>Send by {formatDate(step.sendByAt)}</small>
              </>}
              {!flow && 'whyThisTime' in step ? <p>{step.whyThisTime}</p> : null}
              {step.claimsUnavailable?<p role="alert">{step.claimsUnavailable}</p>:null}
            </div>
          ))
        ) : (
          <p className="muted-copy">No saved steps are available.</p>
        )}
      </div>
    </section>
  );
}
