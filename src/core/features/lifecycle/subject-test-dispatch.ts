import { contactLink } from '@/core/features/campaigns/contact-links';
import { storedSubjectTestSchema, subjectTestEnd, subjectTestSize, type SubjectTest, type SubjectTestCount } from '@/core/features/campaigns/subject-test';
import { subjectTestOutcome, subjectTestSampleSize } from '@/core/features/campaigns/subject-test-statistics';
import type { Database } from '@/core/platform/db/client';
import type { ApprovalCheck } from './repository';
import type { CampaignRevisionSnapshot, FrozenCandidate } from './types';

export function subjectTestCheck(snapshot: CampaignRevisionSnapshot, candidates: FrozenCandidate[], now: Date): ApprovalCheck {
  const test = snapshot.revision.subjectTest!;
  const [step] = snapshot.steps;
  const eligible = candidates.filter(candidate => candidate.channels.email).length;
  const size = subjectTestSize(test, eligible);
  const required = subjectTestSampleSize(test);
  let detail: string | undefined;
  if (snapshot.steps.length !== 1 || step.channel !== 'email') {
    detail = 'A subject-line test requires a single email step.';
  } else if (subjectTestEnd(test, step.scheduledAt, now) >= step.sendByAt.getTime()) {
    detail = 'End the subject-line test before the email send-by deadline.';
  } else if (!snapshot.revision.trackingEnabled || !snapshot.links.some(link => !contactLink(link.destinationUrl))) {
    detail = 'Turn on click tracking and add a trackable link to the email for the subject-line test.';
  } else if (size < test.subjects.length) {
    detail = 'Increase the test audience so every subject line has at least one eligible recipient.';
  } else if (required === undefined) {
    detail = 'Save the baseline click rate and minimum detectable effect before approval.';
  }
  const planned = `${size} of ${eligible} eligible email recipients will be split among ${test.subjects.length} subject lines.`;
  const tooSmall = required !== undefined && size < required * test.subjects.length;
  return {
    kind: 'experiment.subject-lines',
    status: detail ? 'blocked' : tooSmall ? 'advisory' : 'passed',
    blocking: detail !== undefined,
    detail: detail ?? (tooSmall
      ? `${planned} The plan needs ${required} accepted emails per subject, so the remainder will receive the default subject.`
      : `${planned} The others will wait for the result.`),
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

// These rows authorize recording statistics. Recipient handoff has its own
// active-campaign, consent and send-by checks, including after a pause.
const dueExperiments = `
  SELECT v.id revisionId, s.id stepId, v.subject_test_json config, v.subject_test_ends_at cutoff
  FROM campaign_revisions v
  JOIN campaigns c ON c.id = v.campaign_id AND c.active_revision_id = v.id
  JOIN campaign_steps s ON s.revision_id = v.id
  JOIN step_dispatches d ON d.step_id = s.id AND d.revision_id = v.id
  WHERE v.state = 'approved' AND v.subject_test_ends_at <= ?1
    AND c.state IN ('scheduled', 'dispatching', 'paused', 'completed')
    AND d.subject_test_result_json IS NULL`;

export async function recordDueSubjectTests(database: Database, now: Date) {
  // A test can outlive its queued recipients or its send window. It still
  // owes the operator a cutoff report even if no dispatch job runs again.
  const due = await database.$client.prepare(dueExperiments + ' ORDER BY cutoff, stepId LIMIT 25')
    .bind(now.getTime()).all<{stepId: string; revisionId: string}>();
  for (const row of due.results) await decideSubjectTest(database, row.stepId, row.revisionId, now);
}

export async function decideSubjectTest(database: Database, stepId: string, revisionId: string, now: Date) {
  const client = database.$client;
  const sample = await client.prepare(`
    WITH experiment AS (
      ${dueExperiments} AND s.id = ?2 AND v.id = ?3
    ),
    stats AS (
      SELECT subject.key variant, COUNT(r.id) accepted, COUNT(CASE WHEN EXISTS (
        SELECT 1 FROM link_click_facts f WHERE f.recipient_step_id = r.id
          AND f.automated = 0 AND f.occurred_at < e.cutoff
      ) THEN 1 END) clicked
      FROM experiment e, json_each(e.config, '$.subjects') subject
      LEFT JOIN recipient_steps r ON r.step_id = ?2 AND r.revision_id = ?3
        AND r.subject_test_variant = subject.key
        AND (r.handed_off_at < e.cutoff OR r.provider_accepted_at < e.cutoff OR r.delivered_at < e.cutoff)
      GROUP BY subject.key
    )
    SELECT e.config, e.cutoff, (
      SELECT json_group_array(json_object('variant', variant, 'accepted', accepted, 'clicked', clicked) ORDER BY variant) FROM stats
    ) counts
    FROM experiment e
  `).bind(now.getTime(), stepId, revisionId).first<{config: string; cutoff: number; counts: string}>();
  if (!sample) return;

  const test = storedSubjectTestSchema.parse(JSON.parse(sample.config));
  const result = subjectTestOutcome(test, JSON.parse(sample.counts) as SubjectTestCount[]);
  // Commit the exact counts used for the decision. Concurrent retries can only
  // publish once, while the still-active approved revision owns the step.
  await client.prepare(`
    UPDATE step_dispatches
    SET subject_test_result_json = ?4, updated_at = ?1
    WHERE step_id = ?2 AND revision_id = ?3 AND subject_test_result_json IS NULL
      AND EXISTS (
        ${dueExperiments} AND s.id = ?2 AND v.id = ?3
          AND v.subject_test_ends_at = ?5 AND v.subject_test_json = ?6
      )
  `).bind(Date.now(), stepId, revisionId, JSON.stringify(result), sample.cutoff, sample.config).run();
}
