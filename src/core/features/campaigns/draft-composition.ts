import {subjectTestSchema} from './subject-test';
import {mobileSettingsSchema} from './email-mobile';
import { completeInclusionRuleSchema, completeExclusionRuleSchema, maxAudienceRuleJson } from '@/core/features/lifecycle/rules';
import { z } from 'zod';
import {parseAnalyticsPolicy} from '@/core/features/settings/analytics-policy';
import { defaultSendByLocalTime, localDateAtTime, isIanaTimeZone, resolveLocalInstant } from '@/core/features/lifecycle/schedule';
import { productConfig } from '@/ext/config';

const channel = z.enum(['email', 'sms']);
const resolvedInstant = z.string().datetime({ offset: true });

const draftStep = z
  .object({
    channel,
    scheduleMode: z.enum(['fixed', 'recipient-local']).default('fixed'),
    timezone: z.string().min(1).max(100).refine(isIanaTimeZone, 'An IANA time zone is required.'),
    scheduledAt: resolvedInstant.optional(),
    localScheduledAt: z.string().optional(),
    sendByAt: resolvedInstant.optional(),
    localSendByAt: z.string().optional(),
    whyThisTime: z.string().min(1).max(1_000),
  })
  .transform((step, context) => {
    if (step.scheduleMode === 'recipient-local') {
      if (step.channel !== 'email') context.addIssue({code:'custom', path:['scheduleMode'], message:'Recipient-local scheduling is available for email.'});
      if (step.timezone !== productConfig.storeTimezone) context.addIssue({code:'custom', path:['timezone'], message:'Recipient-local scheduling uses the newsletter time zone as fallback.'});
    }
    const resolve = (local: string | undefined, instant: string | undefined, field: string) => {
      if (local !== undefined) {
        const result = resolveLocalInstant(local, step.timezone);
        if (result.status !== 'resolved') { context.addIssue({code:'custom', path:[field], message:result.detail}); return ''; }
        if (instant && Date.parse(instant) !== Date.parse(result.instant)) context.addIssue({code:'custom', path:[field], message:'Local time and resolved UTC instant disagree.'});
        return result.instant;
      }
      if (!instant) context.addIssue({code:'custom', path:[field], message:'Choose a local date and time.'});
      return instant ?? '';
    };
    const scheduledAt = resolve(step.localScheduledAt, step.scheduledAt, 'localScheduledAt');
    const defaultDeadline = !step.sendByAt && !step.localSendByAt && scheduledAt
      ? localDateAtTime(new Date(scheduledAt), step.timezone, productConfig.defaultSendByLocalTime ?? defaultSendByLocalTime) : undefined;
    const sendByAt = resolve(step.localSendByAt ?? defaultDeadline, step.sendByAt, 'localSendByAt');
    if (Date.parse(sendByAt) <= Date.parse(scheduledAt)) context.addIssue({code:'custom', message:'Send-by must be after the resolved send instant.'});
    if (step.scheduleMode === 'recipient-local' && [scheduledAt, sendByAt].some(time => Date.parse(time) % 60_000)) {
      context.addIssue({code:'custom', path:['scheduledAt'], message:'Recipient-local scheduling uses whole minutes.'});
    }
    return {channel:step.channel, scheduleMode:step.scheduleMode, timezone:step.timezone, scheduledAt, sendByAt, whyThisTime:step.whyThisTime};
  });

const draftLink = z.object({
  label: z.string().min(1).max(160),
  destinationUrl: z.string().url().max(2_000),
});
export const draftLinkLimit = 50;

export const draftCompositionSchema = z
  .object({
    name: z.string().max(160).optional(),
    designTemplateKey: z.string().uuid().optional(),
    // Accepted for older clients only. Persistence always overwrites it from the rules.
    audienceRule: z.string().max(4_000).optional(),
    emailSubject: z.string().max(250).optional(),
    subjectTest: subjectTestSchema.nullable().optional(),
    emailBody: z.string().optional(),
    emailMobile: mobileSettingsSchema.optional(),
    emailText: z.string().optional(),
    preheader: z.string().max(250).optional(),
    smsBody: z.string().max(1_600).optional(),
    senderName: z.string().max(160).optional(),
    fromEmail: z.union([z.string().email(), z.literal('')]).optional(),
    replyToEmail: z.union([z.string().email(), z.literal('')]).optional(),
    smsSender: z.string().max(160).optional(),
    physicalAddress: z.string().max(500).optional(),
    messageCategory: z.string().min(1).max(160).optional(),
    inclusionRuleJson: z.string().min(1).max(maxAudienceRuleJson).refine(value=>{try{const result=completeInclusionRuleSchema.safeParse(JSON.parse(value));return result.success;}catch{return false;}}, 'Use valid structured audience conditions.').optional(),
    exclusionRulesJson: z.string().min(2).max(maxAudienceRuleJson).refine(value=>{try{const result=z.array(completeExclusionRuleSchema).max(50).safeParse(JSON.parse(value));return result.success;}catch{return false;}}, 'Use valid structured exclusions.').optional(),
    sourceTypesJson: z.string().min(2).max(2_000).optional(),
    trackingEnabled: z.boolean().optional(),
    utmPolicyJson: z.string().max(2000).nullable().refine(value=>{try{if(value!==null)parseAnalyticsPolicy(JSON.parse(value));return true;}catch{return false;}},'Use valid static analytics defaults.').optional(),
    links: z.array(draftLink).max(draftLinkLimit).optional(),
    steps: z.array(draftStep).max(25).optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: 'At least one draft composition field is required.',
  });

export type DraftComposition = z.infer<typeof draftCompositionSchema>;
export type DraftStep = z.infer<typeof draftStep>;
