import { useState } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { mapFieldErrors, type FieldErrors } from '@/core/app/client/ui/field-errors';

export function SignupSettingsForm({frequencyDisclosure, embedOrigins, kioskEnabled=false, kioskDeviceLabel='', challengeEnabled=true, popup, saved}: {
  frequencyDisclosure: string;
  embedOrigins: string[];
  kioskEnabled?: boolean;
  kioskDeviceLabel?: string;
  challengeEnabled?: boolean;
  popup?: {dismissDays: number | null; challengeEnabled: boolean; challengeConfigured: boolean};
  saved: () => Promise<unknown>;
}) {
  const [value, setValue] = useState(frequencyDisclosure), [busy, setBusy] = useState(false), [errors, setErrors] = useState<FieldErrors>({});
  const [challenge,setChallenge]=useState(challengeEnabled);
  const [kiosk,setKiosk]=useState(kioskEnabled),[deviceLabel,setDeviceLabel]=useState(kioskDeviceLabel);
  const [origins, setOrigins] = useState(embedOrigins.join('\n'));
  const [popupEnabled, setPopupEnabled] = useState(popup?.dismissDays != null);
  const [dismissDays, setDismissDays] = useState(String(popup?.dismissDays ?? 7));
  const [popupChallenge, setPopupChallenge] = useState(popup?.challengeEnabled ?? true);
  const [notice, setNotice] = useState(''), [error, setError] = useState('');
  const validate = () => value.trim().length < 3 ? 'Describe how often subscribers will receive the newsletter.' : value.trim().length > 200 ? 'Use at most 200 characters.' : /[<>\u0000-\u001f\u007f]/u.test(value) ? 'Use plain text without markup or control characters.' : undefined;
  const save = async () => {
    if (busy) return; setBusy(true); setError(''); setNotice('');
    try {const response = await requestJson<{fields?:unknown}>('/api/audience/signup', {method:'PUT', body:JSON.stringify({frequencyDisclosure:value,challengeEnabled:challenge,kioskEnabled:kiosk,kioskDeviceLabel:deviceLabel,embedOrigins:origins.split(/\r?\n/).map(origin=>origin.trim()).filter(Boolean),...(popup ? {popupDismissDays: popupEnabled ? Number(dismissDays) : null} : {}),...(popup && popupChallenge !== popup.challengeEnabled ? {popupChallengeEnabled:popupChallenge} : {})})});
      if(response.status >= 400) {setErrors(mapFieldErrors(response.data.fields, ['frequencyDisclosure','embedOrigins','kioskDeviceLabel','popupDismissDays'])); setError('Signup settings could not be saved. Check the field and your permission to change verification.'); return;}
      await saved(); setNotice('Signup settings saved. New subscribers will see this frequency before giving consent.');
    } catch {setError('Signup settings could not be saved. Check your connection and try again.');} finally {setBusy(false);}
  };
  return (
    <ValidationForm className="signup-settings-form" aria-label="Signup-form settings" onValidSubmit={() => void save()} serverErrors={errors}>
      <h3>Signup-form settings</h3>
      <div className="signup-settings-form__row">
        <label>Newsletter frequency (required)<Field name="frequencyDisclosure" label="Newsletter frequency" required validate={validate}><input value={value} onChange={event => setValue(event.target.value)} disabled={busy} maxLength={200} /></Field></label>
        <button className="secondary-action" type="submit" disabled={busy}>Save signup settings</button>
      </div>
      <label><input type="checkbox" checked={challenge} onChange={event=>setChallenge(event.target.checked)} disabled={busy||kiosk}/> Require verification (Owner or Admin changes this)</label>
      <label><input type="checkbox" checked={kiosk} onChange={event=>{setKiosk(event.target.checked);if(event.target.checked)setChallenge(true);}} disabled={busy}/> Kiosk or event form</label>
      <p className="muted-copy">For a shared tablet: every visitor is verified and the form clears after each signup.</p>
      <label>Device or event label<Field name="kioskDeviceLabel" label="Device or event label" required={kiosk}><input value={deviceLabel} onChange={event=>setDeviceLabel(event.target.value)} maxLength={100} disabled={busy} placeholder="Market stall tablet" /></Field></label>
      <label>Allowed embed origins<Field name="embedOrigins" label="Allowed embed origins"><textarea rows={3} value={origins} onChange={event=>setOrigins(event.target.value)} disabled={busy} placeholder="https://www.example.com" /></Field></label>
      <p className="muted-copy">One exact HTTP or HTTPS origin per line, without a path or wildcard. Leave empty to refuse outside framing. Removing an origin blocks new loads there.</p>
      {popup ? <>
        <h3 id="exit-intent-popup-title">Desktop exit-intent popup</h3>
        <label><input type="checkbox" checked={popupEnabled} onChange={event=>setPopupEnabled(event.target.checked)} disabled={busy} /> Enable desktop exit-intent popup</label>
        {popupEnabled ? <><label>Days to hide after dismissal<Field name="popupDismissDays" label="Days to hide after dismissal" required
          validate={() => /^\d+$/.test(dismissDays) && Number(dismissDays) >= 1 && Number(dismissDays) <= 365 ? undefined : 'Enter a whole number from 1 to 365.'}>
          <input type="number" min={1} max={365} step={1} value={dismissDays} onChange={event=>setDismissDays(event.target.value)} disabled={busy} />
        </Field></label>
        <label><input type="checkbox" checked={popupChallenge} onChange={event=>setPopupChallenge(event.target.checked)} disabled={busy} /> Require visitor verification on the popup</label>
        {popupChallenge && !popup.challengeConfigured ? <p role="alert">Configure both Turnstile keys before the popup can accept signups.</p> : null}</> : null}
        <p className="muted-copy">Install the popup script on an allowed site. It opens when a desktop pointer leaves through the top of the page. When someone submits, Mango requests email confirmation and hides the popup in that browser.</p>
      </> : null}
      <p className="muted-copy">Changing the frequency updates the consent disclosure for new requests. Existing consent evidence keeps the exact disclosure originally accepted.</p>
      {notice ? <p className="action-notice" role="status">{notice}</p> : null}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
    </ValidationForm>
  );
}
