import { Link } from '@tanstack/react-router';
import type { FlowKind } from '@/core/features/lifecycle/flow-revisions';
import { flowAudience } from '../audience-summary';

/** What the pages say of a letter of a flow. Its saved send time is only the moment the flow began. */
export const flowWords: Record<FlowKind, { label: string; who: string; when: string; panel: string }> = {
  welcome: { label: 'Welcome series', who: 'Only to new people as they join', panel: 'Delegate welcome sending',
    when: 'No fixed send time. Each new person gets the first letter right after they confirm, and each later letter after its wait.' },
  customer: { label: 'Customer flow', who: 'Only to customers it starts for', panel: 'Reasons to write to customers',
    when: 'No fixed send time. Each customer gets it a set time after the event or date that starts the flow.' },
};

export function FlowNotice({ flow, state }: { flow: FlowKind; state: string }) {
  const { label, panel } = flowWords[flow], kind = label.toLowerCase();
  return <p className="notice-note" role="note">{state === 'cancelled' ? `This letter was part of a ${kind} that has stopped. Nobody new gets it.`
    : <>This letter is part of a {kind}. {flowAudience[flow]} The owner sees and stops the {kind} in <Link className="text-link" to="/app/flows">Flows</Link>, under {panel}.</>}</p>;
}
