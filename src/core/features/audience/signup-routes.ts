import { productConfig } from '@/ext/config';
import { readCapped } from '@/core/api/read-capped';
import { signupReferral } from './referral-attribution';
import { loadNewsletterFirstContent } from './first-content';
import {loadOptInMode} from './opt-in-modes';
import {publicReplyAddress} from './public-contact';
import {signupCapacity} from './signup-capacity';
import {admitSignup,afterAnswer,closeSignup,refundSignup,releaseSignup,reserveSignup,signupCapacityRefusal,type SignupReservation} from './signup-admission';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { smsSignupDescription } from '@/core/features/sms/signup';
import { loadSignupSettings, popupAllowed } from './signup-settings';
import { signupPopupScript } from './signup-popup-script';
import { countSignupRefusal, type SignupRefusalReason, isSignupAllowanceRefusal } from './signup-refusals';
import { recordSignupFormView, signupFormAttribution, signupFormEvent, signupFormUse, signupFormViewId, signupViewSchema, type SignupFormAttribution } from './signup-form-analytics';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { sha256, ulid } from '@/core/shared/ids';
import { checkRelayVisitor, settleRelaySignupFailure } from './relay-signup';
import { settleSignupFailure, unsentAfterChange } from './confirmation-resume';
import type { Platform } from '@/core/shared/platform';
import type { createAudienceService } from './service';
import { senderIdentitySchema } from '@/core/features/settings/sender-validation';
// What a visitor reads while the business has not finished its sender details (its postal address, usually).
const signupsNotOpen = 'This newsletter is not taking signups yet. Please try again soon.';
import { campaignAssetKey, mediaPath } from '@/core/features/campaign-assets/limits';
import { landingPath, landingSlug, type LandingPage } from './landing-pages/model';
import { findPublishedLandingPage, heldLandingPages } from './landing-pages/repository';
import { downloadLandingFile, landingReadAllowed } from './landing-pages/public';
import { signupNetwork, networkBlockKey, dailyConfirmationKey, reserveSignupAllowance, verifySignupChallenge, relaySubscribeSiteKey, relayVisitor, relayPlainAddress } from './signup-security';
import { activeSignupGuide } from './signup-guides';

