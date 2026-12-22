import { useState, type ReactNode } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { mapFieldErrors, type FieldErrors } from '@/core/app/client/ui/field-errors';
import { senderProfileSchema, type SenderProfile } from '@/core/features/settings/sender-validation';

const fields = [['displayName', 'Business display name', 'text', 200], ['fromEmail', 'From email', 'email', 254], ['replyToEmail', 'Reply-to email', 'email', 254]] as const;
/** `children` are first-run setup's own fields; `before` saves them ahead of the sender, whose save completes setup. */
export function SettingsSenderForm({identity, saved, before, children}: {identity: SenderProfile; saved: () => Promise<unknown>; before?: () => Promise<unknown>; children?: ReactNode}) {
  const [draft, setDraft] = useState(identity), [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>(), [notice, setNotice] = useState<string>(), [errors, setErrors] = useState<FieldErrors>({});
  const check = (field: keyof SenderProfile) => {const parsed = senderProfileSchema.shape[field].safeParse(draft[field]); return parsed.success ? undefined : parsed.error.issues[0].message;};
  async function submit() {
    if (busy) return;
    setError(undefined); setNotice(undefined); setBusy(true);
    try {
      try {await before?.();} catch (cause) {setError(cause instanceof Error ? cause.message : 'These details could not be saved.'); return;}
      const response = await requestJson<{fields?: unknown}>('/api/settings/sender', {method: 'PUT', body: JSON.stringify(draft)});
      if (response.status === 401) {window.location.assign('/signin?reason=session-ended'); return;}
      if (response.status >= 400) {setErrors(mapFieldErrors(response.data.fields, [...fields.map(([key]) => key), 'physicalAddress'])); setError(response.status === 403 ? 'This request was denied. Refresh and sign in again.' : 'Sender details could not be saved. Check every field and try again.'); return;}
      setNotice('Sender details saved. Changed details require a fresh sender check and updated campaign review.'); await saved();
    } catch {setError('Sender details could not be saved. Check your connection and try again.');}
    finally {setBusy(false);}
  }
  return <ValidationForm className="settings-sender-form" onValidSubmit={() => void submit()} serverErrors={errors} aria-busy={busy}>
    <p className="settings-sender-form__intro">Required for every email. Use your business identity. The physical postal address goes in every newsletter's footer: sending waits for it, and everything else works without it.</p>
    <fieldset disabled={busy}><legend className="sr-only">Business sender details</legend>
      {fields.map(([key, label, type, maxLength]) => <label key={key} className={`settings-field settings-field--${key}`} htmlFor={`sender-${key}`}>{label} (required)<Field name={key} label={label} required validate={() => check(key)}><input id={`sender-${key}`} type={type} maxLength={maxLength} value={draft[key]} onChange={event => setDraft({...draft, [key]: event.target.value})} /></Field></label>)}
      <div className="settings-postal-field"><label htmlFor="sender-postal">Physical postal address (needed before sending)</label><Field name="physicalAddress" label="Physical postal address" validate={() => check('physicalAddress')}><textarea id="sender-postal" maxLength={500} rows={3} value={draft.physicalAddress} onChange={event => setDraft({...draft, physicalAddress: event.target.value})} /></Field></div>
      {children}
      <p className="muted-copy">Changing these details clears current sender authentication evidence. Existing approved content keeps its original identity and must match Settings before it can send.</p>
      <button type="submit" className="primary-action">{busy ? 'Saving…' : 'Save sender details'}</button>
    </fieldset>{error ? <p className="inline-error" role="alert">{error}</p> : null}{notice ? <p className="action-notice" role="status">{notice}</p> : null}
  </ValidationForm>;
}
