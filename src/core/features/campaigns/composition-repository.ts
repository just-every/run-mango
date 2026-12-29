import { compareReceipts, receiptInsert, receiptQuery, type AgentSave } from './draft-receipt';
import { draftStepSettings } from './reuse-schema';
import { draftPlacementPositions, draftPlacementWrites } from './reusable-block-draft-guard';
import { ulid } from '@/core/shared/ids';
import { savedEmailSize } from './saved-email-size';
import type { EmailSizeOptions } from './email-size';
import {editSchedule} from './edit-schedule';
import { summarizeAudienceRules, withDerivedAudience } from './audience-summary';
import { authoredBody, htmlToText, normalizeAuthoredContent } from './authoring-content';
import { mobileDocument, mobileEnvelope } from './email-mobile';
import { sponsorBlock, sponsorLink, type BookedSponsor, type SponsorshipBooking } from './sponsorships';
import { draftLinkLimit } from './draft-composition';
import { parseStructuredRules } from '@/core/features/lifecycle/rules';
import { normalizeCampaignActivityRules } from '@/core/features/audience/campaign-activity-rules';
import { createDraft } from './create-draft';
import { authoredExclusionReasons, persistedClaimIsGrounded, restoreExclusionClaims, unavailableTimingClaim } from './persisted-proposal-claims';
import { campaignClaimProjection } from './campaign-claim-projection';
import { asc, eq, getTableColumns, sql } from 'drizzle-orm';

import type { Database } from '@/core/platform/db/client';

import type { DraftComposition } from './draft-composition';
import { campaignReviewSnapshot } from './review-snapshot';
import {
  campaignAudiences,
  campaignAudienceChannelCounts,
  campaignRevisionLinks,
  campaignRevisions,
  campaignSteps,
} from './campaign-schema';

type MutableRevisionField = Exclude<keyof DraftComposition, 'links' | 'steps' | 'designTemplateKey' | 'emailMobile'>;
export type DraftSave = { expectedAt: number } & (AgentSave | { review: boolean; replacePlainText?: boolean });

const revisionColumns: Record<MutableRevisionField, string> = {
  name: 'name',
  audienceRule: 'audience_rule',
  emailSubject: 'email_subject',
  subjectTest: 'subject_test_json',
  emailBody: 'email_body',
  emailText: 'email_text',
  preheader: 'preheader',
  smsBody: 'sms_body',
  senderName: 'sender_name',
  fromEmail: 'from_email',
  replyToEmail: 'reply_to_email',
  smsSender: 'sms_sender',
  physicalAddress: 'physical_address',
  messageCategory: 'message_category',
  inclusionRuleJson: 'inclusion_rule_json',
  exclusionRulesJson: 'exclusion_rules_json',
  sourceTypesJson: 'source_types_json',
  trackingEnabled: 'tracking_enabled',
  utmPolicyJson: 'utm_policy_json',
};

function sameLinks(links: DraftComposition['links'], stored: (typeof campaignRevisionLinks.$inferSelect)[]) {
  return links?.length === stored.length && links.every((link, i) =>
    stored[i].sequence === i + 1 && link.label === stored[i].label && link.destinationUrl === stored[i].destinationUrl);
}

function draftGuard(revisionId: string, savedAt: Date) {
  return `EXISTS (
    SELECT 1 FROM campaign_revisions
    WHERE id = '${revisionId.replaceAll("'", "''")}' AND state = 'draft'
      AND updated_at = ${savedAt.getTime()}
  )`;
}

