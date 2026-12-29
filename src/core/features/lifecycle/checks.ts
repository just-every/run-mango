import {reputationFigures,reputationRule} from './reputation-figures';
import {CatalogUnavailable} from '@/core/features/campaigns/catalog-blocks';
import { emailContentAdvisories } from '@/core/features/campaigns/email-advisories';
import { emailSizeAdvisory } from '@/core/features/campaigns/email-size-advisory';
import { savedEmailSize } from '@/core/features/campaigns/saved-email-size';
import { formatEmailSize, type EmailSize } from '@/core/features/campaigns/email-size';
import { companyMailChecks } from '@/core/features/company-mail/approval';
import { companyMailRelay } from '@/core/features/company-mail/connection';
import { allowedPerMinute, overlapCheck, ownPaceCheck, seriesNearCheck, type SendWindow } from './send-window';
import { relaySignedReason } from '@/core/features/sender-verification/types';
import { contactLink } from '@/core/features/campaigns/contact-links';
import { blockedLinkHosts } from './link-checks';
import { blockedImage, blockedLink } from '@/core/features/campaigns/link-reasons';
import { demoLinkOrigin } from '@/core/features/bootstrap/demo-links';
import { textLinkDestinations } from '@/core/features/campaigns/message-links';
import { managedSmsText, smsComplianceBlock } from '@/core/features/sms/content';
import {activeProviderHolds} from './provider-holds';
import {reputationRestricted} from './reputation-guard';
import { smsProgrammeSchema, smsWindow } from '@/core/features/sms/policy';
import { smsSegments } from '@/core/features/sms/segments';
import { emailSubjectAdvisory } from './advisory-policy';
import { emailConsentScope } from './email-consent-scope';
import { postalAddressWait, revisionMatchesSender } from '@/core/features/settings/sender-validation';
import { authoredBody, htmlToText } from '@/core/features/campaigns/authoring-content';
import { senderReasonText } from '@/core/features/sender-verification/reason-text';
import { invalidMessagePersonalisation } from '@/core/features/campaigns/message-content';
import { inspectEmailHtml } from '@/core/features/campaigns/email-html-policy';
import { parseStructuredRules } from './rules';
import { summarizeAudienceRules } from '@/core/features/campaigns/audience-summary';
import { prepareApprovalChecks } from './checks-preparation';
import { isIanaTimeZone, type planRecipientLocalSteps } from './schedule';
import type { ApprovalCheck, LifecycleRepository } from './repository';
import type { CampaignRevisionSnapshot, FrozenCandidate, LifecyclePlatform, SenderCapabilities } from './types';

function check(kind: string, passed: boolean, detail: string, blocking = true): ApprovalCheck {
  return { kind, status: passed ? 'passed' : 'blocked', detail, blocking: blocking && !passed };
}