const signup = z.object({ email: z.string().trim().toLowerCase().email(), displayName: z.string().max(200).optional(), consent: z.union([z.literal(true), z.literal('true')]), website: z.string().max(500).optional(), disclosure: z.string().optional(), referral: z.unknown().optional() });
const managedSignup = signup.extend({ list: z.literal('newsletter').optional(), 'cf-turnstile-response': z.string().optional() }).strict();
export function signupDescription(platform: Platform, frequencyDisclosure = 'Occasional newsletters') {
  const sender = platform.config.mailSender.displayName;
  const consentText=`I agree to receive email newsletters from ${sender}. I can unsubscribe at any time.`;
  const disclosure=JSON.stringify({sender,consentText,frequencyDisclosure,version:'newsletter-signup-v1'});
  return {sms:smsSignupDescription(platform),sender,consentText,frequencyDisclosure,disclosure,...(platform.config.signupTurnstile ? {turnstileSiteKey:platform.config.signupTurnstile.siteKey}:{}),privacyNote:'Your email address and consent evidence are stored by this newsletter operator.'};
}
export async function loadSignupDescription(platform: Platform, {settings, popup = false, includeGuide = false}: {
  settings?: Awaited<ReturnType<typeof loadSignupSettings>>;
  popup?: boolean;
  includeGuide?: boolean;
} = {}) {
  const [loadedSettings, first, replyAddress] = await Promise.all([
    settings ? Promise.resolve(settings) : loadSignupSettings(platform),
    loadNewsletterFirstContent(platform.database.$client), publicReplyAddress(platform),
  ]);
  settings = loadedSettings;
  const description:ReturnType<typeof signupDescription>&{turnstileAction?:'subscribe'}=signupDescription(platform,settings.frequencyDisclosure);
  const challengeEnabled = popup ? settings.popupChallengeEnabled : settings.challengeEnabled;
  const relayKey = relaySubscribeSiteKey(platform);
  // RER's relay confirms a visitor only with a token from its own widget, which it verifies itself.
  if (relayKey) { description.turnstileSiteKey = relayKey; description.turnstileAction = 'subscribe'; }
  else if (!challengeEnabled) delete description.turnstileSiteKey;
  const kioskEnabled = !popup && settings.kioskEnabled;
  const guide = includeGuide && !popup && !kioskEnabled && !relayKey ? await activeSignupGuide(platform.database.$client) : null;
  return {...description,...(replyAddress ? {replyAddress} : {}),listName:first?.listName,guide,sms:popup ? undefined : description.sms,challengeEnabled,kioskEnabled,kioskDeviceLabel:settings.kioskDeviceLabel,
    disclosure:kioskEnabled ? JSON.stringify({disclosure:description.disclosure,kiosk:true,deviceLabel:settings.kioskDeviceLabel})
      : popup ? JSON.stringify({disclosure:description.disclosure,popup:true}) : guide ? JSON.stringify({disclosure:description.disclosure,guideId:guide.id}) : description.disclosure};
}
async function landingSignupDescription(platform: Platform, page: LandingPage) {
  const [settings, replyAddress] = await Promise.all([loadSignupSettings(platform), publicReplyAddress(platform)]);
  const { sms: _sms, turnstileSiteKey, ...description } = signupDescription(platform,settings.frequencyDisclosure);
  const relayKey = relaySubscribeSiteKey(platform);
  return {
    ...description, ...(replyAddress ? {replyAddress} : {}),
    disclosure: JSON.stringify({ disclosure: description.disclosure, landingPage: page.id, ...(page.id.startsWith('form_') ? {publishedAt:page.publishedAt} : {}) }),
    kioskEnabled: false,
    kioskDeviceLabel: '',
    challengeEnabled: Boolean(page.challengeEnabled),
    turnstileSiteKey: relayKey ?? (page.challengeEnabled ? turnstileSiteKey : undefined),
    ...(relayKey ? {turnstileAction: 'subscribe' as const} : {}),
  };
}

function signupOrigin(platform: Platform, requestUrl: string) {
  return platform.config.local ? new URL(requestUrl).origin : platform.config.publicBaseUrl.origin;
}