function revisionUpdate(composition: DraftComposition, updatedAt: Date, revisionId: string, savedAt: Date, actorId?: string, draftAudienceId?: string | null) {
  const fields = (Object.keys(revisionColumns) as MutableRevisionField[]).flatMap((field) =>
    composition[field] === undefined ? [] : [[revisionColumns[field],
      field === 'subjectTest' && composition.subjectTest !== null ? JSON.stringify(composition.subjectTest) : composition[field]] as const],
  );
  if (draftAudienceId !== undefined) fields.push(['draft_audience_id', draftAudienceId]);
  const assignments = [...fields.map(([column]) => `${column} = ?`), 'updated_at = MAX(updated_at + 1, ?)', 'last_editor_operator_id = ?'];
  const values = [...fields.map(([, value]) => value), updatedAt.getTime(), actorId ?? null];
  return {
    sql: `UPDATE campaign_revisions SET ${assignments.join(', ')} WHERE id = ? AND state = 'draft' AND updated_at = ?`,
    values: [...values, revisionId, savedAt.getTime()],
  };
}

const emailSlot = `c.state = 'draft' AND r.state = 'draft' AND c.active_revision_id = r.id
  AND (EXISTS (SELECT 1 FROM campaign_steps WHERE revision_id = r.id AND channel = 'email')
    OR (NOT EXISTS (SELECT 1 FROM campaign_steps WHERE revision_id = r.id)
      AND NOT EXISTS (
        SELECT 1 FROM campaign_draft_step_settings d, json_each(d.settings_json) step
        WHERE d.revision_id = r.id
        GROUP BY d.revision_id HAVING SUM(json_extract(step.value, '$.channel') = 'email') = 0
      )))`;

