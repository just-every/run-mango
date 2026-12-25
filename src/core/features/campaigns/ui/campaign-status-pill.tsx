import { campaignStateLabel, goesOnByItself, stepStateLabel } from '../result-model';
import type { CampaignResults } from '../result-model';
import type { FlowKind } from '@/core/features/lifecycle/flow-revisions';
import { flowWords } from './flow-letter';

export function CampaignStatusPill({ state, results, lastOutcome, flow }: { state: string; results?: CampaignResults; lastOutcome?: string | null; flow?: FlowKind | null }) {
  // A letter of a flow stays open for whoever joins next. "Sending" would read as going to the list now.
  if (flow && ['scheduled', 'dispatching'].includes(state)) return <span className="status-pill status-pill--scheduled">{flowWords[flow].label}</span>;
  const sent = results?.steps.some(step => step.state === 'Sent') ?? ['handed-off', 'accepted', 'delivered', 'bounced'].includes(lastOutcome ?? '');
  // The campaign itself stays open for a late answer. Nothing of it is left to send.
  const unclear = state === 'dispatching' && results?.steps.every(step => !['Scheduled', 'Sending', 'Paused'].includes(step.state)) ? results.steps.reduce((sum, step) => sum + step.unclearCount, 0) : 0;
  const limited = state === 'paused' && results?.steps.find(goesOnByItself);
  if (limited) return <span className="status-pill status-pill--scheduled">{stepStateLabel(limited)}</span>;
  if (unclear) return <span className="status-pill status-pill--unclear">{stepStateLabel({ state: 'Unclear', unclearCount: unclear })}</span>;
  return <span className={`status-pill status-pill--${state}`}>{state === 'completed' && sent ? 'Sent' : campaignStateLabel(state)}</span>;
}
