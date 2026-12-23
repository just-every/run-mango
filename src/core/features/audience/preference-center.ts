import { sha256, ulid } from '@/core/shared/ids';
import seed from '../../../../seed.json' with { type: 'json' };
import { loadPreferenceSettings, preferenceTextFields } from './preference-settings';
import { preferenceDay, preferenceDisplayNameLimit } from './preference-options';
import { preparePreferenceOptOut } from './preference-opt-out';
import { readPropertyFields, readTypedProperty } from './properties/read';
import { PropertyError } from './properties/types';
import { propertyWriteStatements } from './properties/write';
import { contactPersonalisation } from './contact-personalisation';
import { localScheduleTime } from '@/core/features/lifecycle/schedule';
import { newsletterTimeZone } from '@/core/features/settings/newsletter-time-zone';
import type { createAudienceRepository } from './repository';
import type { AudienceDependencies } from './service';

/** When a pause ends, on the newsletter's own clock. A pause can end at midnight there, which is another day in UTC. */
export const pauseEndWords = (at: number, timeZone: string) => `${localScheduleTime(new Date(at), timeZone).replace('T', ' ')} (${timeZone})`;

const purpose = 'subscriber-preferences';
const recipient = `
  FROM public_action_tokens t JOIN recipient_steps r ON r.id=t.recipient_step_id AND r.contact_id=t.contact_id
  JOIN campaign_revisions v ON v.id=r.revision_id
  JOIN contacts c ON c.id=r.contact_id AND c.merge_lock IS NULL
  JOIN contact_email_addresses a ON a.contact_id=c.id AND a.email=r.destination
  WHERE t.id=? AND t.token_digest=? AND t.purpose='subscriber-preferences' AND t.expires_at>?
    AND t.channel='email' AND r.channel='email' AND r.first_attempt_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM contact_merges m WHERE m.survivor_contact_id=c.id AND m.occurred_at>=r.first_attempt_at)`;

const named = `
  FROM contacts c JOIN contact_email_addresses a ON a.contact_id=c.id
  WHERE a.email=? AND c.merge_lock IS NULL`;

/** Who may change these choices, as the FROM clause every write checks again. */
type Source = { from: string; key: (string | number)[]; label: string };
type PreferenceContact = { id: string; email: string | null; displayName: string; destination: string; sender: string; revision: string };

export type PreferenceForm = { revision: string; settingsRevision: string } & (
  | { action: 'unsubscribe' }
  | { action: 'save'; topics: Record<string, boolean>; frequency?: number; pause: number; pausedUntil?: number; displayName?: string; fields: Record<string, string> }
);

