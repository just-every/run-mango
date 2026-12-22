import {KioskSignupPage} from './kiosk-signup-page';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { mapFieldErrors, type FieldErrors } from '@/core/app/client/ui/field-errors';
import { useEffect, useRef, useState } from 'react';

import { requestJson } from '@/core/app/client/lib/api';
import { landingPath, landingTemplates } from '../landing-pages/model';
import { SignupChallenge } from './signup-challenge';
import { StandaloneFrame } from '@/core/app/client/ui/standalone-frame';
import { Art } from '@/core/features/site/drawings/Art';
import { Envelope } from '@/core/features/site/drawings/Envelope';
import { signupCopyTest } from '../signup-copy';
import { productConfig } from '@/ext/config';
import { readerSignupAccent } from '@/core/shared/product-config';

export type SubscribeInfo = {
  sms?: {sender:string;brand:string;programme:string;frequency:string;jurisdiction:string;consentText:string;disclosure:string};
  kioskEnabled?:boolean;
  kioskDeviceLabel?:string;
  sender: string;
  listName?: string;
  consentText: string;
  frequencyDisclosure: string;
  disclosure: string;
  privacyNote: string;
  challengeEnabled?: boolean;
  turnstileSiteKey?: string;
  guide?: { filename: string } | null;
  turnstileAction?: 'subscribe';
};

type FormView = {receipt:string; headline:string};

async function measureSignupView(): Promise<FormView | null> {
  const search = new URLSearchParams(window.location.search);
  if (search.get('submitted') === '1') return null;
  const medium = search.get('utm_medium');
  const referrer = document.referrer ? new URL(document.referrer) : undefined;
  const response = await requestJson<FormView>('/subscribe/info', {
    method:'POST',
    credentials:'omit',
    signal:AbortSignal.timeout(3000),
    body:JSON.stringify({
      embedded:window.parent !== window,
      ...(medium && medium.length <= 32 ? {medium} : {}),
      ...(referrer && ['http:','https:'].includes(referrer.protocol) ? {referrerOrigin:referrer.origin} : {}),
    }),
  });
  return response?.status === 201 ? response.data : null;
}

export type LandingSignupPage = {
  slug: string;
  title: string;
  description: string;
  template: keyof typeof landingTemplates;
  privacyUrl: string;
  url: string;
  imageUrl?: string;
  hasDownload: boolean;
};

type ApiMessage = {
  status?: string;
  error?: string;
  detail?: string;
  fields?: unknown;
};

export function SubscribePage({info, popupOrigin, referral}:{info:SubscribeInfo; popupOrigin?: string; referral?:string}) {
  return info.kioskEnabled?<KioskSignupPage info={info}/>:<NewsletterSubscribePage info={info} popupOrigin={popupOrigin} referral={referral}/>;
}

