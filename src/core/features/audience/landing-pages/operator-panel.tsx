import { useState } from 'react';
import { useResource } from '@/core/app/client/lib/use-resource';
import { requestJson } from '@/core/app/client/lib/api';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { usePermissions } from '@/core/features/auth/ui/permissions';
import { uploadCampaignImage } from '@/core/features/campaign-assets/ui/upload';
import { landingSlug, landingTemplates } from './model';

const formId = 'publish-signup-landing-page';
const endpoint = '/api/audience/landing-pages';
type Template = keyof typeof landingTemplates;
type PageSummary = { slug: string; title: string; template: Template; url: string; published: boolean; held?: boolean };

export function LandingPagesPanel() {
  const { data, error: loadError, loading, reload } = useResource<{pages: PageSummary[]; downloadsAvailable?: boolean}>(endpoint);
  const downloadsAvailable = data?.downloadsAvailable ?? true;
  const { role } = usePermissions();
  const [template, setTemplate] = useState<Template>('waitlist');
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const canDisableVerification = role === 'owner' || role === 'admin';

  async function publish(form: HTMLFormElement) {
    if (busy) return;
    const body = new FormData(form);
    const image = body.get('image');
    if (!(image instanceof File) || !image.size) {
      setError('Choose an image for the page and social shares.');
      return;
    }
    const file = body.get('download');
    if (file instanceof File && !file.size) body.delete('download');
    body.delete('image');
    body.set('challengeEnabled', canDisableVerification && !body.has('challengeEnabled') ? 'false' : 'true');
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const asset = await uploadCampaignImage(image,image.name);
      body.set('imageSha256',asset.sha256);
      const response = await fetch(endpoint, { method: 'POST', headers: { Accept: 'application/json' }, body });
      if (response.status === 401) window.dispatchEvent(new Event('mango-session-lost'));
      if (!response.ok) {
        const result = await response.json().catch(() => null) as {detail?: string} | null;
        setError(result?.detail ?? 'The signup page could not be published.');
        return;
      }
      form.reset();
      setSlug('');
      setTemplate('waitlist');
      await reload();
      setNotice('Signup page published.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The signup page could not be published.');
    } finally {
      setBusy(false);
    }
  }

  async function unpublish(page: PageSummary) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await requestJson(`${endpoint}/${page.slug}`,{method:'DELETE'});
      if (response.status !== 200) throw new Error('The signup page could not be unpublished.');
      await reload();
      setNotice(`Unpublished ${page.title}.`);
    } catch {
      setError('The signup page could not be unpublished.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel" aria-labelledby="signup-landing-heading">
    <h2 id="signup-landing-heading">Signup landing pages</h2>
    <p className="muted-copy">Publish a page on this Mango deployment. Visitors confirm by email before subscribing or receiving an attached PDF.</p>
    {loading && !data ? <p>Loading signup pages…</p> : null}
    {loadError ? <p role="alert">{loadError}</p> : null}
    {data?.pages.length ? <ul>{data.pages.map(page => <li key={page.slug}>
      {page.held ? <span>{page.title} (on hold)</span> : page.published ? <a href={page.url} target="_blank" rel="noreferrer">{page.title}</a> : <span>{page.title} (unpublished)</span>}
      {' · '}{landingTemplates[page.template].label}
      {page.published ? <> {' '}<button type="button" className="secondary-action" aria-label={`Unpublish ${page.title}`} disabled={busy} onClick={() => void unpublish(page)}>Unpublish</button></> : null}
    </li>)}</ul> : null}
    <ValidationForm className="signup-settings-form" aria-label="Publish a signup landing page" id={formId} onValidSubmit={() => { const form = document.forms.namedItem(formId); if (form) void publish(form); }}>
      <label>Template<Field name="template" label="Template" required>
        <select name="template" value={template} onChange={event => setTemplate(event.currentTarget.value as Template)}>
          {Object.entries(landingTemplates).map(([value, item]) => <option value={value} key={value} disabled={!downloadsAvailable && value === 'lead-magnet'}>{item.label}</option>)}
        </select>
      </Field></label>
      <label>Page title<Field name="title" label="Page title" required><input name="title" maxLength={120} required /></Field></label>
      <label>Page slug<Field name="slug" label="Page slug" required validate={() => landingSlug.safeParse(slug).success ? undefined : 'Use lowercase letters, numbers and single hyphens.'}>
        <input name="slug" value={slug} onChange={event => setSlug(event.currentTarget.value)} maxLength={70} required />
      </Field></label>
      <label>Description<Field name="description" label="Description" required><textarea name="description" maxLength={1200} rows={3} required /></Field></label>
      <label>Privacy policy URL<Field name="privacyUrl" label="Privacy policy URL" required><input type="url" name="privacyUrl" maxLength={500} required /></Field></label>
      <label>Social-share image<Field name="image" label="Social-share image" required><input type="file" name="image" accept="image/png,image/jpeg,image/gif,image/webp" required /></Field></label>
      {!downloadsAvailable ? <p className="muted-copy">Confirmation PDF downloads are unavailable while managed relay confirmations are active.</p> : null}
      <label>Confirmation download (PDF, {template === 'lead-magnet' ? 'required' : 'optional'})
        <Field name="download" label="Confirmation download" required={downloadsAvailable && template === 'lead-magnet'}><input type="file" name="download" accept="application/pdf,.pdf" required={downloadsAvailable && template === 'lead-magnet'} disabled={!downloadsAvailable} /></Field>
      </label>
      {canDisableVerification ? <label><input type="checkbox" name="challengeEnabled" defaultChecked /> Require signup verification</label> : null}
      <button type="submit" className="primary-action" disabled={busy}>{busy ? 'Saving…' : 'Publish signup page'}</button>
    </ValidationForm>
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
  </section>;
}