function contentChecks(snapshot: CampaignRevisionSnapshot, allowedHosts: string[], ownOrigin: URL, demoOrigin?: string) {
  const { revision, links, steps } = snapshot;
  const selected = new Set(steps.map((step) => step.channel));
  const findings: ApprovalCheck[] = [];
  findings.push(check('campaign.name', Boolean(revision.name.trim()), 'Add a campaign name before approval.'));
  findings.push(check('audience.structured-rule', parseStructuredRules(revision.inclusionRuleJson, revision.exclusionRulesJson).ok,
    summarizeAudienceRules(revision.inclusionRuleJson, revision.exclusionRulesJson)));
  findings.push(check('schedule.steps', steps.length > 0 && steps.every((step) => step.sendByAt > step.scheduledAt),
    'Each step requires a resolved UTC instant before its send-by deadline.'));
  findings.push(check('schedule.timezone', steps.every((step) => isIanaTimeZone(step.timezone)),
    'Each step requires a valid IANA time zone.'));

  const htmlPolicy = inspectEmailHtml(revision.emailBody, undefined, demoOrigin);
  const blockedLinks = [...new Set([...links.map((link) => link.destinationUrl), ...htmlPolicy.rejectedLinks])]
    .flatMap((destination) => { const blocked = blockedLink(destination, allowedHosts, demoOrigin); return blocked ? [{destination, ...blocked}] : []; });
  const blockedImages = htmlPolicy.images.flatMap((source) => { const blocked = blockedImage(source, allowedHosts, ownOrigin); return blocked ? [{destination: source, ...blocked}] : []; });
  const directHosts = [...blockedLinks, ...blockedImages].flatMap(({destination, host}) => host ? [{destination, inspection: {ok: false, detail: '', blockedHost: host}}] : []);
  findings.push({...check('message.links', blockedLinks.length + blockedImages.length === 0,
    blockedLinks.length + blockedImages.length ? `Blocked links: ${blockedLinks.map((item) => `${item.destination} (${item.reason})`).join('; ')}${blockedImages.length ? `${blockedLinks.length ? '; ' : ''}Blocked images: ${blockedImages.map((item) => `${item.destination} (${item.reason})`).join('; ')}` : ''}` : `Every destination is an allowed HTTPS or contact link${demoOrigin ? ', or a page of this demo' : ''}.`),
    blockedHosts: blockedLinkHosts(directHosts)});

  findings.push(check('message.content', htmlPolicy.issues.length === 0, htmlPolicy.issues.length
    ? htmlPolicy.issues.join(' ')
    : 'Email HTML uses the allowed tags, attributes, inline styles and validated destinations, and hides no text.'));
  const missingFallback = invalidMessagePersonalisation(revision);
  findings.push(check('message.personalisation', missingFallback.length === 0,
    missingFallback.length ? `Invalid personalisation or missing fallback: ${missingFallback.join(', ')}` : 'Every personalisation token carries an explicit fallback.'));

  if (selected.has('email')) {
    findings.push(...emailContentAdvisories(revision, revision.subjectTest?.subjects));
    const subjects = revision.subjectTest?.subjects ?? [revision.emailSubject];
    subjects.forEach((subject, index) => {
      const advisory = emailSubjectAdvisory(subject, revision.subjectTest ? index : undefined);
      if (advisory) findings.push(advisory);
    });
    const emailComplete = Boolean(
      revision.emailSubject.trim() && revision.emailBody.trim() && revision.emailText.trim() && revision.preheader.trim()
      && revision.senderName.trim() && revision.fromEmail.trim() && revision.replyToEmail.trim() && revision.physicalAddress.trim(),
    );
    const required = {subject:revision.emailSubject, 'message body':htmlToText(authoredBody(revision.emailBody)).replace(/\{\{(?:physical_address|unsubscribe_url)\}\}/g, '').replace(/Unsubscribe|[()]/g, '').trim(), 'plain-text body':revision.emailText, preheader:revision.preheader, 'sender name':revision.senderName, 'from email':revision.fromEmail, 'reply-to email':revision.replyToEmail, 'postal address':revision.physicalAddress};
    const missingContent = Object.entries(required).filter(([,value]) => !value.trim()).map(([name]) => name);
    findings.push(check('message.email-identity', emailComplete && !missingContent.length, missingContent.length ? `Add the missing ${missingContent.join(', ')} before approval.` : 'All required email content and identity fields are present.'));
    const hasUnsubscribe = htmlPolicy.anchors.some(anchor => anchor.href === '{{unsubscribe_url}}' && anchor.label.length > 0) && revision.emailText.includes('{{unsubscribe_url}}');
    findings.push(check('message.email-unsubscribe', hasUnsubscribe, 'HTML requires a visibly labelled managed unsubscribe link; plain text must carry the same managed URL.'));
    const hasPhysicalAddress = revision.emailBody.includes('{{physical_address}}') && revision.emailText.includes('{{physical_address}}');
    findings.push(check('message.email-address', hasPhysicalAddress, 'HTML and plain-text email bodies must both carry the managed physical postal address.'));
    const htmlDestinations = new Set(htmlPolicy.anchors.filter(anchor => anchor.href !== '{{unsubscribe_url}}').map(anchor => anchor.href.replaceAll('&amp;', '&')));
    const textDestinations = new Set([...textLinkDestinations(revision.emailText), ...links.filter(link => contactLink(link.destinationUrl) && revision.emailText.includes(`(${link.destinationUrl})`)).map(link => link.destinationUrl)]);
    const savedDestinations = new Set(links.map(link => link.destinationUrl));
    const missing = [...new Set([...htmlDestinations, ...textDestinations, ...savedDestinations])].filter(destination => !htmlDestinations.has(destination) || !textDestinations.has(destination) || !savedDestinations.has(destination));
    findings.push(check('message.multipart-equivalence', missing.length === 0,
      missing.length ? `HTML links, plain-text URLs and saved destinations differ: ${missing.join(', ')}` : 'HTML links and plain-text URLs match the exact saved destination set.'));

  }
  if (selected.has('sms')) {
    findings.push(check('message.sms-compliance',Boolean(revision.smsBody.trim()),'A non-empty SMS body is required. Mango appends the exact configured programme, sender, frequency, jurisdiction and STOP/HELP disclosure.'));
  }
  return findings;
}

