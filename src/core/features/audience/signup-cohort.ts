import { z } from 'zod'

export const signupSources = ['Email', 'Social', 'Search', 'Referral', 'Paid', 'Embed', 'Direct', 'Mango', 'unknown'] as const
export const confirmationMethods = ['confirmation_link', 'imported_confirmation_time', 'unknown'] as const

/** A fixed, half-open confirmation window. No recipient identifiers belong in a rule. */
export const signupCohortSchema = z.strictObject({
  list: z.string().max(160).regex(/^[A-Za-z0-9_-]+$/),
  source: z.enum(signupSources),
  confirmed_by: z.enum(confirmationMethods),
  from: z.iso.datetime({ precision: 3 }),
  to: z.iso.datetime({ precision: 3 }),
}).refine(scope => scope.from < scope.to && (scope.confirmed_by === 'confirmation_link' || scope.source === 'unknown'))

export type SignupCohort = z.infer<typeof signupCohortSchema>

export function describeSignupCohort(scope: SignupCohort) {
  return `Confirmed email signups for ${scope.list} from ${scope.source} (${scope.confirmed_by.replaceAll('_', ' ')}), first confirmation from ${scope.from} inclusive to ${scope.to} exclusive`
}