export function createCampaignCompositionRepository(database: Database, sizeOptions: EmailSizeOptions = {}) {
  async function read(revisionId: string, review = false) {
    const reads = await Promise.allSettled([
      database.batch([
        database.select({
          ...getTableColumns(campaignRevisions),
          // Read linked copies with the draft itself. Matching HTML alone
          // cannot tell an editor whether a lost placement reply committed.
          ...(review ? {reusableBlockIds: sql`(SELECT json_group_array(p.block_id ORDER BY p.position)
            FROM reusable_email_block_placements p WHERE p.target_kind='campaign' AND p.target_id=${revisionId})`
            .mapWith((value: string) => JSON.parse(value) as string[]).as('reusable_block_ids')} : {}),
          hasSponsorship: sql<number>`EXISTS (
            SELECT 1 FROM newsletter_sponsorships WHERE campaign_id = ${campaignRevisions.campaignId}
          )`.as('has_sponsorship'),
        }).from(campaignRevisions).where(eq(campaignRevisions.id, revisionId)),
        database.select().from(campaignSteps).where(eq(campaignSteps.revisionId, revisionId)).orderBy(asc(campaignSteps.sequence)),
        database.select().from(campaignRevisionLinks).where(eq(campaignRevisionLinks.revisionId, revisionId)).orderBy(asc(campaignRevisionLinks.sequence)),
        database.select().from(draftStepSettings).where(eq(draftStepSettings.revisionId, revisionId)),
        ...(review ? [receiptQuery(database, revisionId)] : []),
      ]),
      database.query.campaignAudiences.findFirst({
        where: eq(campaignAudiences.revisionId, revisionId),
      }),
      campaignClaimProjection(database,revisionId),
      database.select({count: campaignAudienceChannelCounts})
        .from(campaignAudienceChannelCounts)
        .innerJoin(campaignAudiences, eq(campaignAudiences.id, campaignAudienceChannelCounts.audienceId))
        .where(eq(campaignAudiences.revisionId, revisionId))
        .orderBy(asc(campaignAudienceChannelCounts.channel)),
    ]);
    const value = <T,>(result: PromiseSettledResult<T>): T => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    };
    const [[revision],steps,links,[pending],receipts] = value(reads[0]);
    if (!revision) return undefined;
    const audience = value(reads[1]), projection = value(reads[2]);
    const audienceChannelCounts = value(reads[3]).map(row => row.count);

    // Old full saves and revision copies also carry unknown generated prose. Only
    // durable manual provenance or exact recorded observations permit display.
    const displayedSteps = steps.map(step=>projection && step.timingOrigin!=='operator' && !persistedClaimIsGrounded(step.whyThisTime,projection.evidence)
      ? {...step,whyThisTime:'',claimsUnavailable:unavailableTimingClaim} : step);

    const stepSettings = pending ? JSON.parse(pending.settingsJson) as import('./reuse-service').UnscheduledStep[] : [];
    return {
      revision: withDerivedAudience({...revision,hasSponsorship: Boolean(revision.hasSponsorship),stepSettings,exclusionRulesJson:projection?.exclusionRulesJson??revision.exclusionRulesJson}),
      ...(receipts ? { draftReceipts: await compareReceipts(receipts, revision, steps, pending?.settingsJson ?? null) } : {}),
      steps: displayedSteps,
      links,
      ...campaignReviewSnapshot(revision, steps, audience&&projection?{...audience,exclusions:projection.exclusionsJson(audience.exclusions)}:audience, audienceChannelCounts, stepSettings),
    };
  }

  return {
    read,
    async sponsorshipSlots() {
      const {results} = await database.$client.prepare(`SELECT c.id AS campaignId, r.id AS revisionId, r.name,
        (SELECT MIN(scheduled_at) FROM campaign_steps WHERE revision_id = r.id AND channel = 'email') AS scheduledAt
        FROM campaigns c JOIN campaign_revisions r ON r.id = c.active_revision_id
        WHERE ${emailSlot} AND NOT EXISTS (SELECT 1 FROM newsletter_sponsorships WHERE campaign_id = c.id)
        ORDER BY scheduledAt IS NULL, scheduledAt, r.created_at, r.id`).all<{
          campaignId: string; revisionId: string; name: string; scheduledAt: number | null;
        }>();
      return results;
    },
    async editable(campaignId:string, review = false) {
      // An active draft remains the editor's authority even if historical draft
      // copies exist. Approved campaigns instead expose their latest replacement.
      const row=await database.$client.prepare(`SELECT r.id FROM campaign_revisions r JOIN campaigns c ON c.id=r.campaign_id
        WHERE r.campaign_id=? AND r.state='draft'
        ORDER BY CASE WHEN r.id=c.active_revision_id THEN 0 ELSE 1 END,r.version DESC LIMIT 1`).bind(campaignId).first<{id:string}>();
      return row?read(row.id, review):undefined;
    },
    editSchedule:(campaignId:string,composition:DraftComposition,operatorId:string)=>editSchedule(database,campaignId,composition,operatorId,sizeOptions),
    createDraft: (composition: DraftComposition, operatorId: string, save?: AgentSave) => createDraft(database, composition, operatorId, undefined, sizeOptions, undefined, save),

    async saveDraft(id: string, composition: DraftComposition, updatedAt: Date, deferRead = false, actorId?: string,
      sponsorship?: { booking: SponsorshipBooking; actorId: string }, condition?: DraftSave) {
      const save = condition && !('review' in condition) ? condition : undefined;
      const edit = condition && 'review' in condition ? condition : undefined;
      // Saving uses raw persisted authority, never the display-only claim projection.
      const storedRevision = await database.query.campaignRevisions.findFirst({where:eq(campaignRevisions.id,id),
        extras:{
          pending:sql<string|null>`(SELECT settings_json FROM campaign_draft_step_settings WHERE revision_id=${id})`.as('pending'),
          reusablePlacements: sql<string>`(SELECT json_group_array(json_object(
            'id',u.id,'position',u.position,'block_json',u.block_json) ORDER BY u.position)
            FROM reusable_email_block_placements u WHERE u.target_kind='campaign' AND u.target_id=${id})`.as('reusable_placements'),
          bookedSponsor:sql<string | null>`(SELECT json_object('id', id, 'name', sponsor_name) FROM newsletter_sponsorships
            WHERE campaign_id=(SELECT campaign_id FROM campaign_revisions WHERE id=${id}))`.as('booked_sponsor'),
        }});
      if (!storedRevision) return { kind: 'not_found' as const };
      // Match the copy actually edited. Every statement below uses this same
      // stamp in the D1 batch, including the audit and review invalidations.
      if (condition && storedRevision.updatedAt.getTime() !== condition.expectedAt) return {kind:'stale_revision' as const};
      if (sponsorship && storedRevision.bookedSponsor) return { kind: 'slot_booked' as const };
      if (storedRevision.state !== 'draft') return { kind: 'not_draft' as const };
      const bookingId = sponsorship ? ulid(updatedAt.getTime()) : undefined;
      const sponsor: BookedSponsor | undefined = sponsorship
        ? { id: bookingId!, name: sponsorship.booking.sponsorName }
        : storedRevision.bookedSponsor ? JSON.parse(storedRevision.bookedSponsor) : undefined;
      if (sponsorship) {
        const envelope = mobileEnvelope(authoredBody(storedRevision.emailBody));
        composition = {
          emailBody: mobileDocument(envelope.body + sponsorBlock(bookingId!, sponsorship.booking), envelope.style),
          trackingEnabled: true,
        };
      }
      const [storedLinks, storedSteps] = await Promise.all([
        composition.links===undefined && composition.emailBody===undefined
          ? database.select().from(campaignRevisionLinks).where(eq(campaignRevisionLinks.revisionId,id)).orderBy(asc(campaignRevisionLinks.sequence))
          : [],
        composition.steps===undefined && !save ? [] : database.select().from(campaignSteps).where(eq(campaignSteps.revisionId,id)).orderBy(asc(campaignSteps.sequence)),
      ]);

      // Remember the caller's intent before filling in HTML and links for
      // canonicalization. Only the body can supply new plain text.
      const editsCopy = composition.emailBody !== undefined || composition.links !== undefined || composition.emailMobile !== undefined;
      composition = normalizeAuthoredContent({
        ...composition,
        emailBody: composition.emailBody ?? storedRevision.emailBody,
        links: composition.links ?? storedLinks.map(({label, destinationUrl}) => ({label, destinationUrl})),
      });
      if (!save && !sponsorship && !edit?.replacePlainText) {
        const previousText = composition.emailBody === storedRevision.emailBody
          ? composition.emailText : htmlToText(storedRevision.emailBody);
        // Leave unchanged copy and link rows out of a partial update. The size
        // check below still measures the actual stored wording. Older HTML can
        // need a spelling repair without changing what the source says.
        if (!edit?.review && !editsCopy && composition.emailText === previousText) {
          delete composition.emailText;
          if (composition.emailBody === storedRevision.emailBody) delete composition.emailBody;
          if (sameLinks(composition.links, storedLinks)) delete composition.links;
        } else if ((edit || editsCopy) && composition.emailText !== storedRevision.emailText && previousText !== storedRevision.emailText) {
          // The full editor generates text even for a subject correction.
          // Legacy metadata edits still upgrade missing footers/links (CAMP-022).
          return { kind: 'separate_plain_text' as const };
        }
      }
      const body = composition.emailBody ?? storedRevision.emailBody;
      const placements = draftPlacementPositions(JSON.parse(storedRevision.reusablePlacements), body);
      if (sponsor) {
        if (!sponsorLink(body, sponsor.id, sponsor.name)) return { kind: 'sponsor_link_conflict' as const };
        if (sponsorship && (composition.links?.length ?? 0) > draftLinkLimit) return { kind: 'sponsor_link_limit' as const };
        if (composition.trackingEnabled === false) return { kind: 'sponsorship_tracking_required' as const };
        if (composition.steps && (composition.steps.length > 0 || storedSteps.some(step => step.channel === 'email')) &&
            !composition.steps.some(step => step.channel === 'email')) {
          return { kind: 'sponsorship_email_required' as const };
        }
      }
      await savedEmailSize(database, {...storedRevision,...composition}, sizeOptions);
      // Persist the complete rule pair and its summary in the same guarded update.
      // Partial edits and concurrent saves must never combine prose with another rule pair.
      composition.inclusionRuleJson ??= storedRevision.inclusionRuleJson;
      composition.exclusionRulesJson = composition.exclusionRulesJson===undefined?storedRevision.exclusionRulesJson
        :restoreExclusionClaims(composition.exclusionRulesJson,storedRevision.exclusionRulesJson);
      const rules = parseStructuredRules(composition.inclusionRuleJson, composition.exclusionRulesJson);
      if (!rules.ok) throw new Error('Invalid audience rules.');
      const activity = await normalizeCampaignActivityRules(database.$client, {
        inclusionRuleJson: composition.inclusionRuleJson, exclusionRulesJson: composition.exclusionRulesJson,
      }, updatedAt);
      Object.assign(composition, activity.rules);
      composition.audienceRule = summarizeAudienceRules(composition.inclusionRuleJson, composition.exclusionRulesJson);
      composition.sourceTypesJson = JSON.stringify(rules.sourceTypes);
      const bookingGuard = sponsorship ? ` AND EXISTS (
        SELECT 1 FROM campaign_revisions r JOIN campaigns c ON c.id = r.campaign_id
        WHERE r.id = '${id.replaceAll("'", "''")}' AND ${emailSlot}
          AND NOT EXISTS (SELECT 1 FROM newsletter_sponsorships WHERE campaign_id = c.id)
      )` : '';
      const guard = draftGuard(id, storedRevision.updatedAt) + bookingGuard;
      const statements = draftPlacementWrites(database.$client, guard, placements);
      const prepare = (query: string, ...values: unknown[]) =>
        statements.push(database.$client.prepare(query).bind(...values));

      // Content now determines fallback usage as well as approval checks.
      // Every saved edit invalidates the complete review under the draft guard.
      {
        prepare(`DELETE FROM campaign_checks WHERE revision_id = ? AND ${guard}`, id);
        prepare(
          `DELETE FROM campaign_audience_channel_counts
           WHERE audience_id IN (
             SELECT id FROM campaign_audiences WHERE revision_id = ? AND ${guard}
           )`,
          id,
        );
        prepare(`DELETE FROM campaign_audiences WHERE revision_id = ? AND ${guard}`, id);
      }

      if (composition.links !== undefined) {
        prepare(`DELETE FROM campaign_revision_links WHERE revision_id = ? AND ${guard}`, id);
        for (const [index, link] of composition.links.entries()) {
          prepare(
            `INSERT INTO campaign_revision_links
             (id, revision_id, sequence, label, destination_url, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
            crypto.randomUUID(),
            id,
            index + 1,
            link.label,
            link.destinationUrl,
            updatedAt.getTime(),
            updatedAt.getTime(),
          );
        }
      }

      if (composition.steps !== undefined) {
        prepare(`DELETE FROM campaign_draft_step_settings WHERE revision_id = ? AND ${guard}`, id);
        prepare(`DELETE FROM campaign_steps WHERE revision_id = ? AND ${guard}`, id);
        for (const [index, step] of composition.steps.entries()) {
          prepare(
            `INSERT INTO campaign_steps
             (id, revision_id, sequence, channel, timezone, schedule_mode, scheduled_at, send_by_at, why_this_time, timing_origin, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`,
            crypto.randomUUID(),
            id,
            index + 1,
            step.channel,
            step.timezone,
            step.scheduleMode,
            new Date(step.scheduledAt).getTime(),
            new Date(step.sendByAt).getTime(),
            step.whyThisTime,
            storedSteps.some(previous=>previous.whyThisTime===step.whyThisTime&&previous.timingOrigin!=='operator')?null:'operator',
            updatedAt.getTime(),
            updatedAt.getTime(),
          );
        }
      }

      prepare(`UPDATE campaign_revisions SET authored_exclusion_reasons_json=? WHERE id=? AND ${guard}`,
        JSON.stringify(authoredExclusionReasons(composition.exclusionRulesJson,storedRevision.exclusionRulesJson,JSON.parse(storedRevision.authoredExclusionReasonsJson))),id);

      // OPER-007: the append-only record is written in the same guarded batch as the save it records.
      if (actorId) {
        const operation = ulid(updatedAt.getTime());
        prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          SELECT ?,?,'campaign-revision',?,'draft.saved',?,?,?,?,? WHERE ${guard}`,
          operation, operation, id, save ? 'agent' : 'operator', save?.agentId ?? actorId,
          JSON.stringify({campaignId: storedRevision.campaignId, ...(save ? {agent: save.agent} : {})}), updatedAt.getTime(), updatedAt.getTime());
        // The one-row guarded audit insert admits the edit before any
        // invalidations. Keep revision update and receipt adjacent.
        if (save) statements.unshift(statements.pop()!);
      }
      if(composition.designTemplateKey&&actorId) {
        const source={...storedRevision,...composition};
        const fields=['name','emailSubject','emailBody','emailText','preheader','smsBody','senderName','fromEmail','replyToEmail','smsSender','physicalAddress','messageCategory','inclusionRuleJson','exclusionRulesJson','trackingEnabled','utmPolicyJson'] as const;
        const value={composition:Object.fromEntries(fields.map(key=>[key,source[key]])),stepSettings:[]};
        const templateId=`design:${id}:${composition.designTemplateKey}`;
        prepare(`INSERT INTO campaign_templates(id,name,composition_json,created_by,updated_by,created_at,updated_at)
          SELECT ?,?,?,?,?,?,? WHERE ${guard} ON CONFLICT(id) DO NOTHING`,templateId,source.name,JSON.stringify(value),actorId,actorId,updatedAt.getTime(),updatedAt.getTime());
      }
      const audienceChanged = composition.inclusionRuleJson !== storedRevision.inclusionRuleJson
        || composition.exclusionRulesJson !== storedRevision.exclusionRulesJson;
      const audienceId = save?.audienceId ?? (audienceChanged ? null : undefined);
      const update = revisionUpdate(composition, updatedAt, id, storedRevision.updatedAt, actorId, audienceId);
      const updateIndex = statements.length;
      prepare(update.sql + bookingGuard, ...update.values);
      if (save) {
        // Immediately follow the guarded UPDATE so changes() belongs to this save.
        const revision = { ...storedRevision, ...composition, lastEditorOperatorId: actorId,
          draftAudienceId: audienceId === undefined ? storedRevision.draftAudienceId : audienceId,
          updatedAt: new Date(Math.max(save.expectedAt + 1, updatedAt.getTime())) };
        const { statement } = await receiptInsert(database, save, revision, composition.steps ?? storedSteps,
          composition.steps ? null : storedRevision.pending, true);
        const insert = statement.toSQL();
        prepare(insert.sql, ...insert.params);
      }
      if (sponsorship) {
        prepare(`INSERT INTO newsletter_sponsorships(id,campaign_id,revision_id,sponsor_name,booked_by,booked_at)
          SELECT ?,?,?,?,?,? WHERE changes() = 1`,
          bookingId, storedRevision.campaignId, id, sponsorship.booking.sponsorName, sponsorship.actorId, updatedAt.getTime());
      }
      if (save && !actorId) throw new Error('Agent draft requires an editor');
      const results = save ? await save.batch(statements) : await database.$client.batch(statements);
      const updateResult = results[updateIndex];
      if (!updateResult?.meta.changes) {
        if (sponsorship) {
          const taken = await database.$client.prepare('SELECT id FROM newsletter_sponsorships WHERE campaign_id=?')
            .bind(storedRevision.campaignId).first();
          return { kind: taken ? 'slot_booked' as const : 'slot_unavailable' as const };
        }
        const current = await database.query.campaignRevisions.findFirst({where:eq(campaignRevisions.id,id)});
        return !current ? {kind:'not_found' as const}
          : current.state !== 'draft' ? {kind:'not_draft' as const}
          : {kind:'stale_revision' as const};
      }

      // Report this write's stamp, even if the later read sees another save.
      const savedAt = Math.max(storedRevision.updatedAt.getTime() + 1, updatedAt.getTime());
      if (deferRead) return {kind: 'written' as const, revision: {id, campaignId: storedRevision.campaignId}, savedAt};
      const saved = await read(id);
      if (!saved) throw new Error(`Draft revision ${id} disappeared after its composition was saved.`);
      return { kind: 'updated' as const, composition: saved, savedAt };
    },
  };
}
