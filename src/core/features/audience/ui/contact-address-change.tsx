import { useState } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { Can } from '@/core/features/auth/ui/permissions';

export type AddressChangeRequest = { id: string; from: string; to: string; reason: string; requestedAt: number; /** Where the reader confirms the new address, when Mango cannot mail them. */ signUpFirst?: string };
const answers: Record<string, string> = {
  moved: 'Done. Letters go to the new address from now on.',
  stop_kept: 'One of these addresses said stop, so mail to both stays off.',
  confirmation_accepted: 'The mail provider took a confirmation for the new address. The move happens when the reader presses its link.',
  confirmation_waiting: 'The confirmation leaves as soon as mail may be sent. The move happens when the reader presses its link.',
  refused_by_owner: 'Refused. Nothing was changed.',
  blocked: 'Mail to one of these addresses is blocked. Nothing was moved.',
  too_many_confirmations: 'The limit on confirmation mail is reached. Try again in an hour.',
  confirm_on_form: 'Mango cannot mail the confirmation itself. Ask the reader to sign up with the new address, then allow the move again.',
};

/** An agent asked to move this reader and could not show enough. The owner decides here. */
export function ContactAddressChange({ change, reload }: { change?: AddressChangeRequest | null; reload: () => Promise<unknown> }) {
  const formatDate = useDateFormatter();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  async function decide(allow: boolean) {
    if (!change) return;
    setBusy(true); setError('');
    try {
      const result = await requestJson<{ outcome?: string; detail?: string }>(`/api/contacts/address-changes/${change.id}`, { method: 'POST', body: JSON.stringify({ allow }) });
      if (result.status >= 400) { setError(result.data.detail ?? 'The address could not be changed.'); return; }
      setMessage(answers[result.data.outcome ?? ''] ?? 'The confirmation could not be sent. Nothing was moved. Check mail in Settings.');
      await reload();
    } catch { setError('The address could not be changed.'); } finally { setBusy(false); }
  }
  if (!change && !message) return null;
  return <Can permission="settings.manage"><section className="panel" aria-label="Address change" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
    <h2>Address change</h2>
    {change ? <>
      <p>An agent asked on {formatDate(new Date(change.requestedAt).toISOString())} to move this reader from <strong>{change.from}</strong> to <strong>{change.to}</strong>.</p>
      <p>{change.reason === 'both-on-list'
        ? 'Both addresses are on the list. Allowing this joins the two readers for good. If either said stop, mail to both stays off.'
        : 'Nothing shows that the message came from the old address. Allow this only if you know it is the same person. Topics, history and paid access move along.'}</p>
      {change.signUpFirst
        ? <p>Not yet: Mango cannot mail a confirmation to {change.to} by itself. First ask the reader to sign up with that address at {change.signUpFirst} and to press the link they get. Then allow the move here. From that sign-up until you allow it, letters go to both addresses.</p>
        : <p className="muted-copy">An address that never confirmed gets a confirmation first.</p>}
      <button type="button" className="primary-action" disabled={busy} onClick={() => void decide(true)}>Allow the move</button>{' '}
      <button type="button" className="secondary-action" disabled={busy} onClick={() => void decide(false)}>Refuse</button>
    </> : null}
    {message ? <p role="status">{message}</p> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
  </section></Can>;
}
