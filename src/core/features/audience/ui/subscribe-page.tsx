import {KioskSignupPage} from './kiosk-signup-page';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { mapFieldErrors, type FieldErrors } from '@/core/app/client/ui/field-errors';
import { useEffect, useRef, useState } from 'react';

import { requestJson } from '@/core/app/client/lib/api';
import { SignupChallenge } from './signup-challenge';
import { StandaloneFrame } from '@/core/app/client/ui/standalone-frame';
import { Art } from '@/core/features/site/drawings/Art';
import { Envelope } from '@/core/features/site/drawings/Envelope';

export type SubscribeInfo = {
  sms?: {sender:string;brand:string;programme:string;frequency:string;jurisdiction:string;consentText:string;disclosure:string};
  kioskEnabled?:boolean;
  kioskDeviceLabel?:string;
  sender: string;
  consentText: string;
  frequencyDisclosure: string;
  disclosure: string;
  privacyNote: string;
  turnstileSiteKey?: string;
  guide?: { filename: string } | null;
};

type ApiMessage = {
  status?: string;
  error?: string;
  detail?: string;
  fields?: unknown;
};

export function SubscribePage({info}:{info:SubscribeInfo}) {
  return info.kioskEnabled?<KioskSignupPage info={info}/>:<NewsletterSubscribePage info={info}/>;
}

