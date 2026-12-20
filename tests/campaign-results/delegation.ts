import { commit } from './agent-newsletter'

export const delegate = 'mango.issues.delegate'
export const scope = 'campaigns:delegate'
export const plan = { subjects: ['Orange harvest', 'Saturday market'], defaultVariant: 0,
  audiencePercent: 50, durationMinutes: 1, minimumClickPercent: 10 }
export async function enable(site, retrospective = true, subjectTests = true) {
  const path = '/api/settings/campaign-approval'
  const { delegation } = await site.api(path)
  return site.api(path, 'PUT', { expectedId: delegation.id, delegation: { retrospective, subjectTests } })
}
export const delegated = review => ({ ...commit(review), delegation_id: review.delegation_id })
export async function experiment(site, durationMinutes = plan.durationMinutes) {
  const { campaign_id, revision_id } = await site.draft()
  await site.api('/api/campaign-revisions/' + revision_id, 'PATCH', {
    trackingEnabled: true, emailBody: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>', subjectTest: { ...plan, durationMinutes },
  })
  return site.review(campaign_id)
}
