import { contactLink } from '@/core/features/campaigns/contact-links';
import { subjectTestEnd, subjectTestSize, type SubjectTest } from '@/core/features/campaigns/subject-test';
import type { Platform } from '@/core/shared/platform';
import { savedSenderRevisionGuard } from '../settings/sender-persistence';
import { installationValues, scheduledAgentGuard } from './schedule-authority';
import type { ApprovalCheck } from './repository';
import type { CampaignRevisionSnapshot, FrozenCandidate } from './types';

export function subjectTestCheck(snapshot: CampaignRevisionSnapshot, candidates: FrozenCandidate[], now: Date): ApprovalCheck {
  const test = snapshot.revision.subjectTest!;
  const [step] = snapshot.steps;
  const eligible = candidates.filter(candidate => candidate.channels.email).length;
  const size = subjectTestSize(test, eligible);
  let detail: string | undefined;
  if (snapshot.steps.length !== 1 || step.channel !== 'email') {
    detail = 'A subject-line test requires a single email step.';
  } else if (step.scheduleMode === 'recipient-local') {
    detail = 'Choose fixed-time scheduling to run a subject-line test.';
  } else if (subjectTestEnd(test, step.scheduledAt, now) >= step.sendByAt.getTime()) {
    detail = 'End the subject-line test before the email send-by deadline.';
  } else if (!snapshot.revision.trackingEnabled || !snapshot.links.some(link => !contactLink(link.destinationUrl))) {
    detail = 'Turn on click tracking and add a trackable link to the email for the subject-line test.';
  } else if (size < test.subjects.length) {
    detail = 'Increase the test audience so every subject line has at least one eligible recipient.';
  }
  return {
    kind: 'experiment.subject-lines',
    status: detail ? 'blocked' : 'passed',
    blocking: detail !== undefined,
    detail: detail ?? `${size} of ${eligible} eligible email recipients will be split among ${test.subjects.length} subject lines. The others will wait for the result.`,
  };
}

export function assignSubjectTestVariants(test: SubjectTest, candidates: FrozenCandidate[]) {
  const identities = candidates.filter(candidate => candidate.channels.email).map(candidate => candidate.contactIdentityKey);
  const size = subjectTestSize(test, identities.length);
  const variants = new Map<string, number>();
  // Sample without replacement, then distribute the sample as evenly as possible.
  for (let index = 0; index < size; index++) {
    const selected = index + Math.floor(Math.random() * (identities.length - index));
    [identities[index], identities[selected]] = [identities[selected], identities[index]];
    variants.set(identities[index], index % test.subjects.length);
  }
  return variants;
}

export async function decideSubjectTest(platform: Platform, stepId: string, revisionId: string, now: Date) {
  // A single write freezes the observed counts and the decision together. Clicks
  // at or after the cutoff can still appear in reports without changing the result.
  await platform.database.$client.prepare(`
    WITH experiment AS (
      SELECT av.subject_test_json config, av.subject_test_ends_at cutoff
      FROM campaign_revisions av
      JOIN campaigns c ON c.id = av.campaign_id AND c.active_revision_id = av.id
      JOIN campaign_steps s ON s.revision_id = av.id
      WHERE av.id = ?2 AND s.id = ?1 AND c.state IN ('scheduled', 'dispatching')
        AND av.subject_test_ends_at <= ?3 AND COALESCE(s.dispatch_until, s.send_by_at) > ?3
        AND av.state='approved' AND (av.approved_by_operator_id IS NOT NULL OR (
          ${savedSenderRevisionGuard('av')} AND ${scheduledAgentGuard}))
    ),
    stats AS (
      SELECT subject.key variant, COUNT(r.id) accepted, COUNT(CASE WHEN EXISTS (
        SELECT 1 FROM link_click_facts f WHERE f.recipient_step_id = r.id
          AND f.automated = 0 AND f.occurred_at < e.cutoff
      ) THEN 1 END) clicked
      FROM experiment e, json_each(e.config, '$.subjects') subject
      LEFT JOIN recipient_steps r ON r.step_id = ?1 AND r.revision_id = ?2
        AND r.subject_test_variant = subject.key
        AND COALESCE(r.handed_off_at, r.provider_accepted_at, r.delivered_at) < e.cutoff
      GROUP BY subject.key
    ),
    best AS (
      SELECT * FROM stats ORDER BY 1.0 * clicked / NULLIF(accepted, 0) DESC, variant LIMIT 1
    ),
    decision AS (
      SELECT b.variant, json_extract(e.config, '$.defaultVariant') fallback,
        CASE
          WHEN EXISTS (SELECT 1 FROM stats WHERE accepted = 0) THEN 'missing-handoffs'
          WHEN 100.0 * b.clicked < json_extract(e.config, '$.minimumClickPercent') * b.accepted THEN 'below-threshold'
          WHEN EXISTS (SELECT 1 FROM stats s WHERE s.variant <> b.variant
            AND s.clicked * b.accepted = b.clicked * s.accepted) THEN 'tied'
          ELSE 'winner'
        END reason
      FROM best b, experiment e
    )
    UPDATE step_dispatches
    SET subject_test_result_json = (
      SELECT json_object('variant', CASE WHEN reason = 'winner' THEN variant ELSE fallback END, 'reason', reason,
        'counts', (SELECT json_group_array(json_object('variant', variant, 'accepted', accepted, 'clicked', clicked)) FROM stats))
      FROM decision
    ), updated_at = ?3
    WHERE step_id = ?1 AND revision_id = ?2 AND state = 'dispatching'
      AND subject_test_result_json IS NULL AND EXISTS (SELECT 1 FROM experiment)
  `).bind(stepId, revisionId, now.getTime(), ...installationValues(platform.agentInstallation)).run();
}
