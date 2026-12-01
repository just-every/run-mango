import { z } from 'zod';

export const engagementLabels = {
  click: 'Link click',
  order: 'Placed order',
  form: 'Form submission',
  reply: 'SMS reply',
  visit: 'Site visit',
} as const;
export type EngagementKind = keyof typeof engagementLabels;
export const engagementKinds = Object.keys(engagementLabels) as EngagementKind[];
export const maxEngagementWeight = 1_000;
export const maxEngagementDays = 3_650;
const weight = z.number().int().min(0).max(maxEngagementWeight);
export const engagementScoreSchema = z.strictObject({
  decayDays: z.number().int().min(1).max(maxEngagementDays),
  weights: z.strictObject({ click: weight, order: weight, form: weight, reply: weight, visit: weight }),
});

export type EngagementScore = z.infer<typeof engagementScoreSchema>;
export type EngagementEvent = {id:string; kind:EngagementKind; source:string; occurredAt:number};
export const defaultEngagementScore = ():EngagementScore => ({
  decayDays: 30, weights: { click: 1, order: 0, form: 1, reply: 0, visit: 0 },
});

export const engagementCutoff = (score:EngagementScore, now:Date) => now.getTime() - score.decayDays * 86_400_000;
export const weightedEngagementKinds = (score:EngagementScore) => engagementKinds.filter(kind => score.weights[kind] > 0);

export function engagementPoints(event:EngagementEvent, score:EngagementScore, now:Date) {
  return event.occurredAt > engagementCutoff(score, now) && event.occurredAt <= now.getTime() ? score.weights[event.kind] : 0;
}