function adapterChecks(
  channel: 'email' | 'sms',
  capabilities: SenderCapabilities,
  requiredReconciliationMs: number,
) {
  const prefix = channel === 'email' ? 'mail.sender.v1' : 'sms.sender.v1';
  // Without a provider there is nothing else to check; one blocker says so.
  if (!capabilities.configured) return [check(`${prefix}.configured`, false, capabilities.detail)];
  if (capabilities.handoffPolicy === 'single-attempt') return [
    check(`${prefix}.configured`, capabilities.configured && capabilities.canSendMarketing, capabilities.detail),
    check(`${prefix}.single-attempt`, channel === 'email',
      'Each copy is handed to your provider once. Only a copy the provider clearly refused is tried again. A copy with an unclear answer is never sent again; the campaign page lists it for review.'),
  ];
  return [
    check(`${prefix}.configured`, capabilities.configured && capabilities.canSendMarketing, capabilities.detail),
    check(`${prefix}.deduplication`, capabilities.effectiveDeduplication,
      capabilities.effectiveDeduplication ? 'Provider-effective idempotency is available.' : 'Provider-effective idempotency is unavailable.'),
    check(`${prefix}.reconciliation`, capabilities.effectiveReconciliation && capabilities.reconciliationWindowMs >= requiredReconciliationMs,
      `Provider lookup window ${capabilities.reconciliationWindowMs}ms; Mango requires at least ${requiredReconciliationMs}ms.`),
    check(`${prefix}.deduplication-window`, capabilities.deduplicationWindowMs >= requiredReconciliationMs,
      `Provider deduplication window ${capabilities.deduplicationWindowMs}ms; Mango requires at least ${requiredReconciliationMs}ms.`),
  ];
}

type CheckInput = Pick<Parameters<typeof runApprovalChecks>[0], 'snapshot' | 'recipientLocalSchedule' | 'candidates' | 'platform' | 'now'>;
const emailsOf = (candidates: FrozenCandidate[]) => candidates.flatMap(candidate => candidate.channels.email?.destination ?? []);

function emailWindow(step: CampaignRevisionSnapshot['steps'][number], { snapshot, recipientLocalSchedule, now }: CheckInput) {
  const longest = recipientLocalSchedule.get(step.id)?.longestWindowMs;
  return {id: step.id, opens: Math.max(now.getTime(), step.scheduledAt.getTime()), sendBy: longest ? step.scheduledAt.getTime() + longest : step.sendByAt.getTime(),
    timeZone: step.timezone, testMs: (snapshot.revision.subjectTest?.durationMinutes ?? 0) * 60_000};
}

/** Whether everybody's copy can leave in time, and whether another letter is near. The company's mail service has a pace
 * of its own, which companyMailChecks counts. */
