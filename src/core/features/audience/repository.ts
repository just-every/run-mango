import { importCompletionKeys } from '../move-in/brevo-completion';
import { plainVersion } from '../move-in/incumbent-policy';
import { mergePreferenceStatements } from './preference-eligibility';
import {preparePropertyMerge} from './properties/merge';
import {settleMergeStatus} from './merge-status';
import {mergeRecordStatements,mergeTagStatement} from './merge-records';
import {recordManualSmsCapture} from './manual-sms-capture';
import {manualEmailEligibility} from './manual-email-policy';
import {createSegmentFacts} from './segment-facts';
import {activeHoldout, mergedIntoContact, mergeSourcesBySurvivor} from './global-holdout';
import {listGrowthEvents} from '@/core/features/insights/schema';
import {recipientOptOutSql, recipientSuppressionSql} from './public-resubscribe-policy';
import { followupMembers } from './followup-membership';
import { consentCaptureMetadata } from './consent-metadata';
import { createSuppressionWriter } from './suppression-writer';
import { createPublicCaptureWriter } from './public-capture-writer';
import { createConfirmationHandoff } from './confirmation-handoff';
import { claimPortableRestrictions, recordPortableHash } from './portable-hashes';
import { fencedInsert, syncWritePredicate, type SyncWriteFence } from '@/core/features/store/sync-write-fence';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql, type AnyColumn } from 'drizzle-orm';

import type { Database } from '@/core/platform/db/client';

import {
  contactBounceStates,
  contactBounceFacts,
  contactEmailAddresses,
  contactHistory,
  contactImportRows,
  contactMerges,
  contactPhones,
  contacts,
  consentConfirmations,
  consentEvidence,
  contactSuppressions,
  publicActionTokens,
  publicTokenRateLimits,
  smsComplianceReplies,
  signupGuideEntitlements,
  signupReportDays,
  survivingOptOuts,
} from './schema';

type Channel = 'email' | 'sms';

// One bound value for any number of ids. D1 allows 100 bound values per statement.
const listed = (column: AnyColumn, values: string[]) => sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

