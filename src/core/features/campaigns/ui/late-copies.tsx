import { useState } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { usePermissions } from '@/core/features/auth/ui/permissions';
import type { LateLetter } from '@/core/features/lifecycle/late-copies';

/** Copies that cannot leave in time, and the one yes that reaches everybody. */
export function LateCopies({ letter, reload }: { letter: LateLetter; reload: () => Promise<unknown> }) {
  const { can } = usePermissions();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const { later } = letter;
  const allow = async () => {
    setBusy(true); setError('');
    try {
      const response = await requestJson<{ status?: string; detail?: string }>(`/api/campaigns/${letter.campaignId}/reapprove`, { method: 'POST',
        body: JSON.stringify({ revisionId: letter.revisionId, idempotencyKey: crypto.randomUUID(), laterSendBy: { stepId: letter.stepId, at: later!.at } }) });
      if (response.status >= 300) throw new Error(response.data.detail ?? 'The later send-by time was not saved.');
      await reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The change could not be confirmed. Reload the page.'); }
    finally { setBusy(false); }
  };
  return <section className="panel notice-warning" aria-label="Copies that cannot leave in time">
    <h2>{later ? letter.wouldMiss ? 'Not everybody can get this letter in time' : 'Not everybody may get this letter in time' : 'The send-by time passed'}</h2>
    <p>{letter.says}</p>
    {!later ? <p>Mango adds them to the readers who never got this letter, below. To write to them, save them as a segment there.</p>
      : can('campaign.approve') ? <>
        <p>Only the send-by time changes. The approved text and readers stay as they are, and nobody gets a second copy.</p>
        <button type="button" className="primary-action" disabled={busy} onClick={() => void allow()}>{busy ? 'Saving…' : `Send until ${later.words}`}</button>
      </> : <p>A Manager, Admin or Owner can allow that time here.</p>}
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
  </section>;
}
