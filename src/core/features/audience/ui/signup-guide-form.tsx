import { useRef, useState, type FormEvent } from 'react';

const guidePath = '/api/audience/signup/guide';

export function SignupGuideForm({guide, guideUnavailable = false, kioskEnabled, saved}: {
  guide?: {filename: string} | null;
  guideUnavailable?: boolean;
  kioskEnabled: boolean;
  saved: () => Promise<unknown>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function update(file?: File) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const body = file ? new FormData() : undefined;
      if (body && file) body.set('file', file);
      const response = await fetch(guidePath, {method: file ? 'PUT' : 'DELETE', body});
      if (!response.ok) {
        const result = await response.json().catch(() => null) as {detail?: string} | null;
        setError(result?.detail ?? ([400, 413, 415].includes(response.status) ? 'Choose a PDF up to 5 MB.' : 'The guide offer could not be updated.'));
        return;
      }
      if (fileInput.current) fileInput.current.value = '';
      await saved();
      setNotice(file ? 'Signup guide published.' : 'Signup guide withdrawn.');
    } catch { setError('The guide offer could not be updated.'); }
    finally { setBusy(false); }
  }

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    if (file) void update(file);
  }

  return <form className="signup-settings-form" aria-label="Signup guide" onSubmit={publish}>
    <h3>Signup guide</h3>
    <p className="muted-copy">Offer a PDF on your hosted email signup. Readers can download it after they confirm their email subscription.</p>
    {guideUnavailable ? <p className="muted-copy">Signup guides are unavailable while managed relay confirmations are active.</p> : null}
    {kioskEnabled ? <p className="muted-copy">The offer appears when kiosk mode is off.</p> : null}
    {guide ? <p>Current guide: <strong>{guide.filename}</strong></p> : null}
    <div className="signup-settings-form__row">
      <label>Guide PDF (up to 5 MB)<input ref={fileInput} type="file" accept="application/pdf,.pdf" required disabled={busy || guideUnavailable} /></label>
      <button className="secondary-action" type="submit" disabled={busy || guideUnavailable}>{guide ? 'Replace guide' : 'Publish guide'}</button>
    </div>
    {guide ? <button className="secondary-action" type="button" disabled={busy} onClick={() => void update()}>Withdraw guide</button> : null}
    {notice ? <p className="action-notice" role="status">{notice}</p> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
  </form>;
}