async function sendingTimeChecks(input: CheckInput, windows: ReturnType<typeof emailWindow>[], mail: SenderCapabilities): Promise<ApprovalCheck[]> {
  const { platform, snapshot, candidates, now } = input, emails = emailsOf(candidates);
  if (!emails.length || !windows.length || !mail.configured || !mail.canSendMarketing) return [];
  const checks: ApprovalCheck[] = [];
  if (!companyMailRelay(platform.config)) {
    const allowed = await allowedPerMinute(platform);
    const paces = windows.map(window => {
      const local = input.recipientLocalSchedule.get(window.id), groups = new Map<number, SendWindow & {people: number}>();
      for (const at of local ? local.recipients.values() : []) {
        const group = groups.get(at.scheduledAt) ?? {...window, opens: Math.max(now.getTime(), at.scheduledAt), sendBy: at.sendByAt, people: 0};
        group.people++; groups.set(at.scheduledAt, group);
      }
      return ownPaceCheck(local ? [...groups.values()] : [{...window, people: emails.length}], window, allowed);
    });
    checks.push(paces.find(pace => pace.blocking) ?? paces[0]!);
  }
  const whole = {...windows[0]!, opens: Math.min(...windows.map(window => window.opens)), sendBy: Math.max(...windows.map(window => window.sendBy))};
  return [...checks, ...await overlapCheck(platform, snapshot.campaign.id, emails, whole), ...await seriesNearCheck(platform, emails, whole)];
}

