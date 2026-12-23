import type {Platform} from '@/core/shared/platform';
import type {createAudienceService, SubscriberCheck} from '@/core/features/audience/service';
import {loadSignupDescription} from '@/core/features/audience/signup-routes';
import {signupNetwork, networkBlockKey, dailyConfirmationKey, reserveSignupAllowance, verifySignupChallenge, relaySubscribeSiteKey, relayVisitor, relayPlainAddress} from '@/core/features/audience/signup-security';
import {signupCapacity} from '@/core/features/audience/signup-capacity';
import {admitSignup, afterAnswer, closeSignup, refundSignup, releaseSignup, reserveSignup, signupCapacityRefusal, type SignupReservation} from '@/core/features/audience/signup-admission';
import {countSignupRefusal, type SignupRefusalReason} from '@/core/features/audience/signup-refusals';
import {senderIdentitySchema} from '@/core/features/settings/sender-validation';
import {sha256} from '@/core/shared/ids';
import {ProviderDeferredError} from '@/core/shared/provider-deferred-error';
import {checkRelayVisitor, settleRelaySignupFailure, type VisitorRefusal} from '@/core/features/audience/relay-signup';
import {settleSignupFailure, unsentAfterChange} from '@/core/features/audience/confirmation-resume';
import type {Context} from 'hono';
import type {PaidTier} from './paid-tier';

export class PaidSignupCapacityError extends Error {
  constructor(readonly reason: SignupRefusalReason, readonly retryAfter: number) {
    super('Signup allowance exhausted. Try later.');
  }
}
/** RER's relay did not pass the reader's check. The refusal is the same for every address. */
export class PaidSignupCheckError extends Error {
  constructor(readonly refused: VisitorRefusal) {super(refused.detail);}
}
type PaidAdmission = {description: Awaited<ReturnType<typeof loadSignupDescription>>; ip: string; networkKey: string; networkBlockKey?: string; challenged: boolean; subscriberCheck?: SubscriberCheck};

export type PaidSignupInput = {email: string; consent?: true; disclosure?: string; requestId?: string; website?: string; 'cf-turnstile-response'?: string};
export type PaidSignupInfo = {sender: string; consentText: string; frequencyDisclosure: string; disclosure: string; privacyNote: string; turnstileSiteKey?: string; turnstileAction?: 'subscribe'; paidTopic: string; price: string};

export async function paidSignupInfo(platform: Platform, tier: PaidTier, price: Record<string, any>): Promise<PaidSignupInfo> {
  if (!senderIdentitySchema.safeParse(platform.config.mailSender).success) throw new Error('Paid signup needs a configured sender.');
  if (price.active !== true || price.type !== 'recurring' || !Number.isSafeInteger(price.unit_amount) || price.unit_amount < 0
      || typeof price.currency !== 'string' || !['day','week','month','year'].includes(price.recurring?.interval)) throw new Error('Paid signup price is unavailable.');
  const count=price.recurring.interval_count ?? 1;
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Paid signup interval is unavailable.');
  const money=new Intl.NumberFormat('en-US',{style:'currency',currency:price.currency.toUpperCase()});
  const digits=money.resolvedOptions().maximumFractionDigits;
  if(digits===undefined)throw new Error('Paid signup currency is unavailable.');
  const amount=money.format(price.unit_amount/10**digits);
  const description=await loadSignupDescription(platform);
  return {sender:description.sender,consentText:description.consentText,frequencyDisclosure:description.frequencyDisclosure,disclosure:JSON.stringify({newsletter:description.disclosure,priceId:tier.priceId,paidTopic:tier.paidTopic}),
    privacyNote:description.privacyNote,turnstileSiteKey:description.turnstileSiteKey,turnstileAction:description.turnstileAction,paidTopic:tier.paidTopic,
    price:`${amount} every ${count===1?'':count+' '}${price.recurring.interval}${count===1?'':'s'}`};
}