function NewsletterSubscribePage({ info }: { info: SubscribeInfo }) {
  const [channel,setChannel]=useState<'email'|'sms'>('email');
  const [phone,setPhone]=useState(''),[timeZone,setTimeZone]=useState('');
  const sms=channel==='sms'&&info.sms;
  const disclosure=sms?info.sms!.disclosure:info.disclosure, consentText=sms?info.sms!.consentText:info.consentText;
  const [challenge, setChallenge] = useState('');
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [givenName, setGivenName] = useState('');
  const [familyName, setFamilyName] = useState('');
  const [profileStep, setProfileStep] = useState(false);
  const profileTitle = useRef<HTMLHeadingElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const previousProfileStep = useRef(false);
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const guide = sms ? null : info.guide;

  useEffect(() => {setReady(true);if(info.sms&&new URLSearchParams(window.location.search).get('channel')==='sms')setChannel('sms');}, [info.sms]);
  useEffect(() => {
    if (previousProfileStep.current === profileStep) return;
    previousProfileStep.current = profileStep;
    if (profileStep) profileTitle.current?.focus();
    else emailInput.current?.focus();
  }, [profileStep]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    setError(undefined);
    const name = guide ? [givenName.trim(), familyName.trim()].filter(Boolean).join(' ') : displayName.trim();
    try {
      const response = await requestJson<ApiMessage>(sms?'/subscribe/sms':'/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          ...(sms?{phone:phone.trim(),timeZone}:{email:email.trim()}),
          ...(name ? { displayName: name } : {}),
          consent,
          website,
          disclosure,
          ...(info.turnstileSiteKey ? {'cf-turnstile-response':challenge} : {}),
        }),
      });
      if (response.status === 202 && response.data.status === 'confirmation-required') {
        setMessage(sms ? 'Request received. Open the confirmation text and reply as it asks. It arrives during the permitted local hours for your number.' :
          guide ? 'Request received. If we send a confirmation email, open it and press Confirm subscription to download your guide.' :
            'Request received. If we send a confirmation email, press Confirm subscription in that email.');
        return;
      }
      const fieldErrors = mapFieldErrors(response.data.fields, ['email','phone','timeZone','displayName','consent']);
      if (fieldErrors.email || fieldErrors.consent) setProfileStep(false);
      setErrors(fieldErrors);
      setError(response.status === 429 ? 'Too many signups right now. Please try again in a few minutes.' : response.data.detail?.trim() || response.data.error?.replaceAll('_', ' ') || 'The request could not be completed. Review the form and try again.');
    } catch {
      setError('The request result could not be confirmed. Try again after checking your connection.');
    } finally {
      setBusy(false);
      setChallenge('');
      setChallengeAttempt(attempt=>attempt+1);
    }
  };

  const success = message ? (
    <div className="subscribe-success">
      <p className="subscribe-confirmation" role="status">{message}</p>
      <Art label="An envelope with a Mango stamp, postmarked yes" className="subscribe-success-art">
        <Envelope className="subscribe-success-envelope" seed={71} postmark={{ rim: 'YES' }} lines={false} />
      </Art>
    </div>
  ) : null;

  return (
    <StandaloneFrame className="subscribe-page" card={{ w: 576, h: 720, seed: 67, children: (
      <section className="message-card subscribe-card" aria-labelledby="subscribe-title">
        <p className="eyebrow">{info.sender}</p>
        <h1 id="subscribe-title" className="standalone-title">{sms?info.sms!.programme:'Get the newsletter'}</h1>
        <p>{sms?info.sms!.frequency:info.frequencyDisclosure}</p>
        <p className="subscribe-privacy-note">{sms?'Your phone number, recipient time zone and consent evidence are stored by this operator.':info.privacyNote}</p>
        {guide ? <p>Confirm your email subscription to download <strong>{guide.filename}</strong>.</p> : null}
        {guide && success ? success : <ValidationForm className="subscribe-form standalone-form" onValidSubmit={() => {
          if (guide && !profileStep) { setMessage(undefined); setError(undefined); setProfileStep(true); }
          else void submit();
        }} serverErrors={errors}>
          {guide && profileStep ? <>
            <h2 ref={profileTitle} tabIndex={-1}>Add your name (optional)</h2>
            <label>Given name<Field name="givenName" label="Given name"><input name="givenName" autoComplete="given-name" maxLength={99} value={givenName} onChange={event => setGivenName(event.currentTarget.value)} disabled={busy} /></Field></label>
            <label>Family name<Field name="familyName" label="Family name"><input name="familyName" autoComplete="family-name" maxLength={99} value={familyName} onChange={event => setFamilyName(event.currentTarget.value)} disabled={busy} /></Field></label>
            <button className="secondary-action" type="button" disabled={busy} onClick={() => {setProfileStep(false); setChallenge(''); setError(undefined);}}>Back to email</button>
          </> : <>
          {info.sms?<label>Channel<select value={channel} onChange={event=>{setChannel(event.target.value as 'email'|'sms');setConsent(false);}}><option value="email">Email</option><option value="sms">SMS · {info.sms.programme}</option></select></label>:null}
          {sms?<><label>Phone (required)<Field name="phone" label="Phone" required validate={()=>/^\+61\d{9}$/.test(phone.trim())?undefined:'Enter an Australian E.164 mobile number, such as +61412345678.'}><input type="tel" value={phone} onChange={event=>setPhone(event.target.value)} placeholder="+61412345678" required /></Field></label><label>Your current time zone (required)<Field name="timeZone" label="Time zone" required><input value={timeZone} onChange={event=>setTimeZone(event.target.value)} placeholder="Australia/Brisbane" required /></Field></label><p>Sender {info.sms!.sender} · {info.sms!.jurisdiction}</p></>:<label>
            <span>Email address (required)</span>
            <Field name="email" label="Email address" required><input ref={emailInput} type="email" name="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.currentTarget.value)} disabled={!ready || busy} /></Field>
          </label>}
          {!guide ? <label>
            <span>Name <small>(optional)</small></span>
            <Field name="displayName" label="Name"><input type="text" name="displayName" autoComplete="name" maxLength={200} value={displayName} onChange={(event) => setDisplayName(event.currentTarget.value)} disabled={!ready || busy} /></Field>
          </label> : null}
          <label className="subscribe-consent">
            <Field name="consent" label="Consent" required validate={() => consent ? undefined : "Agree to receive the newsletter before requesting confirmation."}><input type="checkbox" name="consent" aria-label={`${consentText} (required)`} required checked={consent} onChange={(event) => setConsent(event.currentTarget.checked)} disabled={!ready || busy} /></Field>
            <span>{consentText} (required)</span>
          </label>
          </>}
          <div className="subscribe-honeypot" aria-hidden="true">
            <label htmlFor="subscribe-website">Leave this field empty</label>
            <input id="subscribe-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.currentTarget.value)} />
          </div>
          {info.turnstileSiteKey && (!guide || profileStep) ? <SignupChallenge key={challengeAttempt} siteKey={info.turnstileSiteKey} onToken={setChallenge} /> : null}
          {error ? <p className="inline-error" role="alert">{error}</p> : null}
          {success}
          <button className="primary-action" type="submit" disabled={!ready || busy || Boolean(info.turnstileSiteKey && (!guide || profileStep) && !challenge)}>{busy ? 'Submitting…' : guide && !profileStep ? 'Continue' : 'Request confirmation'}</button>
        </ValidationForm>}
      </section>
    ) }} />
  );
}