export async function runApprovalChecks(input: {
  snapshot: CampaignRevisionSnapshot;
  recipientLocalSchedule: ReturnType<typeof planRecipientLocalSteps>['schedule'];
  candidates: FrozenCandidate[];
  platform: LifecyclePlatform;
  repository: LifecycleRepository;
  now: Date;
  sizeForSave?: boolean;
  prepared?: Awaited<ReturnType<typeof prepareApprovalChecks>>;
}) {
  const { snapshot, platform, now } = input;
  // Read independent settings together, while retaining the previous error
  // precedence when more than one operation fails.
  const value = <T,>(result: PromiseSettledResult<T>): T => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  };
  const prepared = input.prepared ?? await prepareApprovalChecks(snapshot, platform);
  const selected = new Set(snapshot.steps.map((step) => step.channel));
  const baseReconciliationWindow = platform.config.unresolvedProviderOutcomeHours * 60 * 60_000
    + platform.config.providerReconciliationIntervalMinutes * 2 * 60_000;
  const requiredWindow = (channel: 'email' | 'sms') => baseReconciliationWindow + Math.max(
    0,
    ...snapshot.steps.filter((step) => step.channel === channel)
      .map((step) => input.recipientLocalSchedule.get(step.id)?.longestWindowMs
        ?? (step.sendByAt.getTime() - step.scheduledAt.getTime())),
  );
  const [results, smsResults] = await Promise.all([prepared.results, Promise.allSettled([
    selected.has('sms') && platform.sms ? Promise.all([
      platform.sms.capabilities(),
      Promise.all([...new Set(input.candidates.flatMap((item) => item.channels.sms?.country ?? []))]
        .map((country) => platform.sms!.validateSender(snapshot.revision.smsSender, country))),
    ]) : undefined,
  ])]);
  const smsResult = smsResults[0];
  const [mailResult, linkResult] = results;
  const [mailCapabilities, mailInspection] = value(mailResult);
  const demoOrigin = demoLinkOrigin(platform.config);
  const checks = contentChecks(snapshot, platform.config.allowedLinkHosts.map((host) => host.toLowerCase()), platform.config.publicBaseUrl, demoOrigin);
  const sms = value(smsResult);
  const smsCapabilities = sms?.[0];
  const smsValidations = sms?.[1] ?? [];
  if (selected.has('sms') && !platform.sms) {
    const smsModule = platform.config.modules.sms;
    checks.push(check('sms.sender.v1.configured', false, smsModule.enabled
      ? 'The SMS adapter is unavailable despite complete module configuration.'
      : smsModule.detail));
  }
  const linkInspections = value(linkResult);
  const blockedDestinations = linkInspections.filter(({ inspection }) => !inspection.ok);
  checks.push({...check('message.links.resolved', blockedDestinations.length === 0,
    blockedDestinations.length
      ? `Blocked transmitted links: ${blockedDestinations.map(({ destination, inspection }) => `${destination} (${inspection.detail})`).join('; ')}`
      : `${linkInspections.length} transmitted destinations passed HTTPS or contact-link checks${demoOrigin ? ' or are pages of this demo' : ''}.`),
    blockedHosts: blockedLinkHosts(blockedDestinations)});
  const configured = platform.config.mailSender;
  if (selected.has('email')) {
    let measured: EmailSize | undefined;
    try {
      // Save bounds the whole selection and falls back to all names when sources
      // are unavailable. Only approval can narrow it to eligible email readers.
      measured = await savedEmailSize(platform.database, snapshot.revision, {
        publicBaseUrl: platform.config.publicBaseUrl.toString(), openTrackingEnabled: true,
        includePreferenceLink: snapshot.revision.state === 'draft' || snapshot.revision.preferenceLinkEnabled,
        audienceContactIds: input.sizeForSave ? undefined
          : input.candidates.filter(candidate => candidate.channels.email).map(candidate => candidate.contactId),
      }, false);
      checks.push(check('message.email-size', !measured.exceedsLimit, formatEmailSize(measured)));
      const sizeAdvisory = emailSizeAdvisory(measured);
      if (sizeAdvisory) checks.push(sizeAdvisory);
    } catch (error) {
      if (!(error instanceof CatalogUnavailable)) throw error;
      checks.push(check('message.catalog', false, error.message));
    }
    const inspection = mailInspection!;
    checks.push(...adapterChecks('email', mailCapabilities, requiredWindow('email')));
    // The shortest window decides. A letter approved after its send time has only what is left of it.
    const windows = snapshot.steps.filter(step => step.channel === 'email').map(step => emailWindow(step, input))
      .sort((left, right) => left.sendBy - left.opens - right.sendBy + right.opens);
    checks.push(...await companyMailChecks(platform, {subjects:snapshot.revision.subjectTest?.subjects??[snapshot.revision.emailSubject], size:measured,
      emails:emailsOf(input.candidates), window:windows[0]}));
    checks.push(...await sendingTimeChecks(input, windows, mailCapabilities));
    // An approved letter keeps its send-by time. Refusing the rest of it because not everybody can be reached would reach nobody.
    if (snapshot.revision.state !== 'draft') for (const pace of checks) if (pace.sendingTime && pace.blocking) Object.assign(pace, {blocking: false, status: 'advisory'});
    if(mailCapabilities.deliveryEventsVerified!==undefined)checks.push(check('delivery-events-missing',mailCapabilities.deliveryEventsVerified,'A signed delivered event for the Owner sender check is required.'));
    const holds=await activeProviderHolds(platform.database,mailCapabilities.provider??platform.config.mailProvider??'resend','email',snapshot.revision.fromEmail);
    checks.push(check('provider.restrictions',holds.length===0,holds.length?holds.map(h=>`${h.provider} ${h.scope}: ${h.detail}`).join('; '):'No observed provider restriction.'));
    if (mailCapabilities.configured) {
      checks.push(check('message.email-sender', inspection.ready && Boolean(inspection.lease), senderReasonText(inspection.reason)));
      const authentication = inspection.authentication;
      const relaySigned = inspection.ready && inspection.reason === relaySignedReason;
      checks.push(check('message.email-authentication', relaySigned || Boolean(authentication?.spf && authentication.dkim && authentication.dmarc && authentication.aligned),
        relaySigned ? senderReasonText(relaySignedReason) : 'SPF, DKIM, DMARC, and visible From-domain alignment must all pass.'));
    }
    checks.push(check('message.email-configured-identity',
      revisionMatchesSender(snapshot.revision, configured),
      configured.physicalAddress.trim() ? 'The saved sender identity must exactly match the configured business identity.' : postalAddressWait));
    const consentScope = emailConsentScope(input.candidates, snapshot.revision);
    checks.push(check('message.email-consent-scope', consentScope.passed, consentScope.detail));
    const reputation = await input.repository.reputation(snapshot.revision.fromEmail, 'email',
      new Date(now.getTime() - platform.config.deliverabilityReportingWindowDays * 86_400_000));
    const internalBlock = reputationRestricted(reputation);
    checks.push(check('message.sending-reputation', !internalBlock,
      `${reputationFigures(reputation,platform.config.deliverabilityReportingWindowDays)} ${reputationRule}`));
  }
  if (selected.has('sms')) {
    const smsModule=platform.config.modules.sms,policy=smsModule.enabled?smsProgrammeSchema.safeParse(smsModule.config.programme):undefined;
    const configured=policy?.success?policy.data:undefined;
    checks.push(check('message.sms-programme',Boolean(configured && smsModule.enabled && snapshot.revision.smsSender===smsModule.config.confirmationSender && snapshot.revision.messageCategory===configured.category), configured&&smsModule.enabled?`Managed disclosure appended to every SMS: ${smsComplianceBlock(configured,smsModule.config.confirmationSender)}`:'Configure the SMS sender and programme before approval.'));
    const disclosed=configured&&smsModule.enabled?managedSmsText(snapshot.revision.smsBody,configured,smsModule.config.confirmationSender):snapshot.revision.smsBody;
    checks.push(check('message.sms-segments',smsSegments(disclosed).segments<=10, `Draft plus managed disclosure estimate: ${smsSegments(disclosed).segments} ${smsSegments(disclosed).encoding} segments before recipient personalisation and tracked links. Final text is counted again at handoff; provider limit is 10 parts.`));
    checks.push(check('message.sms-policy',Boolean(configured && input.candidates.every(candidate=>{const sms=candidate.channels.sms;if(!sms)return true;const decision=smsWindow(configured,now,sms.timeZone??null,sms.timeZoneEvidenceSource??null,sms.timeZoneEvidenceAt?.getTime()??null);return decision.allowed||decision.reason==='sms-quiet-window';})), 'Current provider, jurisdiction and recipient window evidence and fresh recipient location are required; handoff waits for their intersection.'));
    if (smsCapabilities) {
      checks.push(...adapterChecks('sms', smsCapabilities, requiredWindow('sms')));
      const holds=await activeProviderHolds(platform.database,'mobile-message','sms',snapshot.revision.smsSender);
      checks.push(check('sms.provider-restrictions',holds.length===0,holds.length?holds.map(h=>String(h.detail)).join('; '):'No observed provider restriction.'));
      checks.push(check('message.sms-sender', smsValidations.every((item) => item.ready),
        smsValidations.length ? smsValidations.map((item) => item.detail).join('; ') : 'Recipient jurisdiction is missing; registered sender cannot be confirmed.'));
    }
    checks.push(check('message.sms-location-evidence', input.candidates.every((candidate) => {
      const sms = candidate.channels.sms;
      return !sms || Boolean(sms.country && sms.timeZone && sms.timeZoneEvidenceAt && sms.timeZoneEvidenceSource);
    }), 'Every SMS candidate requires recorded recipient-local country and time-zone evidence.'));
    checks.push(check('message.sms-consent-scope', input.candidates.every((candidate) => {
      const sms = candidate.channels.sms;
      return !sms || Boolean(
        sms.consents.some((consent) =>
          consent.destination === sms.destination
          && consent.smsProgramme === configured?.programme
          && consent.brandOrLegalSender === configured?.brand
          && consent.frequencyDisclosure === configured?.frequency
          && consent.category === snapshot.revision.messageCategory
          && consent.jurisdiction === sms.country),
      );
    }), 'Every SMS destination must have subscribed consent for this programme, category, and jurisdiction.'));
  }
  return { checks, mailCapabilities, smsCapabilities, senderLease: mailInspection?.lease };
}