export async function limitedBody(request: Request) {
  if (Number(request.headers.get('content-length') ?? 0)>8192) throw new Error('too_large');
  const bytes = await readCapped(request.body, 8192);
  if (!bytes) throw new Error('too_large');
  return new TextDecoder().decode(bytes);
}
export function createSignupRoutes(service: ReturnType<typeof createAudienceService>, platform: Platform, db: D1Database) {
  const routes = new Hono();
  routes.get('/subscribe/info', async context => {
    context.header('Cache-Control', 'no-store');
    return context.json(await loadSignupDescription(platform, {includeGuide: true}));
  });
  routes.get('/subscribe/popup.js', async context => {
    context.header('Cache-Control', 'no-store');
    context.header('Vary', 'Origin');
    context.header('X-Content-Type-Options', 'nosniff');
    const site = context.req.header('Origin');
    const settings = await loadSignupSettings(platform);
    if (!site || !popupAllowed(settings, site)) return context.notFound();
    context.header('Access-Control-Allow-Origin', site);
    context.header('Content-Type', 'text/javascript; charset=utf-8');
    return context.body(`'use strict';\n${signupPopupScript.trim()}(${settings.popupDismissDays});\n`);
  });
  routes.post('/subscribe/info', async context => {
    context.header('Cache-Control','no-store');
    if (context.req.header('origin') !== new URL(context.req.url).origin) return context.json({error:'invalid_origin'},403);
    const body = await limitedBody(context.req.raw).then(text => JSON.parse(text) as unknown).catch(() => null);
    const view = signupViewSchema.safeParse(body);
    if (!view.success) return context.json({error:'invalid_signup_view'},400);
    if (!senderIdentitySchema.safeParse(platform.config.mailSender).success) return context.json({error:'sender_not_configured',detail:signupsNotOpen},503);
    const settings = await loadSignupSettings(platform);
    if (settings.kioskEnabled) return context.body(null,204);
    if (view.data.embedded && (!settings.embedOrigins.length
      || (view.data.referrerOrigin && !settings.embedOrigins.includes(view.data.referrerOrigin)))) {
      return context.json({error:'invalid_embedding_origin'},403);
    }
    // Bound anonymous measurement writes independently of signup admission.
    if (!await reserveSignupAllowance(db,'signup-view','minute',1000)) {
      const clock = await db.prepare("SELECT 60-CAST(strftime('%s','now') AS INTEGER)%60 AS remaining").first<{remaining:number}>();
      context.header('Retry-After', String(clock!.remaining));
      return context.json({error:'rate_limited'},429);
    }
    const recorded = await recordSignupFormView(db,context.req.raw,view.data,productConfig.readerSignup?.heading ?? productConfig.signupCopy?.heading);
    if (!recorded) return context.json({error:'signup_view_unavailable'},503);
    return context.json(recorded,201);
  });
  routes.use('/join/*', async (context, next) => {
    context.header('Cache-Control','no-store');
    context.header('Referrer-Policy','no-referrer');
    await next();
  });
  const missing = (context: Context) => context.json({error:'not_found'},404);
  // A page nobody withdrew says so with a status search engines read as temporary.
  const closed = async (context: Context, slug: string) => {
    if (!(await heldLandingPages(db,platform.agentInstallation,slug)).length) return missing(context);
    context.header('Retry-After','3600');
    return context.json({error:'page_closed',detail:'This signup page is closed for the moment. Nothing was saved. Please try again later.'},503);
  };
  const rateLimitedRead = (context: Context) => {
    context.header('Retry-After','60');
    return context.json({error:'rate_limited'},429);
  };
  routes.get('/join/:slug/info', async context => {
    const slug = landingSlug.safeParse(context.req.param('slug'));
    if (!slug.success) return missing(context);
    if (!await landingReadAllowed(context,platform)) return rateLimitedRead(context);
    const page = await findPublishedLandingPage(db,slug.data,platform.agentInstallation);
    if (!page) return closed(context,slug.data);
    const origin = signupOrigin(platform,context.req.url);
    const image = await platform.blobs.head(campaignAssetKey(page.imageSha256));
    return context.json({
      page: {
        slug: page.slug, title: page.title, description: page.description, template: page.template,
        privacyUrl: page.privacyUrl, url: new URL(landingPath(page.slug),origin).href,
        imageUrl: image ? new URL(mediaPath(page.imageSha256),origin).href : undefined,
        hasDownload: !relaySubscribeSiteKey(platform) && Boolean(page.hasDownload),
      },
      info: await landingSignupDescription(platform,page),
    });
  });
  routes.on(['GET','HEAD'],'/join/:slug/download/:token',async context => {
    const slug = landingSlug.safeParse(context.req.param('slug'));
    if (!slug.success) return missing(context);
    if (!await landingReadAllowed(context,platform)) return rateLimitedRead(context);
    return await downloadLandingFile(platform,slug.data,context.req.param('token'),context.req.method==='HEAD') ?? missing(context);
  });
  routes.post('/subscribe', context => capture(context));
  routes.post('/join/:slug', async context => {
    const origin = context.req.header('Origin');
    if (origin && origin !== signupOrigin(platform,context.req.url)) return context.json({error:'invalid_origin'},403);
    const slug = landingSlug.safeParse(context.req.param('slug'));
    const page = slug.success ? await findPublishedLandingPage(db,slug.data,platform.agentInstallation) : null;
    return page ? capture(context,page) : slug.success ? closed(context,slug.data) : missing(context);
  });

  async function capture(context: Context, page?: LandingPage) {
    const isJson = (context.req.header('content-type') ?? '').includes('application/json');
    const path = page ? landingPath(page.slug) : '/subscribe';
    const site = page ? undefined : context.req.query('popup');
    const popup = site !== undefined;
    const success = () => isJson ? context.json({ status: 'confirmation-required' }, 202) : context.redirect(`${path}?submitted=1`, 303);
    const settings = await loadSignupSettings(platform);
    if (popup && !popupAllowed(settings, site!)) return context.json({error:'popup_unavailable',detail:'This signup popup is no longer available.'},404);
    if (!senderIdentitySchema.safeParse(platform.config.mailSender).success) return context.json({error:'sender_not_configured',detail:signupsNotOpen},503);
    const description = page
      ? { ...await landingSignupDescription(platform, page), guide: null }
      : await loadSignupDescription(platform, {settings, popup, includeGuide: true});
    const { guide } = description;
    let attribution: SignupFormAttribution | undefined;
    const refuse = (reason: SignupRefusalReason) => {
      const now = Date.now();
      const event = attribution && isSignupAllowanceRefusal(reason) ? signupFormEvent(db, attribution, reason, now) : undefined;
      return countSignupRefusal(db, description.kioskEnabled ? 'kiosk' : 'hosted', reason, now, event);
    };
    const rateLimited = async (reason: SignupRefusalReason,retryAfter?:number) => {
      await badAttempt();await refuse(reason);
      const clock=await db.prepare("SELECT 3600-CAST(strftime('%s','now') AS INTEGER)%3600 AS remaining").first<{remaining:number}>();
      context.header('Retry-After',String(retryAfter??clock!.remaining));
      return context.json({error:'rate_limited',detail:'Too many signups right now. Please try again in a few minutes.'},429);
    };
    if(page && description.challengeEnabled && !description.turnstileSiteKey) {
      return context.json({error:'verification_unavailable',detail:'Signup verification is unavailable for this page.'},503);
    }
    if(description.kioskEnabled&&!platform.config.signupTurnstile&&!relaySubscribeSiteKey(platform))return context.json({error:'kiosk_verification_unavailable',detail:'This kiosk needs verification configured before it can accept signups.'},503);
    if(popup&&description.challengeEnabled&&!description.turnstileSiteKey)return context.json({error:'popup_verification_unavailable',detail:'Signup verification is unavailable. Please try again later.'},503);
    const ip = context.req.header('CF-Connecting-IP') ?? '';
    const network = signupNetwork(ip);
    if (!network) return context.json({ error: 'client_ip_required' }, 400);
    const key = await sha256(`${platform.config.contactHashSalt}:signup:${network}`);
    const blockKey = await networkBlockKey(platform.config.contactHashSalt, network);
    const capacity=await signupCapacity(db);
    const badAttempt=async()=>{await reserveSignupAllowance(db,`signup-refused:${key}`,'hour',capacity.levels.networkRefused);};
    let body:unknown;
    try {const text=await limitedBody(context.req.raw);body=isJson?JSON.parse(text):Object.fromEntries(new URLSearchParams(text));}
    catch{await badAttempt();return context.json({error:'invalid_signup_body'},400);}
    const receipt = body && typeof body === 'object' && 'formReceipt' in body ? body.formReceipt : undefined;
    if (!page && !popup && !description.kioskEnabled) attribution = await signupFormAttribution(db, context.req.raw, receipt);
    // Report attribution stays hosted-only. A trace still needs every POST that
    // names a known view, including kiosk, popup and landing modes.
    const formView = attribution ? attribution.view?.id : await signupFormViewId(db, receipt);
    const challenge = body && typeof body === 'object' && 'cf-turnstile-response' in body ? body['cf-turnstile-response'] : undefined;
    // Mango verifies its own widget's token; RER's relay verifies its widget's token below.
    const visitor=relayVisitor(platform,challenge,ip);
    const challenged=Boolean(description.turnstileSiteKey)&&!relaySubscribeSiteKey(platform);
    if (!challenged) {
      const failed=await db.prepare("SELECT count FROM oa_limits WHERE key=? AND window=CAST(strftime('%s','now') AS INTEGER)/3600").bind(`signup-refused:${key}`).first<{count:number}>();
      if(failed&&failed.count>=capacity.levels.networkRefused)return rateLimited('network-rate-limit');
    }
    if(visitor===null||(challenged&&!await verifySignupChallenge(platform,challenge,ip,db))){await badAttempt();return context.json({error:'verification_failed',detail:'Complete the verification and try again.'},400);}
    if (body && typeof body === 'object' && 'website' in body && body.website) {
      await badAttempt();
      if (formView !== undefined) await signupFormUse(db, formView).run();
      return success();
    }
    const parsed = (page?.id.startsWith('form_') ? managedSignup : signup).safeParse(body);
    if (!parsed.success) {await badAttempt();return context.json({ error: 'invalid_signup', detail: 'A valid email and affirmative consent are required.', fields: parsed.error.flatten().fieldErrors }, 400);}
    if(parsed.data.disclosure!==description.disclosure){await badAttempt();return context.json({error:'signup_disclosure_changed',detail:'The newsletter details changed. Reload the form and review your consent before subscribing.'},409);}
    // Every later 202 or capture follows this point, so the view records each POST.
    const counted = [...attribution ? [signupFormEvent(db, attribution, 'submission')] : [], ...formView !== undefined ? [signupFormUse(db, formView)] : []];
    if (counted.length) await db.batch(counted);
    const blocked=await signupCapacityRefusal(db,{id:'',destinationHash:'',networkKey:key,networkBlockKey:blockKey,kiosk:description.kioskEnabled,challenged,confirmation:false,levels:capacity.levels});
    if(blocked)return rateLimited(blocked.reason,blocked.retryAfter);
    const submitted=parsed.data,email=submitted.email;
    // RER's relay takes each address in one spelling.
    if(visitor&&!relayPlainAddress(email)){await badAttempt();return context.json({error:'invalid_signup',detail:'Use your plain email address, without a +tag or other alias.',fields:{email:['Use your plain email address.']}},400);}
    const checked=visitor&&await checkRelayVisitor(platform,email,visitor);
    if(checked?.refused){
      const {status,error,detail,retryAfter,reason}=checked.refused;
      if(status===400)await badAttempt();
      if(reason)await refuse(reason);
      if(retryAfter)context.header('Retry-After',String(retryAfter));
      return context.json({error,detail},status);
    }
    const subscriberCheck=checked&&{pass:checked.pass};
    const destinationHash=await sha256(`${platform.config.contactHashSalt}:signup-email:${email}`);
    const destinationCounterKey=await dailyConfirmationKey(platform.config.contactHashSalt,email);
    const reservation=await reserveSignup(db,{destinationHash,networkKey:key,networkBlockKey:blockKey,kiosk:description.kioskEnabled,challenged,levels:capacity.levels});
    if(reservation.kind==='refused')return rateLimited(reservation.reason,reservation.retryAfter);
    // Nothing above read Mango's list, and nothing below can change the answer or its time.
    await afterAnswer(context,()=>settle(reservation));
    return success();

    async function settle(reservation:SignupReservation) {
      // The relay's own limits already counted this visitor, so Mango's shared pools keep the request too.
      const acknowledge=()=>subscriberCheck?closeSignup(db,reservation):releaseSignup(db,reservation);
      const state=await service.publicSignupState(email);
      if (state==='refused') {await refuse('existing-restriction');await service.recordPublicSignupRefusal(email,'Existing restriction prevents public confirmation.');return acknowledge();}
      const lookupId=`signup_${await sha256(`${destinationHash}:${Math.floor(reservation.now/3600000)}`)}`;
      // After an hour, a request whose email certainly never went out no longer stands in for a new one. A waiting email always does.
      // Nothing sends either of them through the relay, so there neither stands in at all.
      const prior=await db.prepare(`SELECT status FROM audience_signup_requests r WHERE destination_hash=? AND (${subscriberCheck?'':"r.created_at>CAST(strftime('%s','now') AS INTEGER)*1000-3600000 OR "}
          (status NOT IN ('unsent','returned') AND (status NOT IN (${subscriberCheck?"'failed','deferred'":"'failed'"}) OR EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=r.id||'_confirmation')))) AND
        (id=? OR EXISTS(SELECT 1 FROM consent_confirmations c WHERE c.consent_evidence_id=r.id AND c.confirmed_at IS NULL AND c.expires_at>CAST(strftime('%s','now') AS INTEGER)*1000))
        ORDER BY status='deferred' DESC LIMIT 1`).bind(destinationHash,lookupId).first<{status:string}>();
      if(prior&&(state!=='resubscribe'||prior.status==='deferred'))return acknowledge();
      const optIn = (page || popup) ? undefined : await loadOptInMode(db,description.kioskEnabled?'kiosk':'hosted');
      const referral = state === 'new' && !page && !popup && !description.kioskEnabled
        ? await signupReferral(db, submitted.referral ?? context.req.query('ref'), email) : undefined;
      const confirmationRequired=state==='resubscribe'||optIn?.mode!=='single'||Boolean(referral || guide);
      // A relay signup gets its own evidence: a request the relay refused must never stand in for the visitor's next one.
      const evidenceId=state==='resubscribe'?`resubscribe_${crypto.randomUUID()}`:subscriberCheck?`relay-signup_${ulid()}`:lookupId;
      const admitted=await admitSignup(db,{id:evidenceId,destinationHash,destinationCounterKey,networkKey:key,kiosk:description.kioskEnabled,challenged,confirmation:confirmationRequired,oncePerHour:true,levels:capacity.levels,reserved:reservation});
      if(admitted.kind==='duplicate')return acknowledge();
      if(admitted.kind==='refused'){await refuse(admitted.reason);await service.recordPublicSignupRefusal(email,'Daily confirmation allowance exhausted.');return acknowledge();}
      const now=admitted.now;
      try {
        const captureUrl = new URL(path, signupOrigin(platform,context.req.url));
        if (popup) captureUrl.searchParams.set('popup', site!);
        const captured=await service.capturePublicSignup({ contact: { email, displayName: submitted.displayName }, channel: 'email',
          brandOrLegalSender: description.sender, messageCategory: 'newsletter', frequencyDisclosure: description.frequencyDisclosure,
          destinationJurisdiction: 'Not provided', captureMethod: page ? 'landing-page' : popup ? 'exit-intent-popup' : description.kioskEnabled?'kiosk':'hosted-signup-form', captureSource: description.kioskEnabled?`Kiosk: ${description.kioskDeviceLabel}`:captureUrl.toString(),
          captureIp: ip, ...(subscriberCheck?{subscriberCheck}:{}), consentText: description.consentText, consentVersion: 'newsletter-signup-v1', occurredAt: new Date(now),
          confirmationRequired, referral, signupGuideId: guide?.id, optInPolicy:{mode:optIn,landingPage:page && {id:page.id,publishedAt:page.publishedAt,site:platform.agentInstallation}}, idempotencyKey: evidenceId }, new Date(now), attribution);
        if(!captured)return refundSignup(db,evidenceId,now,[...subscriberCheck?[]:reservation.pools,...admitted.counters]);
        if(captured.evidence.confirmationRequired&&!captured.confirmation) {
          await db.prepare("UPDATE audience_signup_requests SET status='unsent' WHERE id=? AND status='sending'").bind(evidenceId).run();
          await refuse('delivery-failed');
          return service.recordPublicSignupRefusal(email,unsentAfterChange);
        }
        await db.prepare("UPDATE audience_signup_requests SET status='sent' WHERE id=? AND status<>'returned'").bind(evidenceId).run();
      } catch (error) {
        if(!subscriberCheck) {
          const outcome=await settleSignupFailure(db,evidenceId,error);
          if(outcome==='waiting'||outcome==='known')return;
          await refuse('delivery-failed');
          return service.recordPublicSignupRefusal(email,outcome==='unsent'?'The confirmation was refused and not sent. The reader can sign up again after an hour.'
            :'Confirmation delivery could not be established; no automatic retry.');
        }
        const became=await settleRelaySignupFailure(db,evidenceId,error,{key:destinationCounterKey,reservedAt:now});
        await refuse(error instanceof ProviderDeferredError?'delivery-deferred':'delivery-failed');
        await service.recordPublicSignupRefusal(email,became);
      }
    }
  }
  return routes;
}
