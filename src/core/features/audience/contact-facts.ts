import { desc } from 'drizzle-orm';
import type { Database } from '@/core/platform/db/client';
import { among, byContact } from '@/core/shared/by-contact';
import { brevoAttestationVersion, brevoCompletionKey, mailchimpAttestationVersion, mailchimpCompletionKey } from '../move-in/brevo-completion';
import { readPreferenceRestrictions, type PreferenceCampaign } from './preference-eligibility';
import { contactEmailAddresses, contactPhones, contacts, consentEvidence, contactSuppressions } from './schema';
import { propertyFields } from './properties/read';

type Link = { id: string; attestation_id: string; evidence_at: number; time_quality: string; revoked_at: number | null };
type Profile = { contactId: string; detail: string };

/** What eligibility and segment rules read about contacts. Every read takes the contacts it is
 * for, so one person and a whole audience are answered by the same statement. */
export function createContactFacts(database: Database) {
  const db = database.$client;
  const listed = 'IN (SELECT value FROM json_each(?1))';
  /** Statements bind the contacts as ?1 and their other values after them. */
  const read = async <Row>(statement: string, ids: string[], ...values: unknown[]) =>
    (await db.prepare(statement).bind(JSON.stringify(ids), ...values).all<Row>()).results;

  return {
    async contacts(ids: string[]) {
      return new Map((await database.select().from(contacts).where(among(contacts.id, ids))).map(row => [row.id, row]));
    },
    async emails(ids: string[]) {
      return byContact(await database.select().from(contactEmailAddresses).where(among(contactEmailAddresses.contactId, ids)));
    },
    async phones(ids: string[]) {
      return byContact(await database.select().from(contactPhones).where(among(contactPhones.contactId, ids)));
    },
    async consent(ids: string[]) {
      const [evidence, links] = await Promise.all([
        database.select().from(consentEvidence).where(among(consentEvidence.contactId, ids)).orderBy(desc(consentEvidence.occurredAt)),
        read<Link>(`SELECT l.id,l.attestation_id,l.evidence_at,l.time_quality,a.revoked_at
          FROM incumbent_consent_links l JOIN consent_attestations a ON a.id=l.attestation_id WHERE l.contact_id ${listed}`, ids),
      ]);
      const held = new Map(links.map(link => [link.id, link]));
      return byContact(evidence.map(row => {
        const link = held.get(row.id);
        return { ...row, attestationId: link?.attestation_id, evidenceKind: link ? 'incumbent-held' : undefined, timeQuality: link?.time_quality,
          incumbentAt: link && link.revoked_at === null ? new Date(link.evidence_at) : undefined };
      }));
    },
    /** The latest consent, click or order that keeps someone from being dormant. */
    async lastActivity(ids: string[], now: Date) {
      const rows = await read<{ contactId: string; at: number }>(`SELECT contact_id contactId, MAX(at) at FROM (
        SELECT e.contact_id, CASE WHEN e.confirmed_at<=?2 THEN e.confirmed_at
          WHEN l.time_quality IN ('OPTIN_TIME','CONFIRM_TIME') AND a.revoked_at IS NULL AND l.evidence_at<=?2 THEN l.evidence_at END at
        FROM consent_evidence e LEFT JOIN incumbent_consent_links l ON l.id=e.id LEFT JOIN consent_attestations a ON a.id=l.attestation_id WHERE e.contact_id ${listed}
        UNION ALL SELECT contact_id,occurred_at FROM contact_history WHERE contact_id ${listed} AND kind IN ('consent-captured','consent-confirmed','opt-out') AND occurred_at<=?2
        UNION ALL SELECT r.contact_id,c.occurred_at FROM link_click_facts c JOIN recipient_steps r ON r.id=c.recipient_step_id WHERE r.contact_id ${listed} AND c.automated=0 AND c.occurred_at<=?2
        UNION ALL SELECT f.contact_id,f.occurred_at FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id WHERE f.contact_id ${listed} AND f.kind='click' AND f.occurred_at<=?2 AND a.state='applied'
        UNION ALL SELECT contact_id,purchased_at FROM commerce_orders WHERE contact_id ${listed} AND qualifying=1 AND purchased_at<=?2
      ) GROUP BY contact_id HAVING MAX(at) IS NOT NULL`, ids, now.getTime());
      return new Map(rows.map(row => [row.contactId, new Date(row.at)]));
    },
    /** Whether a recent move-in left a contact without its earlier history, and any opens it did bring. */
    async importedHistory(ids: string[], now: Date, cutoff: number) {
      // A Brevo or Mailchimp audience export carries no engagement history. Completion starts the
      // grace window without treating the export timestamp as contact activity.
      const [coverage, opens] = await Promise.all([
        read<{ contactId: string; started: number; hasHistory: number }>(`SELECT contact_id contactId, min(started) started, max(has_history) hasHistory FROM (
          SELECT h.contact_id, a.applied_at AS started, h.has_history FROM move_in_contact_history h JOIN move_in_archives a ON a.id=h.archive_id
          WHERE h.contact_id ${listed} AND a.state='applied' AND a.applied_at<=?2
          UNION ALL
          SELECT e.contact_id, completion.occurred_at, 0 FROM consent_evidence e
          JOIN incumbent_consent_links l ON l.id=e.id JOIN consent_attestations a ON a.id=l.attestation_id
          JOIN lifecycle_audit_entries completion ON completion.operation_key=(CASE a.wording_version WHEN ?4 THEN ?3 WHEN ?6 THEN ?5 END) || substr(a.archive_id,5)
          WHERE e.contact_id ${listed} AND completion.occurred_at<=?2
        ) GROUP BY contact_id`, ids, now.getTime(), brevoCompletionKey, brevoAttestationVersion, mailchimpCompletionKey, mailchimpAttestationVersion),
        read<{ contactId: string }>(`SELECT DISTINCT f.contact_id contactId FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id
          WHERE f.contact_id ${listed} AND a.state='applied' AND f.kind='open' AND f.occurred_at>=?2 AND f.occurred_at<=?3`, ids, cutoff, now.getTime()),
      ]);
      const started = new Map(coverage.map(row => [row.contactId, row])), opened = new Set(opens.map(row => row.contactId));
      return new Map(ids.map(id => {
        const own = started.get(id);
        return [id, { noHistory: own?.started != null && !own.hasHistory && own.started > cutoff, importedOpens: opened.has(id) }];
      }));
    },
    /** Imported and integration details with the property and tag changes made in Mango on top. */
    async profiles(ids: string[]) {
      const history = `SELECT contact_id contactId,detail FROM contact_history WHERE contact_id ${listed} AND kind=?2 ORDER BY occurred_at,id`;
      const [own, imported, changes, overrides] = await Promise.all([
        read<{ contactId: string; fields: string; tags: string }>(`SELECT contact_id contactId,fields_json fields,tags_json tags FROM integration_contact_profiles WHERE contact_id ${listed}`, ids),
        read<Profile>(history, ids, 'incumbent-profile').then(byContact),
        read<Profile>(history, ids, 'property-change').then(byContact),
        read<{ contactId: string; tag: string; present: number }>(`SELECT contact_id contactId,tag,present FROM contact_tag_overrides WHERE contact_id ${listed}`, ids).then(byContact),
      ]);
      const profiles = new Map(own.map(row => [row.contactId, row]));
      return new Map(ids.map(id => {
        const fields: Record<string, unknown> = Object.create(null), tags = new Set<string>();
        for (const record of imported.get(id) ?? []) {
          const profile = JSON.parse(record.detail);
          Object.assign(fields, profile.fields, { importedTopics: profile.topics });
          for (const topic of profile.topics) fields['imported-topic:' + topic] = true;
          for (const tag of profile.tags) tags.add(tag);
        }
        const row = profiles.get(id);
        if (row) { Object.assign(fields, JSON.parse(row.fields)); for (const tag of JSON.parse(row.tags)) tags.add(tag); }
        for (const change of overrides.get(id) ?? []) { if (change.present) tags.add(change.tag); else tags.delete(change.tag); }
        return [id, { fields: propertyFields(fields, changes.get(id) ?? []), tags: [...tags].sort() }];
      }));
    },
    async clicked(ids: string[], channel: 'email' | 'sms', from: Date, now: Date) {
      const native = await read<{ contactId: string }>(`SELECT DISTINCT r.contact_id contactId FROM link_click_facts c JOIN recipient_steps r ON r.id=c.recipient_step_id
        WHERE r.contact_id ${listed} AND r.channel=?2 AND c.automated=0 AND c.occurred_at>=?3 AND c.occurred_at<=?4`, ids, channel, from.getTime(), now.getTime());
      const imported = channel === 'email' ? await read<{ contactId: string }>(`SELECT DISTINCT f.contact_id contactId FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id
        WHERE f.contact_id ${listed} AND f.kind='click' AND a.state='applied' AND f.occurred_at>=?2 AND f.occurred_at<=?3`, ids, from.getTime(), now.getTime()) : [];
      return new Map([...native, ...imported].map(row => [row.contactId, true]));
    },
    async paid(ids: string[]) {
      return new Map((await read<{ contactId: string }>(`SELECT DISTINCT contact_id contactId FROM paid_subscriptions WHERE state='active' AND contact_id ${listed}`, ids)).map(row => [row.contactId, true]));
    },
    preferences: (ids: string[], campaign?: PreferenceCampaign) => readPreferenceRestrictions(db, ids, campaign),
    /** Every destination that may not be messaged, as channel:hash. */
    async suppressed() {
      return new Set((await database.selectDistinct({ channel: contactSuppressions.channel, hash: contactSuppressions.destinationHash })
        .from(contactSuppressions)).map(row => `${row.channel}:${row.hash}`));
    },
  };
}