export function createPreferenceCenter(
  db: D1Database, repository: ReturnType<typeof createAudienceRepository>, dependencies?: AudienceDependencies,
) {
  async function issue(input: { contactId: string; recipientStepId: string; expiresAt: Date }, now = new Date()) {
    if (!dependencies) throw new Error('Subscriber preference links require a token signer.');
    const id = ulid(now.getTime());
    const token = await dependencies.publicTokens.issuePublicToken(id, purpose, input.expiresAt);
    await repository.createPublicActionToken({
      ...input, id, purpose, channel: 'email', tokenDigest: await sha256(token), usedAt: null, createdAt: now, updatedAt: now,
    });
    return token;
  }

  async function read(token: string, now: Date) {
    const verified = await dependencies?.publicTokens.verifyPublicToken(token, purpose);
    if (!verified) return { kind: 'invalid' as const };
    const digest = await sha256(token);
    const source: Source = { from: recipient, key: [verified.id, digest, now.getTime()], label: 'Subscriber preference center' };
    const contact = await db.prepare(`SELECT c.id, c.email, c.display_name AS displayName, r.destination, v.sender_name AS sender,
      COALESCE((SELECT revision FROM subscriber_preferences WHERE contact_id=c.id),'') AS revision ${recipient}`)
      .bind(...source.key).first<PreferenceContact>();
    if (!contact) return { kind: 'invalid' as const };
    if (await repository.takePublicTokenAllowance(digest, now) > seed.limits.preferenceRequestsPerMinutePerToken) return { kind: 'rate-limited' as const };
    return load(source, contact, now);
  }

  /** The same choices for a reader who wrote to the company, found by the address they wrote about. */
  async function readFor(email: string, sender: string, now: Date) {
    const source: Source = { from: named, key: [email], label: 'Reader request' };
    const contact = await db.prepare(`SELECT c.id, c.email, c.display_name AS displayName, a.email AS destination, ? AS sender,
      COALESCE((SELECT revision FROM subscriber_preferences WHERE contact_id=c.id),'') AS revision ${named}`)
      .bind(sender, ...source.key).first<PreferenceContact>();
    return contact ? load(source, contact, now) : { kind: 'invalid' as const };
  }

  async function load(source: Source, contact: PreferenceContact, now: Date) {
    const [{ timeZone }, settings, state, evidence, withdrawn, definitions, values] = await Promise.all([
      newsletterTimeZone(db),
      loadPreferenceSettings(db),
      db.prepare('SELECT email_interval_days AS frequency, paused_until AS pausedUntil FROM subscriber_preferences WHERE contact_id=?')
        .bind(contact.id).first<{ frequency: number; pausedUntil: number }>(),
      repository.listConsent(contact.id),
      db.prepare('SELECT topic FROM subscriber_topic_opt_outs WHERE contact_id=? AND sender=? ORDER BY topic')
        .bind(contact.id, contact.sender).all<{ topic: string }>(),
      preferenceTextFields(db),
      readPropertyFields(db, contact.id),
    ]);
    if (!await db.prepare(`SELECT 1 ${source.from}`).bind(...source.key).first()) return { kind: 'invalid' as const };
    const available = [...new Set(evidence.filter(row => row.channel === 'email' && row.destination === contact.destination
      && row.brandOrLegalSender === contact.sender && ((row.confirmedAt && row.confirmedAt <= now) || (row.incumbentAt && row.incumbentAt <= now)))
      .map(row => row.messageCategory))].sort();
    const optedOut = new Set(withdrawn.results.map(row => row.topic));
    return {
      kind: 'ready' as const, source, contact, settings, timeZone,
      topics: available.map(name => ({ name, checked: !optedOut.has(name) })),
      displayName: settings.options.displayName ? (contactPersonalisation(contact, contact.destination).displayName ?? '').replace(/[\r\n]/g, '').trim() : undefined,
      fields: definitions.filter(field => settings.options.textFields.includes(field.key))
        .map(field => ({ ...field, value: String(readTypedProperty(field, values).value ?? '') })),
      pausedUntil: state?.pausedUntil ?? 0, frequency: state?.frequency ?? 0,
    };
  }

  async function confirm(token: string, form: PreferenceForm, now: Date) {
    const page = await read(token, now);
    return page.kind === 'ready' ? apply(page, form, now) : page;
  }

  async function apply(page: Extract<Awaited<ReturnType<typeof load>>, { kind: 'ready' }>, form: PreferenceForm, now: Date) {
    const { contact, source: { from, key, label } } = page;
    if (contact.revision !== form.revision || page.settings.revision !== form.settingsRevision) return { kind: 'stale' as const };
    const at = now.getTime(), operation = ulid(at);
    const isSave = form.action === 'save';
    const optOut = isSave ? undefined : await preparePreferenceOptOut(db, contact.id, dependencies!.contactHashSalt, at);
    let changes: D1PreparedStatement[] = [];
    let frequency = page.frequency, pausedUntil = page.pausedUntil;
    let topicChanges: { name: string; subscribed: boolean }[] = [];
    if (isSave) {
      const fields = new Set(page.fields.map(field => field.key));
      if (Object.keys(form.topics).some(topic => !page.topics.some(offered => offered.name === topic))
        || (form.frequency && !page.settings.options.frequencies.some(value => value === form.frequency))
        || (form.displayName !== undefined && page.displayName === undefined)
        || Object.keys(form.fields).some(field => !fields.has(field))) return { kind: 'invalid-input' as const };

      frequency = form.frequency ?? frequency;
      pausedUntil = form.pausedUntil !== undefined ? form.pausedUntil : form.pause === -1 ? pausedUntil : form.pause === 0 ? 0 : at + form.pause * preferenceDay;
      topicChanges = page.topics.filter(topic => Object.hasOwn(form.topics, topic.name) && topic.checked !== form.topics[topic.name])
        .map(topic => ({ name: topic.name, subscribed: form.topics[topic.name] }));
      const recorded = { sql: 'EXISTS (SELECT 1 FROM contact_history WHERE id=?)', params: [operation] };
      changes = [
        db.prepare(`DELETE FROM subscriber_topic_opt_outs WHERE contact_id=? AND sender=?
          AND topic IN (SELECT value FROM json_each(?)) AND ${recorded.sql}`)
          .bind(contact.id, contact.sender, JSON.stringify(topicChanges.filter(topic => topic.subscribed).map(topic => topic.name)), operation),
        db.prepare(`INSERT INTO subscriber_topic_opt_outs(contact_id,sender,topic,occurred_at)
          SELECT ?,?,value,? FROM json_each(?) WHERE ${recorded.sql} ON CONFLICT DO NOTHING`)
          .bind(contact.id, contact.sender, at, JSON.stringify(topicChanges.filter(topic => !topic.subscribed).map(topic => topic.name)), operation),
      ];
      if (form.displayName !== undefined && form.displayName !== page.displayName) {
        if (form.displayName.length > preferenceDisplayNameLimit || /[\u0000-\u001f\u007f]/u.test(form.displayName)) return { kind: 'invalid-input' as const };
        changes.push(db.prepare(`UPDATE contacts SET display_name=?,updated_at=max(updated_at,?) WHERE id=? AND ${recorded.sql}`)
          .bind(form.displayName || (contact.email ?? contact.destination), at, contact.id, operation));
      }
      if (Object.keys(form.fields).length) {
        const values = Object.fromEntries(Object.entries(form.fields).map(([field, value]) => [field, value || null]));
        try {
          const properties = await propertyWriteStatements(db, contact.id, values,
            { kind: 'recipient', label }, at, false, recorded);
          changes.push(...properties.statements);
        } catch (error) {
          if (error instanceof PropertyError) return { kind: 'stale' as const };
          throw error;
        }
      }
    }

    // One transaction records the confirming action and applies every change.
    // The old form revision makes concurrent submissions and replays harmless.
    let results: D1Result[];
    try {
      results = await db.batch([
        db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
          SELECT ?,c.id,?,?,?,?,? ${from}
            AND COALESCE((SELECT revision FROM subscriber_preferences WHERE contact_id=c.id),'')=?
            AND COALESCE((SELECT revision FROM subscriber_preference_settings WHERE id=1),'')=?
            ${optOut ? `AND (${optOut.guard.sql})` : ''}`)
          .bind(operation, isSave ? 'subscriber-preferences' : 'preference-unsubscribe',
            JSON.stringify(isSave ? { source: label, sender: contact.sender, topics: topicChanges, frequency, pausedUntil }
              : { source: label, action: 'unsubscribe-all' }), at, at, at,
            ...key, form.revision, form.settingsRevision, ...(optOut?.guard.params ?? [])),
        db.prepare(`INSERT INTO subscriber_preferences(contact_id,email_interval_days,paused_until,revision,updated_at)
          SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM contact_history WHERE id=?)
          ON CONFLICT(contact_id) DO UPDATE SET email_interval_days=excluded.email_interval_days,
            paused_until=excluded.paused_until,revision=excluded.revision,updated_at=excluded.updated_at`)
          .bind(contact.id, frequency, pausedUntil, operation, at, operation),
        ...changes,
        ...(optOut ? [
          ...optOut.statements(operation),
          db.prepare(`UPDATE public_action_tokens SET used_at=?,used_method=1,updated_at=?
            WHERE id=? AND used_at IS NULL AND EXISTS (SELECT 1 FROM contact_history WHERE id=?)`)
            .bind(at, at, key[0], operation),
        ] : []),
      ]);
    } catch (error) {
      if (String(error).includes('ik_d1_assertions')) return { kind: 'stale' as const };
      throw error;
    }
    if (!results[0].meta.changes) return { kind: 'stale' as const };
    if (optOut) for (const { address, channel } of optOut.destinations) await dependencies?.restrictionChanged?.(address, channel);
    return { kind: isSave ? 'saved' as const : 'unsubscribed' as const };
  }

  return { issue, read, confirm, readFor, apply };
}
