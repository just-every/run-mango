import { SignupSettingsForm } from './signup-settings-form';
import { SignupGuideForm } from './signup-guide-form';
import { useRef, useState } from 'react';

import { useResource } from '@/core/app/client/lib/use-resource';

type SignupToolsData = {
  url: string;
  embed: string;
  consentText: string;
  frequencyDisclosure: string;
  embedOrigins: string[];
  challengeEnabled:boolean;
  kioskEnabled:boolean;
  kioskDeviceLabel:string;
  popupDismissDays: number | null;
  popupChallengeEnabled: boolean;
  challengeConfigured: boolean;
  popupEmbed: string | null;
  guide?: {filename: string} | null;
  guideUnavailable?: boolean;
};

function publicHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

function isLoopback({ hostname }: URL) {
  return hostname === 'localhost' || hostname === 'localhost.' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

export function AudienceSignupTools() {
  const { data, error, loading, reload } = useResource<SignupToolsData>('/api/audience/signup');
  const snippet = useRef<HTMLTextAreaElement>(null);
  const popupSnippet = useRef<HTMLTextAreaElement>(null);
  const [copyMessage, setCopyMessage] = useState<string>();
  const [popupCopyMessage, setPopupCopyMessage] = useState<string>();

  if (loading && !data) return <section className="panel audience-signup-tools"><p className="eyebrow">Public sign-up</p><h2>Hosted form and embed</h2><p className="muted-copy">Loading the configured public form…</p></section>;
  if (!data) return <section className="panel audience-signup-tools" role="alert"><p className="eyebrow">Public sign-up</p><h2>Hosted form and embed</h2><p>{error ?? 'The configured public form could not be loaded.'}</p></section>;

  const url = publicHttpUrl(data.url);
  if (!url || !data.embed) return <section className="panel audience-signup-tools" role="alert"><p className="eyebrow">Public sign-up</p><h2>Hosted form and embed</h2><p>The server did not return a valid public form URL and embed snippet.</p></section>;
  const localOnly = isLoopback(url);
  const popupEmbed = data.popupEmbed;

  const copySnippet = async (value: string, field: HTMLTextAreaElement | null, setMessage: (message?: string) => void) => {
    setMessage(undefined);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(value);
      setMessage('Embed snippet copied.');
    } catch {
      field?.focus();
      field?.select();
      setMessage('The snippet is selected. Copy it from the text field.');
    }
  };

  return (
    <section className="panel audience-signup-tools" aria-labelledby="signup-tools-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Public sign-up</p>
          <h2 id="signup-tools-title">{localOnly ? 'Local form and embed' : 'Hosted form and embed'}</h2>
        </div>
        <a className="secondary-action" href={url.href} target="_blank" rel="noreferrer">{localOnly ? 'Open local form' : 'Open hosted form'}</a>
      </div>
      <p className="muted-copy audience-signup-tools__note">This form records affirmative consent. Guide signups and returning unsubscribers always require email confirmation. Other email signups on this form follow your opt-in setting.</p>
      <div className="audience-signup-grid">
        <dl className="audience-signup-details">
          <div><dt>{localOnly ? 'Local form URL' : 'Public form URL'}</dt><dd className="audience-signup-url"><a href={url.href} target="_blank" rel="noreferrer">{url.href}</a></dd></div>
          <div><dt>Consent text shown on the form</dt><dd><blockquote className="audience-signup-quote">{data.consentText}</blockquote></dd></div>
        </dl>
        <div className="audience-signup-embed">
          {localOnly ? <p id="local-embed-note" className="notice-note">
            <strong>This address works only on this computer.</strong> For real visitors, <a href="https://run-mango.com/docs/hosting" target="_blank" rel="noreferrer">put Mango online</a>, then copy the embed snippet from the hosted Audience page.
          </p> : null}
          <label className="audience-signup-snippet">
            <span>Embed snippet</span>
            <textarea ref={snippet} readOnly rows={3} value={data.embed}
              aria-label={localOnly ? 'Local signup iframe embed snippet' : 'Hosted signup iframe embed snippet'}
              aria-describedby={localOnly ? 'local-embed-note' : undefined} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <div className="audience-signup-actions">
            <button className="secondary-action" type="button" aria-describedby={localOnly ? 'local-embed-note' : undefined} onClick={() => void copySnippet(data.embed, snippet.current, setCopyMessage)}>Copy embed snippet</button>
            {copyMessage ? <p role="status" aria-live="polite">{copyMessage}</p> : null}
          </div>
        </div>
      </div>
      <SignupSettingsForm challengeEnabled={data.challengeEnabled} kioskEnabled={data.kioskEnabled} kioskDeviceLabel={data.kioskDeviceLabel} frequencyDisclosure={data.frequencyDisclosure} embedOrigins={data.embedOrigins} popup={{dismissDays:data.popupDismissDays, challengeEnabled:data.popupChallengeEnabled, challengeConfigured:data.challengeConfigured}} saved={reload} />
      {popupEmbed ? <section className="signup-settings-form" aria-labelledby="exit-intent-popup-title">
        <label className="audience-signup-snippet">
          <span>Popup script</span>
          <textarea ref={popupSnippet} readOnly rows={3} value={popupEmbed} onFocus={(event) => event.currentTarget.select()} />
        </label>
        <div className="audience-signup-actions">
          <button className="secondary-action" type="button" onClick={() => void copySnippet(popupEmbed, popupSnippet.current, setPopupCopyMessage)}>Copy popup script</button>
          {popupCopyMessage ? <p role="status">{popupCopyMessage}</p> : null}
        </div>
      </section> : data.popupDismissDays != null ? <p className="muted-copy">Save an allowed embed origin to get the popup script.</p> : null}
      <SignupGuideForm guide={data.guide} guideUnavailable={Boolean(data.guideUnavailable)} kioskEnabled={data.kioskEnabled} saved={reload} />
    </section>
  );
}
