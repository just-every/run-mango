import { z } from 'zod';
import seed from '../../../../seed.json' with { type: 'json' };

export const preferenceDay = 86_400_000;
export const preferenceDisplayNameLimit = 200;
export const preferenceFrequencies = { 7: 'At most once a week', 30: 'At most once every 30 days' } as const;
export const preferenceFrequency = z.union([z.literal(7), z.literal(30)]);
export const preferenceOptions = z.object({
  frequencies: z.array(preferenceFrequency).max(2).refine(values => new Set(values).size === values.length),
  displayName: z.boolean(),
  textFields: z.array(z.string().min(1).max(100)).max(seed.limits.maxContactProperties).refine(values => new Set(values).size === values.length),
}).strict();

export type PreferenceOptions = z.infer<typeof preferenceOptions>;
export const defaultPreferenceOptions: PreferenceOptions = { frequencies: [7, 30], displayName: true, textFields: [] };