export function NewsletterSubscribePage({ info, popupOrigin, landing, referral }: { info: SubscribeInfo; popupOrigin?: string; landing?: LandingSignupPage; referral?:string }) {
  const verificationUnavailable = Boolean(popupOrigin && info.challengeEnabled && !info.turnstileSiteKey);
  const brand = productConfig.readerSignup;
  const accent = readerSignupAccent(productConfig);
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
  const guide = !sms && !landing && !popupOrigin ? info.guide : null;
  const popupStatus = useRef<HTMLParagraphElement>(null);

  useEffect(() => {setReady(true);if(info.sms&&new URLSearchParams(window.location.search).get('channel')==='sms')setChannel('sms');}, [info.sms]);
  useEffect(() => {
    if (!ready || !popupOrigin || window.parent === window) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      window.parent.postMessage('mango:signup-popup:escape', popupOrigin);
    };
    const focusLast = (event: MessageEvent) => {
      if (event.origin !== popupOrigin || event.source !== window.parent || event.data !== 'mango:signup-popup:focus-last') return;
      const controls = document.querySelectorAll<HTMLElement>('.subscribe-form :is(input, button):not(:disabled, [tabindex="-1"])');
      (popupStatus.current ?? controls[controls.length - 1])?.focus();
    };
    document.addEventListener('keydown', escape);
    window.addEventListener('message', focusLast);
    window.parent.postMessage('mango:signup-popup:ready', popupOrigin);
    return () => {
      document.removeEventListener('keydown', escape);
      window.removeEventListener('message', focusLast);
    };
  }, [ready, popupOrigin]);
  useEffect(() => {
    if (popupOrigin && message) popupStatus.current?.focus();
  }, [popupOrigin, message]);
  const [formView,setFormView] = useState<FormView | null>();
  const measurement = useRef<Promise<FormView | null> | undefined>(undefined);
  useEffect(() => {
    if (previousProfileStep.current === profileStep) return;
    previousProfileStep.current = profileStep;
    if (profileStep) profileTitle.current?.focus();
    else emailInput.current?.focus();
  }, [profileStep]);

  useEffect(() => {
    if (!ready || sms || popupOrigin || landing) return;
    measurement.current ??= measureSignupView().catch(() => null);
    let active = true;
    void measurement.current.then(view => { if (active) setFormView(view); });
    return () => { active = false; };
  }, [ready,sms,popupOrigin,landing]);

  const unavailable = Boolean(landing && info.challengeEnabled && !info.turnstileSiteKey);
  const submit = async () => {
    if (busy || unavailable) return;
    setBusy(true);
    setMessage(undefined);
    setError(undefined);
    const name = guide ? [givenName.trim(), familyName.trim()].filter(Boolean).join(' ') : displayName.trim();
    try {
      const target = landing ? landingPath(landing.slug) : popupOrigin ? '/subscribe?' + new URLSearchParams({popup: popupOrigin}) : sms ? '/subscribe/sms' : '/subscribe';
      const response = await requestJson<ApiMessage>(target, {
        ...(landing ? {credentials:'omit' as const} : {}),
        method: 'POST',
        body: JSON.stringify({
          ...(sms?{phone:phone.trim(),timeZone}:{email:email.trim(),referral}),
          ...(name ? { displayName: name } : {}),
          consent,
          website,
          disclosure,
          ...(!sms && formView ? {formReceipt:formView.receipt} : {}),
          ...(info.turnstileSiteKey ? {'cf-turnstile-response':challenge} : {}),
        }),
      });
      if (response.status === 202 && response.data.status === 'confirmation-required') {
        setMessage(sms ? 'Request received. Open the confirmation text and reply as it asks. It arrives during the permitted local hours for your number.' :
          guide ? 'Request received. If we send a confirmation email, open it and press Confirm subscription to download your guide. If none arrives within an hour, sign up again.' :
            info.turnstileAction === 'subscribe' ? 'Request received. If this address can get updates, a confirmation email arrives within a few minutes: press Confirm in it.' :
              'Request received. If we send a confirmation email, press Confirm subscription in that email. If none arrives within an hour, sign up again.');
        if (popupOrigin) window.parent.postMessage('mango:signup-popup:submitted', popupOrigin);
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
      <p ref={popupStatus} className="subscribe-confirmation" role="status" tabIndex={popupOrigin ? -1 : undefined}>{message}</p>
      <Art label="An envelope, postmarked yes" className="subscribe-success-art">
        <Envelope className="subscribe-success-envelope" seed={71} postmark={{ rim: 'YES' }} lines={false} />
      </Art>
    </div>
  ) : null;

  return (
    <StandaloneFrame className={popupOrigin ? 'subscribe-page subscribe-page--popup' : 'subscribe-page'} style={!sms && !landing && accent ? {
      '--ms-sun': accent,
      '--ms-sun-hover': `color-mix(in srgb, ${accent}, black 8%)`,
    } as React.CSSProperties : undefined} card={{ w: 576, h: 720, seed: 67, children: (
      <section className="message-card subscribe-card" aria-labelledby="subscribe-title">
        <p className="eyebrow">{info.sender}</p>
        <h1 id="subscribe-title" className="standalone-title">{landing?.title ?? (sms ? info.sms!.programme
          : brand?.heading ?? productConfig.signupCopy?.heading ?? info.listName ?? (!popupOrigin && formView === undefined ? 'Newsletter signup' : formView?.headline ?? signupCopyTest.headlines.a))}</h1>
        {landing ? <>
          <p>{landing.description}</p>
          {landing.imageUrl ? <img className="w-full max-h-56 object-contain" src={landing.imageUrl} alt="" /> : null}
          {landing.hasDownload ? <p>Confirm your email subscription to get the PDF.</p> : null}
        </> : null}
        {!sms && !landing && (brand || productConfig.signupCopy) ? <p>{brand?.intro ?? productConfig.signupCopy?.introduction}</p> : null}
        <p>{sms?info.sms!.frequency:info.frequencyDisclosure}</p>
        <p className="subscribe-privacy-note">{sms?'Your phone number, recipient time zone and consent evidence are stored by this operator.':info.privacyNote}
          {landing ? <> <a href={landing.privacyUrl} rel="noreferrer">Privacy policy</a></> : null}
        </p>
        {unavailable ? <p role="alert">Signup verification is unavailable. Please try again later.</p> : null}
        {guide ? <p>Confirm your email subscription to download <strong>{guide.filename}</strong>.</p> : null}
        {verificationUnavailable ? <p ref={popupStatus} className="inline-error" role="alert" tabIndex={-1}>Signup verification is unavailable. Please try again later.</p> : (guide || popupOrigin) && success ? success : <ValidationForm className="subscribe-form standalone-form" onValidSubmit={() => {
          if (guide && !profileStep) { setMessage(undefined); setError(undefined); setProfileStep(true); }
          else void submit();
        }} serverErrors={errors}>
          {guide && profileStep ? <>
            <h2 ref={profileTitle} tabIndex={-1}>Add your name (optional)</h2>
            <label>Given name<Field name="givenName" label="Given name"><input name="givenName" autoComplete="given-name" maxLength={99} value={givenName} onChange={event => setGivenName(event.currentTarget.value)} disabled={busy} /></Field></label>
            <label>Family name<Field name="familyName" label="Family name"><input name="familyName" autoComplete="family-name" maxLength={99} value={familyName} onChange={event => setFamilyName(event.currentTarget.value)} disabled={busy} /></Field></label>
            <button className="secondary-action" type="button" disabled={busy} onClick={() => {setProfileStep(false); setError(undefined);}}>Back to email</button>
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
          {info.turnstileSiteKey ? <SignupChallenge key={challengeAttempt} siteKey={info.turnstileSiteKey} action={info.turnstileAction} onToken={setChallenge} /> : null}
          {error ? <p className="inline-error" role="alert">{error}</p> : null}
          {success}
          <button className="primary-action" type="submit" disabled={!ready || (!sms && !popupOrigin && !landing && formView === undefined) || busy || unavailable || Boolean(info.turnstileSiteKey && (!guide || profileStep) && !challenge)}>{busy ? 'Submitting…' : landing ? landingTemplates[landing.template].action : guide && !profileStep ? 'Continue' : 'Request confirmation'}</button>
        </ValidationForm>}
      </section>
    ) }} />
  );
}
