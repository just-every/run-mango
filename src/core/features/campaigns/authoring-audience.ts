import { z } from 'zod';
import { maxAudienceRuleJson } from '@/core/features/lifecycle/rules';

/** Channels-only clients represent one step per selected channel. */
export const authoringAudienceSchema = z.object({
  campaignId: z.string().min(1).max(160).optional(),
  inclusionRuleJson:z.string().max(maxAudienceRuleJson),
  exclusionRulesJson:z.string().max(maxAudienceRuleJson),
  messageCategory:z.string().min(1).max(160).optional(),
  senderName:z.string().min(1).max(160).optional(),
  channels:z.array(z.enum(['email','sms'])).min(1).max(2),
  stepCounts:z.object({email:z.number().int().min(0).max(25),sms:z.number().int().min(0).max(25)}).strict().optional(),
}).superRefine((value,context)=>{
  if (!value.stepCounts) return;
  if (value.stepCounts.email + value.stepCounts.sms < 1 || value.stepCounts.email + value.stepCounts.sms > 25) context.addIssue({code:'custom',path:['stepCounts'],message:'Select between 1 and 25 steps.'});
  for (const channel of ['email','sms'] as const) if (value.channels.includes(channel) !== (value.stepCounts[channel] > 0)) context.addIssue({code:'custom',path:['stepCounts',channel],message:'Step counts must match the selected channels.'});
});