/** The reader's affirmative form authorizes this evidence. A payment event can
 * never create it. Standard capture preserves recipient opt-outs/suppression. */
export function paidSignupConsent(platform: Platform, audience: ReturnType<typeof createAudienceService>) {
  const db=platform.database.$client;
  return {
    async admit(input: PaidSignupInput, request: Request, tier: PaidTier) {
      if (!input.consent) return undefined;
      if (!input.requestId || !input.disclosure || !senderIdentitySchema.safeParse(platform.config.mailSender).success) throw new Error('Review the paid signup form before continuing.');
      const description=await loadSignupDescription(platform);
      if (input.disclosure !== JSON.stringify({newsletter:description.disclosure,priceId:tier.priceId,paidTopic:tier.paidTopic})) throw new Error('Newsletter details changed. Reload and review your consent.');
      const ip=request.headers.get('CF-Connecting-IP')??'', network=signupNetwork(ip);
      if (!network) throw new Error('Complete signup verification before continuing.');
      const networkKey=await sha256(`${platform.config.contactHashSalt}:signup:${network}`), blockKey=await networkBlockKey(platform.config.contactHashSalt,network);
      // RER's relay verifies its own widget's token below (MAIL_SUBSCRIBE_SITE_KEY).
      const visitor=relayVisitor(platform,input['cf-turnstile-response'],ip);
      const capacity=await signupCapacity(db), challenged=Boolean(description.turnstileSiteKey)&&!relaySubscribeSiteKey(platform);
      const badAttempt=async()=>{await reserveSignupAllowance(db,`signup-refused:${networkKey}`,'hour',capacity.levels.networkRefused);};
      const refused=async(reason:SignupRefusalReason,retryAfter:number)=>{
        await badAttempt();await countSignupRefusal(db,'hosted',reason);
        throw new PaidSignupCapacityError(reason,retryAfter);
      };
      if (!challenged) {
        const failed=await db.prepare("SELECT count FROM oa_limits WHERE key=? AND window=CAST(strftime('%s','now') AS INTEGER)/3600").bind(`signup-refused:${networkKey}`).first<{count:number}>();
        if(failed&&failed.count>=capacity.levels.networkRefused)return refused('network-rate-limit',3600-Math.floor(capacity.now/1000)%3600);
      }
      if (visitor===null||(challenged&&!await verifySignupChallenge(platform,input['cf-turnstile-response'],ip,db))) {
        await badAttempt();throw new Error('Complete signup verification before continuing.');
      }
      if (input.website) {await badAttempt();throw new Error('Signup refused.');}
      if (visitor&&!relayPlainAddress(input.email.trim().toLowerCase())) {await badAttempt();throw new Error('Use your plain email address, without a +tag or other alias.');}
      const blocked=await signupCapacityRefusal(db,{id:'',destinationHash:'',networkKey,networkBlockKey:blockKey,kiosk:false,challenged,confirmation:false,levels:capacity.levels});
      if(blocked)return refused(blocked.reason,blocked.retryAfter);
      const checked=visitor&&await checkRelayVisitor(platform,input.email.trim().toLowerCase(),visitor);
      if(checked?.refused){
        if(checked.refused.status===400)await badAttempt();
        if(checked.refused.reason)await countSignupRefusal(db,'hosted',checked.refused.reason);
        throw new PaidSignupCheckError(checked.refused);
      }
      return {description,ip,networkKey,networkBlockKey:blockKey,challenged,...(checked?{subscriberCheck:{pass:checked.pass}}:{})};
    },
    /** Takes every limit before the look at the list, so a refusal is the same for every address. The rest runs after the answer. */
    async capture(context: Context, input: PaidSignupInput, sessionId: string, admission: PaidAdmission | undefined) {
      if (!admission) return;
      const email=input.email.trim().toLowerCase();
      const destinationHash=await sha256(`${platform.config.contactHashSalt}:signup-email:${email}`), capacity=await signupCapacity(db);
      const destinationCounterKey=await dailyConfirmationKey(platform.config.contactHashSalt,email);
      const request={destinationHash,destinationCounterKey,networkKey:admission.networkKey,networkBlockKey:admission.networkBlockKey,kiosk:false,challenged:admission.challenged,levels:capacity.levels};
      const reservation=await reserveSignup(db,request);
      if(reservation.kind==='refused'){
        await countSignupRefusal(db,'hosted',reservation.reason);
        await reserveSignupAllowance(db,`signup-refused:${admission.networkKey}`,'hour',capacity.levels.networkRefused);
        throw new PaidSignupCapacityError(reservation.reason,reservation.retryAfter);
      }
      await afterAnswer(context,()=>settle(email,sessionId,admission,request,reservation));
    },
  };

  async function settle(email: string, sessionId: string, admission: PaidAdmission, request: Parameters<typeof reserveSignup>[1] & {destinationCounterKey: string}, reservation: SignupReservation) {
    const {description,ip,subscriberCheck}=admission;
    // The relay's own limits already counted this reader, so Mango's shared pools keep the request too.
    const acknowledge=()=>subscriberCheck?closeSignup(db,reservation):releaseSignup(db,reservation);
    if (await audience.publicSignupState(email)==='refused') return acknowledge();
    const evidenceId='paid-checkout_'+await sha256(`${sessionId}:${email}`);
    if (await db.prepare('SELECT id FROM audience_signup_requests WHERE id=?').bind(evidenceId).first()) return acknowledge();
    const admitted=await admitSignup(db,{...request,id:evidenceId,confirmation:true,reserved:reservation});
    if(admitted.kind==='duplicate')return acknowledge();
    if(admitted.kind==='refused'){
      await countSignupRefusal(db,'hosted',admitted.reason);
      await audience.recordPublicSignupRefusal(email,'Daily confirmation allowance exhausted.');return acknowledge();
    }
    const now=admitted.now;
    // Admission windows belong to D1. Consent keeps the current application
    // event clock, as do recipient opt-outs and confirmation expiry.
    const capturedAt=new Date();
    try {
      const captured = await audience.capturePublicSignup({contact:{email},channel:'email',brandOrLegalSender:description.sender,messageCategory:'newsletter',
        frequencyDisclosure:description.frequencyDisclosure,destinationJurisdiction:'Not provided',captureMethod:'paid-checkout',
        captureSource:new URL('/subscribe?paid=1',platform.config.publicBaseUrl).toString(),captureIp:ip,...(subscriberCheck?{subscriberCheck}:{}),consentText:description.consentText,
        consentVersion:'newsletter-signup-v1',occurredAt:capturedAt,confirmationRequired:true,idempotencyKey:evidenceId},capturedAt);
      if(!captured)return refundSignup(db,evidenceId,now,[...subscriberCheck?[]:reservation.pools,...admitted.counters]);
      await db.prepare("UPDATE audience_signup_requests SET status=? WHERE id=?").bind(captured.confirmation?'sent':'failed',evidenceId).run();
      if(!captured.confirmation) {
        await countSignupRefusal(db,'hosted','delivery-failed');
        await audience.recordPublicSignupRefusal(email,unsentAfterChange);
      }
    } catch (error) {
      if(subscriberCheck) {
        const became=await settleRelaySignupFailure(db,evidenceId,error,{key:request.destinationCounterKey,reservedAt:now});
        await countSignupRefusal(db,'hosted',error instanceof ProviderDeferredError?'delivery-deferred':'delivery-failed');
        return audience.recordPublicSignupRefusal(email,became);
      }
      // A confirmation that never left Mango waits for the Cron. An uncertain one is never retried automatically.
      if(['waiting','known'].includes(await settleSignupFailure(db,evidenceId,error)))return;
      await countSignupRefusal(db,'hosted','delivery-failed');
      await audience.recordPublicSignupRefusal(email,'Paid checkout confirmation could not be established; no automatic retry.');
    }
  }
}
