import type {ComponentProps} from 'react';
import {Can} from '@/core/features/auth/ui/permissions';
import { useState } from 'react';
import { requestJson } from '@/core/app/client/lib/api';

function CampaignSendControlsContent({ campaignId, state, operatorPaused, inFlow, reload }: {
  campaignId: string; state: string; operatorPaused: boolean; /** A held letter holds its whole flow. */ inFlow: boolean; reload: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const action = operatorPaused ? 'resume' : 'pause';
  if (!operatorPaused && !['scheduled', 'dispatching'].includes(state)) return null;
  const apply = async () => {
    setBusy(true); setError('');
    try {
      const response = await requestJson<{status?: string}>(`/api/campaigns/${campaignId}/${action}`, {method: 'POST'});
      if (response.status >= 300) throw new Error('The campaign changed. Reload its saved status before trying again.');
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The change could not be confirmed. Reload the campaign.'); }
    finally { setBusy(false); }
  };
  return <section className="panel" aria-label="Pause and resume sending">
    <h2>{operatorPaused ? 'Sending paused by an operator' : inFlow ? 'Pause the whole series' : 'Pause sending'}</h2>
    <p>{inFlow ? operatorPaused
      ? 'Nobody gets any letter of this series until you resume. A letter that waits too long is then not sent.'
      : 'This holds every letter of the series, not only this one. Nobody gets any of them until you resume here. A letter that waits too long is then not sent. Messages already with the provider keep their outcomes.'
      : operatorPaused
      ? 'Remaining sends stay on hold until you resume. Consent, suppression, frequency protection and send-by deadlines are checked again. Other provider or source holds still apply.'
      : 'Put all remaining steps on hold. Messages already with the provider keep their outcomes. Pausing does not extend send-by deadlines.'}</p>
    <button type="button" className="secondary-action" disabled={busy} onClick={() => void apply()}>
      {busy ? 'Saving…' : `${operatorPaused ? 'Resume' : 'Pause'} ${inFlow ? 'series' : 'campaign'}`}
    </button>
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
  </section>;
}

export function CampaignSendControls(props:ComponentProps<typeof CampaignSendControlsContent>) {return <Can permission="campaign.approve"><CampaignSendControlsContent {...props}/></Can>;}