export function createAudienceRepository(database: Database) {
  async function contactForEmail(email: string) {
    const address = await database.select().from(contactEmailAddresses).where(eq(contactEmailAddresses.email, email));
    if (address[0]) return database.select().from(contacts).where(eq(contacts.id, address[0].contactId)).then((rows) => rows[0]);
    return database.select().from(contacts).where(eq(contacts.email, email)).then((rows) => rows[0]);
  }

  async function contactForPhone(phone: string) {
    const address = await database.select().from(contactPhones).where(eq(contactPhones.phoneE164, phone));
    if (!address[0]) return undefined;
    return database.select().from(contacts).where(eq(contacts.id, address[0].contactId)).then((rows) => rows[0]);
  }

  async function setChannelStatus(contactId: string, channel: Channel, status: string, occurredAt: Date) {
    const statusColumn = channel === 'email' ? contacts.emailStatus : contacts.smsStatus;
    const statusAtColumn = channel === 'email' ? contacts.emailStatusAt : contacts.smsStatusAt;
    const fields = channel === 'email'
      ? { emailStatus: status, emailStatusAt: occurredAt, updatedAt: occurredAt }
      : { smsStatus: status, smsStatusAt: occurredAt, updatedAt: occurredAt };
    if (status === 'suppressed') {
      await database.update(contacts).set(fields).where(eq(contacts.id, contactId));
      return;
    }
    if (status === 'unsubscribed') {
      await database.update(contacts).set(fields).where(and(
        eq(contacts.id, contactId),
        sql`${statusColumn} != 'suppressed'`,
        or(sql`${statusAtColumn} IS NULL`, lte(statusAtColumn, occurredAt)),
      ));
      return;
    }
    await database.update(contacts).set(fields).where(and(eq(contacts.id, contactId),
      sql`${statusColumn} != 'suppressed'`, or(sql`${statusColumn} != 'unsubscribed'`, lt(statusAtColumn, occurredAt))));
  }

  return {
    ...createSegmentFacts(database.$client),
    activeHoldout: (now: Date) => activeHoldout(database.$client, now),
    mergedIntoContact: (contactId: string, since: number) => mergedIntoContact(database.$client, contactId, since),
    mergeSourcesBySurvivor: (since: number) => mergeSourcesBySurvivor(database.$client, since),
    capturePublicSignupAtomic: createPublicCaptureWriter(database),
    async canCaptureManualEmail(destination:string,destinationHash:string){
      const guard=manualEmailEligibility(destination,destinationHash);
      return Boolean(await database.$client.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first());
    },
    async recordPhoneLocation(phone:string,timeZone:string,source:string,at:Date){await database.update(contactPhones).set({timeZone,locationSource:source,locationRecordedAt:at}).where(eq(contactPhones.phoneE164,phone));},
    claimConfirmationHandoff: createConfirmationHandoff(database),
    async followupExists(cohort:string){return Boolean(await database.$client.prepare('SELECT id FROM campaign_followups WHERE id=?').bind(cohort).first());},
    followupMembers:(cohort:string,contactIds:string[])=>followupMembers(database.$client,cohort,contactIds),
    async followupMember(cohort:string,contactId:string){return (await this.followupMembers(cohort,[contactId])).has(contactId);},
    listContacts() {
      return database.select().from(contacts).orderBy(asc(contacts.displayName), asc(contacts.id));
    },

    /** `exact` matches only a complete normalized address, so a fragment reveals nothing about hidden destinations. */
    searchContacts(address: string, exact: boolean) {
      const email = address.toLowerCase(), phone = address.replace(/[\s().-]/g,'');
      const emailMatch = exact ? sql`lower(a.email) = ${email}` : sql`instr(lower(a.email), ${email}) > 0`;
      const phoneMatch = exact ? sql`p.phone_e164 = ${phone}` : sql`instr(p.phone_e164, ${phone}) > 0`;
      return database.select().from(contacts).where(sql`EXISTS (SELECT 1 FROM contact_email_addresses a WHERE a.contact_id = ${contacts.id} AND ${emailMatch}) OR EXISTS (SELECT 1 FROM contact_phones p WHERE p.contact_id=${contacts.id} AND ${phoneMatch})`).orderBy(asc(contacts.displayName)).limit(30);
    },

    getContact(id: string) {
      return database.select().from(contacts).where(eq(contacts.id, id)).then((rows) => rows[0]);
    },

    findMerge(id: string) {
      return database.select().from(contactMerges).where(eq(contactMerges.mergedContactId,id)).then(rows=>rows[0]);
    },
    preferenceDatabase: database.$client,
    findContactByEmail: contactForEmail,
    findContactByPhone: contactForPhone,

    async createContact(values: typeof contacts.$inferInsert, fence?: SyncWriteFence) {
      if (fence) {
        await fencedInsert(database, contacts, values, fence);
        return (await database.select().from(contacts).where(eq(contacts.id, values.id)))[0];
      }
      const rows = await database.insert(contacts).values(values).returning();
      return rows[0];
    },

    async updateContact(id: string, values: Partial<typeof contacts.$inferInsert>, fence?: SyncWriteFence) {
      const rows = await database.update(contacts).set(values).where(and(eq(contacts.id, id), fence ? syncWritePredicate(fence) : undefined)).returning();
      return rows[0];
    },

    async addEmail(values: typeof contactEmailAddresses.$inferInsert, fence?: SyncWriteFence) {
      if (fence) await fencedInsert(database, contactEmailAddresses, values, fence, {target: [], update: []});
      else await database.insert(contactEmailAddresses).values(values).onConflictDoNothing();
      return contactForEmail(values.email);
    },

    async addPhone(values: typeof contactPhones.$inferInsert, fence?: SyncWriteFence) {
      if (fence) await fencedInsert(database, contactPhones, values, fence, {target: [], update: []});
      else await database.insert(contactPhones).values(values).onConflictDoNothing();
      return contactForPhone(values.phoneE164);
    },

    listEmails(contactId: string) {
      return this.listEmailsFor([contactId]);
    },

    listEmailsFor(contactIds: string[]) {
      return database.select().from(contactEmailAddresses).where(listed(contactEmailAddresses.contactId, contactIds));
    },

    listPhones(contactId: string) {
      return this.listPhonesFor([contactId]);
    },

    listPhonesFor(contactIds: string[]) {
      return database.select().from(contactPhones).where(listed(contactPhones.contactId, contactIds));
    },

    async destinationStatus(channel: Channel, destination: string) {
      if (channel === 'email') return database.select().from(contactEmailAddresses).where(eq(contactEmailAddresses.email, destination)).then((rows) => rows[0]);
      return database.select().from(contactPhones).where(eq(contactPhones.phoneE164, destination)).then((rows) => rows[0]);
    },

    async setDestinationStatus(channel: Channel, destination: string, status: string, occurredAt: Date) {
      const address = channel === 'email' ? contactEmailAddresses : contactPhones;
      const identity = channel === 'email' ? contactEmailAddresses.email : contactPhones.phoneE164;
      const changed = await database.update(address).set({channelStatus: status, channelStatusAt: occurredAt, updatedAt: occurredAt})
        .where(and(eq(identity, destination), sql`${address.channelStatus} != 'suppressed'`,
          sql`(${address.channelStatus} != 'unsubscribed' OR ${address.channelStatusAt}<${occurredAt.getTime()} OR ${status}='suppressed')`)).returning();
      if (changed[0]) await setChannelStatus(changed[0].contactId, channel, status, occurredAt);
      return this.destinationStatus(channel, destination);
    },

    async importLocalDemoContact(values: typeof contacts.$inferInsert) {
      await database.insert(contacts).values(values).onConflictDoNothing();
      if (values.email) {
        await database.insert(contactEmailAddresses).values({
          id: `${values.id}_email`,
          contactId: values.id,
          email: values.email,
          channelStatus: values.emailStatus,
          channelStatusAt: values.emailStatusAt,
          createdAt: values.createdAt,
          updatedAt: values.updatedAt,
        }).onConflictDoNothing();
      }
    },

    async importLocalDemoHistory(values: typeof contactHistory.$inferInsert) {
      await database.insert(contactHistory).values(values).onConflictDoNothing();
    },

    listContactsById(ids: string[]) {
      if (!ids.length) return Promise.resolve([]);
      return database.select().from(contacts).where(inArray(contacts.id, ids)).orderBy(asc(contacts.displayName));
    },

    listHistory(contactId: string) {
      return database
        .select()
        .from(contactHistory)
        .where(eq(contactHistory.contactId, contactId))
        .orderBy(desc(contactHistory.occurredAt));
    },

    async recordHistory(values: typeof contactHistory.$inferInsert) {
      await database.insert(contactHistory).values(values).onConflictDoNothing();
    },

    async recordConsentCaptureIp(id: string, contactId: string, ip: string, now: Date) {
      await database.run(sql`INSERT INTO consent_capture_metadata(id,contact_id,capture_ip,confirmation_ip,created_at,updated_at) VALUES(${id},${contactId},${ip},NULL,${now.getTime()},${now.getTime()}) ON CONFLICT(id) DO NOTHING`);
    },

    recordManualSmsCapture:(values:Parameters<typeof recordManualSmsCapture>[1],hash:string,actor:Parameters<typeof recordManualSmsCapture>[3])=>recordManualSmsCapture(database,values,hash,actor),
    async recordConsent(values: typeof consentEvidence.$inferInsert) {
      await database.insert(consentEvidence).values(values).onConflictDoNothing();
      return database.select().from(consentEvidence).where(eq(consentEvidence.id, values.id)).then((rows) => rows[0]);
    },

    getConsent(id: string) {
      return database.select().from(consentEvidence).where(eq(consentEvidence.id, id)).then((rows) => rows[0]);
    },

    async sourceGeneration() {
      const row=await database.$client.prepare('SELECT generation FROM audience_source_authority WHERE id=1').first<{generation:number}>();
      if(!row) throw new Error('Audience source authority is missing.');
      return row.generation;
    },

    async lastQualifyingActivity(contactId: string, now: Date) {
      return (await this.lastQualifyingActivityFor([contactId], now)).get(contactId);
    },

    async lastQualifyingActivityFor(contactIds: string[], now: Date) {
      const rows = await database.$client.prepare(`WITH ids AS MATERIALIZED (SELECT value id FROM json_each(?1)),
        -- A paid order whose amount cannot be read has no commerce row. The plus keeps the search on these contacts' own
        -- records. D1 joins at most five selects at once, so the two stand on their own.
        purchases AS MATERIALIZED (SELECT contact_id, purchased_at at FROM commerce_orders WHERE contact_id IN (SELECT id FROM ids) AND qualifying=1 AND purchased_at<=?2
          UNION ALL SELECT contact_id, unixepoch(json_extract(payload,'$.processedAt'))*1000 FROM source_records WHERE contact_id IN (SELECT id FROM ids) AND +source_type='order'
            AND (json_extract(payload,'$.financialStatus')='UNKNOWN' OR (json_extract(payload,'$.financialStatus')='PAID' AND json_type(payload,'$.received')='null'))
            AND unixepoch(json_extract(payload,'$.processedAt'))*1000<=?2)
        SELECT contact_id, MAX(at) at FROM (
        SELECT e.contact_id, CASE WHEN e.confirmed_at<=?2 THEN e.confirmed_at
          WHEN l.time_quality IN ('OPTIN_TIME','CONFIRM_TIME') AND a.revoked_at IS NULL AND l.evidence_at<=?2 THEN l.evidence_at END at
        FROM consent_evidence e LEFT JOIN incumbent_consent_links l ON l.id=e.id LEFT JOIN consent_attestations a ON a.id=l.attestation_id WHERE e.contact_id IN (SELECT id FROM ids)
        UNION ALL SELECT contact_id, occurred_at FROM contact_history WHERE contact_id IN (SELECT id FROM ids) AND kind IN ('consent-captured','consent-confirmed','opt-out') AND occurred_at<=?2
        UNION ALL SELECT r.contact_id, c.occurred_at FROM link_click_facts c JOIN recipient_steps r ON r.id=c.recipient_step_id WHERE r.contact_id IN (SELECT id FROM ids) AND c.automated=0 AND c.occurred_at<=?2
        UNION ALL SELECT f.contact_id, f.occurred_at FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id WHERE f.contact_id IN (SELECT id FROM ids) AND f.kind='click' AND f.occurred_at<=?2 AND a.state='applied'
        UNION ALL SELECT contact_id, at FROM purchases
      ) WHERE at IS NOT NULL GROUP BY contact_id`).bind(JSON.stringify(contactIds),now.getTime()).all<{contact_id:string;at:number}>();
      return new Map(rows.results.map(row => [row.contact_id, new Date(row.at)]));
    },

    async importedHistoryWindow(contactId:string,now:Date,cutoff:number) {
      return (await this.importedHistoryWindowFor([contactId],now,cutoff)).get(contactId)!;
    },

    async importedHistoryWindowFor(contactIds:string[],now:Date,cutoff:number) {
      const ids=JSON.stringify(contactIds);
      // An audience export carries no engagement history (importCompletionKeys names which). Completion
      // starts the grace window without treating the export timestamp as contact activity.
      const coverage=await database.$client.prepare(`SELECT contact_id, min(started) started, max(has_history) hasHistory FROM (
        SELECT h.contact_id, a.applied_at AS started, h.has_history FROM move_in_contact_history h JOIN move_in_archives a ON a.id=h.archive_id
        WHERE h.contact_id IN (SELECT value FROM json_each(?1)) AND a.state='applied' AND a.applied_at<=?2
        UNION ALL
        SELECT e.contact_id, completion.occurred_at, 0 FROM consent_evidence e
        JOIN incumbent_consent_links l ON l.id=e.id JOIN consent_attestations a ON a.id=l.attestation_id
        JOIN lifecycle_audit_entries completion ON completion.operation_key=(SELECT value FROM json_each(?3) WHERE key=a.wording_version) || substr(a.archive_id,5)
        WHERE e.contact_id IN (SELECT value FROM json_each(?1)) AND completion.occurred_at<=?2
      ) GROUP BY contact_id`).bind(ids,now.getTime(),JSON.stringify(importCompletionKeys)).all<{contact_id:string;started:number|null;hasHistory:number|null}>();
      const opens=await database.$client.prepare(`SELECT DISTINCT f.contact_id FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id WHERE f.contact_id IN (SELECT value FROM json_each(?)) AND a.state='applied' AND f.kind='open' AND f.occurred_at>=? AND f.occurred_at<=?`)
        .bind(ids,cutoff,now.getTime()).all<{contact_id:string}>();
      const covered=new Map(coverage.results.map(row=>[row.contact_id,row])),opened=new Set(opens.results.map(row=>row.contact_id));
      return new Map(contactIds.map(id=>{
        const row=covered.get(id);
        return [id,{noHistory:row?.started!=null&&!row.hasHistory&&row.started>cutoff,importedOpens:opened.has(id)}];
      }));
    },

    listConsent(contactId: string) {
      return this.listConsentFor([contactId]);
    },

    async listConsentFor(contactIds: string[]) {
      const [evidence,links]=await Promise.all([
        database.select().from(consentEvidence).where(listed(consentEvidence.contactId, contactIds)).orderBy(desc(consentEvidence.occurredAt)),
        database.$client.prepare(`SELECT l.id,l.attestation_id,l.evidence_at,l.time_quality,a.revoked_at,a.created_at,
          CASE WHEN a.wording_version=? THEN json_extract(l.source_facts_json,'$.SOURCE_METHOD') END AS original_method
          FROM incumbent_consent_links l JOIN consent_attestations a ON a.id=l.attestation_id
          WHERE l.contact_id IN (SELECT value FROM json_each(?))`).bind(plainVersion,JSON.stringify(contactIds))
          .all<{id:string;attestation_id:string;evidence_at:number;time_quality:string;revoked_at:number|null;created_at:number;original_method:string|null}>(),
      ]);
      const linked=new Map(links.results.map(link=>[link.id,link]));
      return evidence.map(row=>{
        const link=linked.get(row.id);
        return {...row,attestationId:link?.attestation_id,evidenceKind:link?.original_method?'owner-attested':link?'incumbent-held':undefined,
          ...(link?.original_method?{originalCaptureMethod:link.original_method,attestedAt:new Date(link.created_at),revokedAt:link.revoked_at===null?null:new Date(link.revoked_at)}:{}),
          timeQuality:link?.time_quality,incumbentAt:link&&link.revoked_at===null?new Date(link.evidence_at):undefined};
      });
    },

    async createConfirmation(values: typeof consentConfirmations.$inferInsert) {
      await database.insert(consentConfirmations).values(values);
    },

    /** A claimed handoff may have reached the reader, so its link never changes. */
    async replaceUnsentConfirmationLink(id: string, tokenDigest: string, now: Date) {
      const replaced = await database.$client.prepare(`UPDATE consent_confirmations SET token_digest=?,updated_at=? WHERE id=? AND confirmed_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=consent_confirmations.id)`).bind(tokenDigest, now.getTime(), id).run();
      return replaced.meta.changes === 1;
    },

    /** The landing page a sign-up came from. A version published after the sign-up never matches. */
    async landingCapturePage(evidenceId: string, occurredAt: Date) {
      const page = await database.$client.prepare(`SELECT p.id,p.published_at publishedAt FROM signup_landing_captures l
        JOIN signup_landing_pages p ON p.id=l.page_id WHERE l.consent_id=? AND p.published_at<=?`).bind(evidenceId, occurredAt.getTime()).first<{ id: string; publishedAt: number }>();
      return page ?? { id: '', publishedAt: 0 };
    },

    getConfirmationByTokenDigest(tokenDigest: string) {
      return database
        .select()
        .from(consentConfirmations)
        .where(eq(consentConfirmations.tokenDigest, tokenDigest))
        .then((rows) => rows[0]);
    },

    getConfirmationByConsentEvidenceId(consentEvidenceId: string) {
      return database
        .select()
        .from(consentConfirmations)
        .where(eq(consentConfirmations.consentEvidenceId, consentEvidenceId))
        .then((rows) => rows[0]);
    },

    async findConfirmedSignupGuide(confirmationId: string, digest: string, now: Date) {
      return database.$client.prepare(`SELECT guide.id, guide.filename FROM consent_confirmations c
        JOIN consent_evidence e ON e.id=c.consent_evidence_id AND e.contact_id=c.contact_id
        JOIN signup_guide_requests r ON r.consent_evidence_id=e.id
        JOIN signup_guide_entitlements g ON g.guide_id=r.guide_id AND g.contact_id=c.contact_id
        JOIN signup_guides guide ON guide.id=g.guide_id
        JOIN contact_email_addresses a ON a.email=e.destination AND a.contact_id=c.contact_id
        JOIN contacts owner ON owner.id=c.contact_id AND owner.merge_lock IS NULL
        WHERE c.id=? AND c.token_digest=? AND c.channel='email' AND c.confirmed_at IS NOT NULL AND c.expires_at>?
          AND e.channel='email' AND e.confirmation_required=1 AND e.confirmed_at=c.confirmed_at`)
        .bind(confirmationId, digest, now.getTime()).first<{id: string; filename: string}>();
    },

    async confirmConsentAtomic(confirmation: typeof consentConfirmations.$inferSelect, evidence: typeof consentEvidence.$inferSelect, destinationHash: string, now: Date, confirmationIp?: string) {
      const email = confirmation.channel === 'email';
      const status = email ? contacts.emailStatus : contacts.smsStatus;
      const statusAt = email ? contacts.emailStatusAt : contacts.smsStatusAt;
      const publicResubscribe = sql`EXISTS(SELECT 1 FROM contact_history WHERE id=${`${evidence.id}_resubscribe`} AND kind='resubscribe-request')`;
      const resolvedSuppression = sql`(${publicResubscribe} AND EXISTS(SELECT 1 FROM contact_suppressions WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel} AND ${sql.raw(recipientSuppressionSql)}) AND NOT EXISTS(SELECT 1 FROM contact_suppressions WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel} AND NOT (${sql.raw(recipientSuppressionSql)})))`;
      const strictCapture=['api-capture','operator-recorded'].includes(evidence.captureMethod);
      const eligible = sql`(${strictCapture?1:0}=0 OR (NOT EXISTS(SELECT 1 FROM surviving_opt_outs WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel}) AND NOT EXISTS(SELECT 1 FROM contact_suppressions WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel})))
        AND EXISTS (SELECT 1 FROM consent_confirmations WHERE id=${confirmation.id} AND confirmed_at IS NULL AND expires_at>${now.getTime()})
        AND NOT EXISTS(SELECT 1 FROM surviving_opt_outs WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel} AND occurred_at>=${evidence.occurredAt.getTime()})
        AND NOT EXISTS(SELECT 1 FROM contact_suppressions WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel} AND NOT (${publicResubscribe} AND ${sql.raw(recipientSuppressionSql)}))
        AND NOT EXISTS(SELECT 1 FROM surviving_opt_outs WHERE destination_hash=${destinationHash} AND channel=${confirmation.channel} AND ${publicResubscribe} AND NOT (${sql.raw(recipientOptOutSql)}))
        AND EXISTS(SELECT 1 FROM contacts WHERE id=${confirmation.contactId} AND merge_lock IS NULL
          AND (${status} != 'suppressed' OR ${resolvedSuppression}) AND (${status} != 'unsubscribed' OR ${statusAt}<${evidence.occurredAt.getTime()}))
        AND EXISTS(SELECT 1 FROM ${email ? contactEmailAddresses : contactPhones}
          WHERE contact_id=${confirmation.contactId}
          AND ${email ? contactEmailAddresses.email : contactPhones.phoneE164}=${evidence.destination}
          AND (channel_status != 'suppressed' OR ${resolvedSuppression}) AND (channel_status != 'unsubscribed' OR channel_status_at<${evidence.occurredAt.getTime()}))`;
      const address = email ? contactEmailAddresses : contactPhones;
      const destination = email ? contactEmailAddresses.email : contactPhones.phoneE164;
      const results = await database.batch([
        database.update(contacts).set(email ? {emailStatus:'subscribed',emailStatusAt:now,updatedAt:now} : {smsStatus:'subscribed',smsStatusAt:now,updatedAt:now})
          .where(and(eq(contacts.id,confirmation.contactId), sql`(${status} != 'suppressed' OR ${resolvedSuppression})`, or(sql`${status} != 'unsubscribed'`,lt(statusAt,evidence.occurredAt)), eligible)).returning(),
        database.update(address).set({channelStatus:'subscribed',channelStatusAt:now,updatedAt:now})
          .where(and(eq(destination,evidence.destination),eq(address.contactId,confirmation.contactId),sql`(${address.channelStatus} != 'suppressed' OR ${resolvedSuppression})`,or(sql`${address.channelStatus} != 'unsubscribed'`,lt(address.channelStatusAt,evidence.occurredAt)),eligible)),
        database.update(consentEvidence).set({confirmedAt:now,updatedAt:now}).where(and(eq(consentEvidence.id,evidence.id),eligible)),
        database.update(consentCaptureMetadata).set({confirmationIp:confirmationIp ?? null,updatedAt:now}).where(and(eq(consentCaptureMetadata.id,evidence.id),eligible)),
        database.update(listGrowthEvents).set({kind:'resubscribe'}).where(and(eq(listGrowthEvents.kind,'subscription'),eligible,publicResubscribe,
          sql`${listGrowthEvents.id} IN (SELECT event_id FROM list_growth_attribution WHERE contact_id=${confirmation.contactId} AND evidence_id=${evidence.id})`)),
        database.insert(contactHistory).select(sql`SELECT ${`${evidence.id}_confirmed`},${confirmation.contactId},'consent-confirmed',${`${confirmation.channel} confirmation completed.`},${now.getTime()},${now.getTime()},${now.getTime()} WHERE ${eligible}`).onConflictDoNothing(),
        database.insert(contactHistory).select(sql`SELECT ${`${evidence.id}_resubscribed`},${confirmation.contactId},'resubscribed',${`${confirmation.channel} subscription restored by the recipient's confirmation.`},${now.getTime()},${now.getTime()},${now.getTime()} WHERE ${eligible} AND ${publicResubscribe}`).onConflictDoNothing(),
        ...(email ? [database.insert(signupGuideEntitlements)
          .select(sql`SELECT ${confirmation.contactId},guide_id,${now.getTime()} FROM signup_guide_requests WHERE consent_evidence_id=${evidence.id} AND ${eligible}`)
          .onConflictDoNothing()] : []),
        // Before consuming the proof, bind the first actual email confirmation to its UTC day.
        // A prior completed proof (even before the report cursor) may already own an undated key.
        ...(email && evidence.confirmationRequired ? [database.insert(signupReportDays)
          .select(sql`SELECT ${confirmation.contactId}, ${now.toISOString().slice(0, 10)}
            WHERE ${eligible} AND NOT EXISTS (
              SELECT 1 FROM consent_confirmations c JOIN consent_evidence e ON e.id=c.consent_evidence_id
              WHERE c.contact_id=${confirmation.contactId} AND c.channel='email' AND c.confirmed_at IS NOT NULL
                AND e.channel='email' AND e.confirmation_required=1 AND e.confirmed_at IS NOT NULL
            )`)
          .onConflictDoNothing()] : []),
        database.update(consentConfirmations).set({confirmedAt:now,updatedAt:now}).where(and(eq(consentConfirmations.id,confirmation.id),eligible)),
        database.delete(contactSuppressions).where(and(eq(contactSuppressions.destinationHash,destinationHash),eq(contactSuppressions.channel,confirmation.channel),sql.raw(recipientSuppressionSql),publicResubscribe,sql`EXISTS(SELECT 1 FROM consent_confirmations WHERE id=${confirmation.id} AND confirmed_at=${now.getTime()})`)),
      ]);
      return results[0][0];
    },

    async subscribeFromConfirmedEvidence(contactId: string, channel: Channel, evidenceOccurredAt: Date, confirmedAt: Date) {
      const statusColumn = channel === 'email' ? contacts.emailStatus : contacts.smsStatus;
      const statusAtColumn = channel === 'email' ? contacts.emailStatusAt : contacts.smsStatusAt;
      const set = channel === 'email'
        ? { emailStatus: 'subscribed', emailStatusAt: confirmedAt, updatedAt: confirmedAt }
        : { smsStatus: 'subscribed', smsStatusAt: confirmedAt, updatedAt: confirmedAt };
      const rows = await database
        .update(contacts)
        .set(set)
        .where(and(
          eq(contacts.id, contactId),
          sql`${statusColumn} != 'suppressed'`,
          or(sql`${statusColumn} != 'unsubscribed'`, lt(statusAtColumn, evidenceOccurredAt)),
        ))
        .returning();
      return rows[0];
    },

    async setPendingFromEvidence(contactId: string, channel: Channel, occurredAt: Date) {
      const statusColumn = channel === 'email' ? contacts.emailStatus : contacts.smsStatus;
      const set = channel === 'email'
        ? { emailStatus: 'pending', emailStatusAt: occurredAt, updatedAt: occurredAt }
        : { smsStatus: 'pending', smsStatusAt: occurredAt, updatedAt: occurredAt };
      await database.update(contacts).set(set).where(and(
        eq(contacts.id, contactId),
        sql`${statusColumn} NOT IN ('unsubscribed','suppressed')`,
      ));
    },

    setChannelStatus,

    recordProviderSuppressionAtomic: createSuppressionWriter(database),

    async listDestinationOptOuts(destinationHash: string, channel: Channel) {
      return database.select().from(survivingOptOuts).where(and(eq(survivingOptOuts.destinationHash,destinationHash),eq(survivingOptOuts.channel,channel)));
    },

    async hasConsentSince(channel: Channel, destination: string, since: Date) {
      const rows = await database.select({id: consentEvidence.id}).from(consentEvidence).where(and(eq(consentEvidence.channel, channel),
        eq(consentEvidence.destination, destination), or(gte(consentEvidence.occurredAt, since), gte(consentEvidence.confirmedAt, since)))).limit(1);
      return rows.length > 0;
    },

    /** Which of these destination hashes are suppressed on this channel. */
    async suppressedDestinations(destinationHashes: string[], channel: Channel) {
      const rows = await database.select({hash: contactSuppressions.destinationHash}).from(contactSuppressions)
        .where(and(listed(contactSuppressions.destinationHash, destinationHashes), eq(contactSuppressions.channel, channel)));
      return new Set(rows.map(row => row.hash));
    },

    async hasDestinationSuppression(destinationHash: string, channel: Channel) {
      return Boolean((await database.select({id: contactSuppressions.id}).from(contactSuppressions)
        .where(and(eq(contactSuppressions.destinationHash, destinationHash), eq(contactSuppressions.channel, channel))).limit(1))[0]);
    },

    listDestinationSuppressions(destinationHashes: string[]) {
      return destinationHashes.length ? database.select().from(contactSuppressions).where(inArray(contactSuppressions.destinationHash, destinationHashes)) : Promise.resolve([]);
    },

    listSuppressions(contactId: string) {
      return database.select().from(contactSuppressions).where(eq(contactSuppressions.contactId, contactId)).orderBy(desc(contactSuppressions.occurredAt));
    },

    getSurvivingOptOut(destinationHash: string, channel: Channel) {
      return database
        .select()
        .from(survivingOptOuts)
        .where(and(eq(survivingOptOuts.destinationHash, destinationHash), eq(survivingOptOuts.channel, channel)))
        .orderBy(desc(survivingOptOuts.occurredAt)).limit(1)
        .then((rows) => rows[0]);
    },

    /** A restored opt-out still named by its portable identity covers an address as it arrives. */
    claimPortableRestrictions: (salt: string, destinations: string[]) => claimPortableRestrictions(database.$client, salt, destinations),

    async upsertSurvivingOptOut(values: typeof survivingOptOuts.$inferInsert, destination: string) {
      await recordPortableHash(database.$client, values.destinationHash, destination).run();
      await database.insert(survivingOptOuts).values(values).onConflictDoUpdate({
        target: [survivingOptOuts.destinationHash, survivingOptOuts.channel, survivingOptOuts.reason],
        set: { occurredAt: values.occurredAt, updatedAt: values.updatedAt },
        where: lt(survivingOptOuts.occurredAt, values.occurredAt),
      });
    },

    async incrementSoftBounce(contactId: string, occurredAt: Date) {
      const current = await database.select().from(contactBounceStates).where(eq(contactBounceStates.contactId, contactId)).then((rows) => rows[0]);
      const count = (current?.consecutiveSoftBounces ?? 0) + 1;
      await database.insert(contactBounceStates).values({ contactId, consecutiveSoftBounces: count, updatedAt: occurredAt }).onConflictDoUpdate({
        target: contactBounceStates.contactId,
        set: { consecutiveSoftBounces: count, updatedAt: occurredAt },
      });
      return count;
    },

    async resetSoftBounces(contactId: string, occurredAt: Date) {
      await database.insert(contactBounceStates).values({ contactId, consecutiveSoftBounces: 0, updatedAt: occurredAt }).onConflictDoUpdate({
        target: contactBounceStates.contactId,
        set: { consecutiveSoftBounces: 0, updatedAt: occurredAt },
      });
    },

    async setSoftBounceCount(contactId: string, count: number, occurredAt: Date) {
      await database.insert(contactBounceStates).values({ contactId, consecutiveSoftBounces: count, updatedAt: occurredAt }).onConflictDoUpdate({
        target: contactBounceStates.contactId,
        set: { consecutiveSoftBounces: count, updatedAt: occurredAt },
      });
    },

    async removeSoftBounceSuppression(contactId: string, destinationHash: string) {
      await database.delete(contactSuppressions).where(and(
        eq(contactSuppressions.contactId, contactId),
        eq(contactSuppressions.channel, 'email'),
        eq(contactSuppressions.destinationHash, destinationHash),
        eq(contactSuppressions.cause, 'three-consecutive-soft-bounces'),
      ));
    },

    async hasSuppression(destinationHash: string) {
      return database
        .select({ id: contactSuppressions.id })
        .from(contactSuppressions)
        .where(and(eq(contactSuppressions.channel, 'email'), eq(contactSuppressions.destinationHash, destinationHash)))
        .limit(1)
        .then((rows) => rows.length > 0);
    },

    async removeSurvivingOptOutForReason(destinationHash: string, channel: Channel, reason: string) {
      await database.delete(survivingOptOuts).where(and(
        eq(survivingOptOuts.destinationHash, destinationHash),
        eq(survivingOptOuts.channel, channel),
        eq(survivingOptOuts.reason, reason),
      ));
    },

    /** A lifted suppression leaves the address subscribed, or unsubscribed while an opt-out remains. */
    async settleLiftedSuppression(destination: string, status: 'subscribed' | 'unsubscribed', occurredAt: Date) {
      await database.batch([
        database.update(contactEmailAddresses).set({channelStatus: status, channelStatusAt: occurredAt, updatedAt: occurredAt})
          .where(and(eq(contactEmailAddresses.email, destination), eq(contactEmailAddresses.channelStatus, 'suppressed'))),
        // The profile must agree with the lifted primary address. Keep any more
        // restrictive alias state rather than granting permission across a merge.
        database.update(contacts).set({
          emailStatus: sql`CASE
            WHEN EXISTS(SELECT 1 FROM contact_email_addresses WHERE contact_id=${contacts.id} AND channel_status='unsubscribed') THEN 'unsubscribed'
            WHEN EXISTS(SELECT 1 FROM contact_email_addresses WHERE contact_id=${contacts.id} AND channel_status='non-subscribed') THEN 'non-subscribed'
            WHEN EXISTS(SELECT 1 FROM contact_email_addresses WHERE contact_id=${contacts.id} AND channel_status='pending') THEN 'pending'
            ELSE ${status} END`,
          emailStatusAt: occurredAt, updatedAt: occurredAt,
        }).where(and(eq(contacts.email, destination), eq(contacts.emailStatus, 'suppressed'),
          sql`NOT EXISTS(SELECT 1 FROM contact_email_addresses WHERE contact_id=${contacts.id} AND channel_status='suppressed')`,
          sql`NOT EXISTS(SELECT 1 FROM contact_suppressions WHERE contact_id=${contacts.id} AND channel='email')`)),
      ]);
    },

    async recordBounceFact(values: typeof contactBounceFacts.$inferInsert) {
      const rows = await database.insert(contactBounceFacts).values(values).onConflictDoNothing().returning();
      return rows[0];
    },

    listBounceFacts(contactId: string) {
      return database.select().from(contactBounceFacts).where(eq(contactBounceFacts.contactId, contactId)).orderBy(asc(contactBounceFacts.occurredAt));
    },

    async acquireMergeLocks(survivorContactId: string, mergedContactId: string, mergeLock: string, now: Date) {
      const result = await database.run(sql`
        UPDATE contacts SET merge_lock = ${mergeLock}, updated_at = ${now.getTime()}
        WHERE id IN (${survivorContactId}, ${mergedContactId})
          AND (SELECT count(*) FROM contacts WHERE id IN (${survivorContactId}, ${mergedContactId})) = 2
          AND merge_lock IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM contacts
            WHERE id IN (${survivorContactId}, ${mergedContactId}) AND merge_lock IS NOT NULL
          )
      `);
      return result.meta.changes === 2;
    },

    async releaseMergeLocks(contactIds: string[], mergeLock: string, now: Date) {
      await database.update(contacts).set({ mergeLock: null, updatedAt: now }).where(and(
        inArray(contacts.id, contactIds),
        eq(contacts.mergeLock, mergeLock),
      ));
    },

    async createPublicActionToken(values: typeof publicActionTokens.$inferInsert) {
      await database.insert(publicActionTokens).values(values);
    },

    getPublicActionToken(tokenDigest: string, purpose: string) {
      return database
        .select()
        .from(publicActionTokens)
        .where(and(eq(publicActionTokens.tokenDigest, tokenDigest), eq(publicActionTokens.purpose, purpose)))
        .then((rows) => rows[0]);
    },

    async markPublicActionUsed(id: string, usedAt: Date, usedMethod: 'link' | 'one-click') {
      await database.update(publicActionTokens).set({ usedAt, usedMethod: usedMethod === 'link' ? 1 : 2, updatedAt: usedAt }).where(and(eq(publicActionTokens.id, id), isNull(publicActionTokens.usedAt)));
    },

    async takePublicTokenAllowance(tokenDigest: string, now: Date) {
      const windowStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
      await database.run(sql`
        INSERT INTO public_token_rate_limits (token_digest, window_started_at, request_count, updated_at)
        VALUES (${tokenDigest}, ${windowStart.getTime()}, 1, ${now.getTime()})
        ON CONFLICT(token_digest) DO UPDATE SET
          window_started_at = CASE WHEN public_token_rate_limits.window_started_at = ${windowStart.getTime()} THEN public_token_rate_limits.window_started_at ELSE ${windowStart.getTime()} END,
          request_count = CASE WHEN public_token_rate_limits.window_started_at = ${windowStart.getTime()} THEN public_token_rate_limits.request_count + 1 ELSE 1 END,
          updated_at = ${now.getTime()}
      `);
      return database
        .select()
        .from(publicTokenRateLimits)
        .where(eq(publicTokenRateLimits.tokenDigest, tokenDigest))
        .then((rows) => rows[0]?.requestCount ?? 0);
    },

    async recordSmsComplianceReply(values: typeof smsComplianceReplies.$inferInsert) {
      const inserted = await database.insert(smsComplianceReplies).values(values).onConflictDoNothing().returning({ id: smsComplianceReplies.id });
      return inserted.length > 0;
    },

    async moveContactData(mergedContactId: string, survivorContactId: string, occurredAt: Date, operatorId?: string) {
      const propertyMerge=await preparePropertyMerge(database.$client,survivorContactId,mergedContactId,occurredAt.getTime());
      const [mergedEmails, mergedPhones] = await Promise.all([this.listEmails(mergedContactId), this.listPhones(mergedContactId)]);
      for (const email of mergedEmails) {
        await database.update(contactEmailAddresses).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(contactEmailAddresses.id, email.id));
      }
      for (const phone of mergedPhones) {
        await database.update(contactPhones).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(contactPhones.id, phone.id));
      }
      await database.$client.batch([
        database.$client.prepare(`INSERT INTO signup_guide_entitlements(contact_id,guide_id,created_at)
          SELECT ?,guide_id,created_at FROM signup_guide_entitlements WHERE contact_id=?
          ON CONFLICT(contact_id,guide_id) DO UPDATE SET created_at=min(created_at,excluded.created_at)`).bind(survivorContactId,mergedContactId),
        database.$client.prepare('DELETE FROM signup_guide_entitlements WHERE contact_id=?').bind(mergedContactId),
        database.$client.prepare(`UPDATE move_in_contact_history SET has_history=max(has_history,COALESCE((SELECT has_history FROM move_in_contact_history other WHERE other.archive_id=move_in_contact_history.archive_id AND other.contact_id=?),0)) WHERE contact_id=?`).bind(mergedContactId,survivorContactId),
        database.$client.prepare('DELETE FROM move_in_contact_history WHERE contact_id=? AND archive_id IN (SELECT archive_id FROM move_in_contact_history WHERE contact_id=?)').bind(mergedContactId,survivorContactId),
        database.$client.prepare('UPDATE move_in_contact_history SET contact_id=? WHERE contact_id=?').bind(survivorContactId,mergedContactId),
      ]);
      await Promise.all([
        database.$client.batch(['incumbent_consent_links','sms_frequency_claims','sms_service_messages','sms_inbound_receipts','consent_handoff_claims','imported_engagement_facts'].map(table=>
          database.$client.prepare(`UPDATE ${table} SET contact_id=? WHERE contact_id=?`).bind(survivorContactId,mergedContactId))),
        database.update(contactImportRows).set({contactId:survivorContactId}).where(eq(contactImportRows.contactId,mergedContactId)),
        database.update(contactBounceFacts).set({contactId:survivorContactId}).where(eq(contactBounceFacts.contactId,mergedContactId)),
        database.update(contactHistory).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(contactHistory.contactId, mergedContactId)),
        database.update(consentEvidence).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(consentEvidence.contactId, mergedContactId)),
        database.update(consentConfirmations).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(consentConfirmations.contactId, mergedContactId)),
        database.update(contactSuppressions).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(contactSuppressions.contactId, mergedContactId)),
        database.update(publicActionTokens).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(publicActionTokens.contactId, mergedContactId)),
        database.update(smsComplianceReplies).set({ contactId: survivorContactId, updatedAt: occurredAt }).where(eq(smsComplianceReplies.contactId, mergedContactId)),
      ]);
      await database.run(sql`INSERT INTO contact_bounce_states (contact_id,consecutive_soft_bounces,updated_at)
        SELECT ${survivorContactId},consecutive_soft_bounces,${occurredAt.getTime()} FROM contact_bounce_states WHERE contact_id=${mergedContactId}
        ON CONFLICT(contact_id) DO UPDATE SET consecutive_soft_bounces=max(contact_bounce_states.consecutive_soft_bounces,excluded.consecutive_soft_bounces),updated_at=excluded.updated_at`);
      await database.delete(contactBounceStates).where(eq(contactBounceStates.contactId,mergedContactId));
      await database.$client.batch([mergeTagStatement(database.$client,survivorContactId,mergedContactId),...propertyMerge]);
      await database.insert(contactMerges).values({
        id: `${mergedContactId}_merged_${occurredAt.getTime()}`,
        survivorContactId,
        mergedContactId,
        operatorId: operatorId ?? null,
        occurredAt,
        createdAt: occurredAt,
        updatedAt: occurredAt,
      });
      await database.$client.batch([...mergePreferenceStatements(database.$client, survivorContactId, mergedContactId, occurredAt.getTime()),
        ...settleMergeStatus(database.$client,survivorContactId,mergedContactId,occurredAt.getTime()),
        ...mergeRecordStatements(database.$client,survivorContactId,mergedContactId),
        database.$client.prepare('DELETE FROM contacts WHERE id=?').bind(mergedContactId)]);
    },

    async discardUnlinkedContact(contactId: string) {
      await database.delete(contactEmailAddresses).where(eq(contactEmailAddresses.contactId, contactId));
      await database.delete(contactPhones).where(eq(contactPhones.contactId, contactId));
      await database.delete(contacts).where(eq(contacts.id, contactId));
    },
  };
}
