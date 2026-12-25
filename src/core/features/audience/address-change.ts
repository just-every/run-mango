import { sha256, ulid } from '@/core/shared/ids';
import { recordActivity } from '@/core/features/auth/activity-record';
import { settleSignupFailure } from './confirmation-resume';
import { canonicalEmail } from './identity';
import { domainSpellings } from './import-address';
import { ownStopSql } from './public-resubscribe-policy';
import { emailRestrictions, stopSpellings } from './reader-standing';
import { admitSignup } from './signup-admission';
import { signupCapacity } from './signup-capacity';
import { dailyConfirmationKey } from './signup-security';
import type { createAudienceRepository } from './repository';
import type { AudienceDependencies } from './service';

/** The capture method of a move's confirmation. It keeps a reader who moves out of the counts of new sign-ups. */
export const addressChangeMethod = 'address-change';
const lifetimeMs = 30 * 86_400_000;

type State = 'owner' | 'confirm' | 'done' | 'refused' | 'ended';
export type AddressChange = {
  id: string; contact_id: string; from_email: string; to_email: string; state: State; reason: string;
  evidence_id: string | null; requested_by: string; decided_by: string | null; requested_at: number; updated_at: number;
};
/** The sender and terms the reader confirms, as the signup page states them now. */
export type ReaderOffer = { sender: string; frequencyDisclosure: string };
type Repository = ReturnType<typeof createAudienceRepository>;
type Evidence = NonNullable<Awaited<ReturnType<Repository['getConsent']>>>;
type Confirmation = NonNullable<Awaited<ReturnType<Repository['getConfirmationByConsentEvidenceId']>>>;
type Tools = {
  dependencies: () => AudienceDependencies;
  hash(email: string): Promise<string>;
  optOut(input: { destination: string; channel: 'email'; reason: string; detail: string; occurredAt: Date; stableId: string }): Promise<unknown>;
  merge(survivor: string, merged: string, operator: string): Promise<unknown>;
};

/** What a request came to. Nothing here is a delivery claim: 'confirmation_accepted' is the provider's acceptance. */
export type MoveOutcome =
  | 'not_on_list' | 'same_address' | 'already_moved' | 'moved' | 'stop_kept' | 'busy' | 'blocked'
  | 'new_address_said_stop' | 'new_address_blocked' | 'refused_by_owner' | 'waiting_for_owner'
  | 'waiting_for_reader' | 'confirmation_accepted' | 'confirmation_waiting' | 'confirmation_unclear'
  | 'confirmation_not_sent' | 'too_many_confirmations' | 'confirm_on_form';

/** A reader keeps one contact when they change address, so choices, history, paid access and every stop
 * stay with the person. Mail goes to the new address only after its own inbox confirmed. */
export function createAddressChanges(db: D1Database, repository: Repository, tools: Tools) {
  const read = (id: string) => db.prepare('SELECT * FROM reader_address_changes WHERE id=?').bind(id).first<AddressChange>();
  const forEvidence = (id: string) => db.prepare('SELECT * FROM reader_address_changes WHERE evidence_id=?').bind(id).first<AddressChange>();
  const settle = (change: AddressChange, state: State, by?: string) => db.prepare(
    `UPDATE reader_address_changes SET state=?,decided_by=COALESCE(?,decided_by),updated_at=? WHERE id=? AND state=?`)
    .bind(state, by ?? null, Date.now(), change.id, change.state).run();
  const note = (change: AddressChange, kind: string, detail: string, at = Date.now()) => db.prepare(`INSERT INTO contact_history
    (id,contact_id,kind,detail,occurred_at,created_at,updated_at) SELECT ?,id,?,?,?,?,? FROM contacts WHERE id=? ON CONFLICT(id) DO NOTHING`)
    .bind(`${change.id}_${kind}`, kind, detail, at, at, at, change.contact_id);
  const restrictions = async (email: string) => {
    const [rows, contact] = await Promise.all([emailRestrictions(db, tools.hash, email), repository.findContactByEmail(email)]);
    // A person who stopped at another of their addresses stopped here too.
    if (contact?.emailStatus === 'unsubscribed' && !rows.some(row => row.kind === 'stop')) {
      rows.push({ kind: 'stop', at: contact.emailStatusAt?.getTime() ?? Date.now(), reason: 'contact-unsubscribed' });
    }
    return rows;
  };

  /** The person's stop follows them, for the new address and for good. */
  async function carryStop(from: string, to: string, at: number, id: string) {
    await tools.optOut({ destination: to, channel: 'email', reason: 'operator-recorded-opt-out',
      detail: 'The reader stopped mail to their earlier address. Their stop covers this one too.', occurredAt: new Date(at), stableId: `${id}_carried-stop` });
    // Kept under any spelling of the earlier address, it holds for every spelling of the new one.
    const kept = JSON.stringify(await Promise.all(stopSpellings(from).map(tools.hash)));
    await db.batch(await Promise.all(domainSpellings(to).map(async (spelling, index) => db.prepare(`INSERT INTO reader_stops(destination_hash,id,asked_at,recorded_at,asked_how,recorded_by)
      SELECT ?,?,asked_at,?,asked_how,recorded_by FROM reader_stops WHERE destination_hash IN (SELECT value FROM json_each(?)) ORDER BY asked_at DESC LIMIT 1
      ON CONFLICT(destination_hash) DO UPDATE SET asked_at=excluded.asked_at,recorded_at=excluded.recorded_at WHERE excluded.asked_at>reader_stops.asked_at`)
      .bind(await tools.hash(spelling), index ? `${id}_stop_${index}` : `${id}_stop`, Date.now(), kept))));
  }

  /** Where an open confirmation stands, from the records its sending left. */
  async function confirmationState(change: AddressChange): Promise<MoveOutcome | undefined> {
    const row = change.evidence_id && await db.prepare(`SELECT r.status,p.expires_at expires,p.confirmed_at confirmed,
        EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=p.id) claimed
      FROM consent_confirmations p LEFT JOIN audience_signup_requests r ON r.id=p.consent_evidence_id WHERE p.consent_evidence_id=?`)
      .bind(change.evidence_id).first<{ status: string | null; expires: number; confirmed: number | null; claimed: number }>();
    if (!row || (row.expires <= Date.now() && !row.confirmed)) return undefined;
    if (row.status === 'deferred') return 'confirmation_waiting';
    if (row.status === 'failed') return 'confirmation_unclear';
    return row.status === 'unsent' ? undefined : row.claimed || row.confirmed ? 'waiting_for_reader' : 'confirmation_waiting';
  }

  /** One transaction decides whether this link may still leave. The provider call follows at once. */
  async function claim(confirmationId: string, tokenDigest: string, change: AddressChange) {
    const [from, to] = await Promise.all([tools.hash(change.from_email), tools.hash(change.to_email)]), now = Date.now();
    const claimed = await db.batch([db.prepare(`INSERT INTO consent_handoff_claims(id,contact_id,created_at)
        SELECT p.id,p.contact_id,? FROM consent_confirmations p JOIN consent_evidence e ON e.id=p.consent_evidence_id
          JOIN reader_address_changes r ON r.evidence_id=e.id AND r.state='confirm' AND r.contact_id=p.contact_id
          JOIN contacts c ON c.id=p.contact_id AND c.merge_lock IS NULL
        WHERE p.id=? AND p.token_digest=? AND p.confirmed_at IS NULL AND e.confirmed_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM surviving_opt_outs WHERE channel='email' AND destination_hash=? AND occurred_at>=e.occurred_at)
          AND NOT EXISTS(SELECT 1 FROM contact_suppressions WHERE channel='email' AND destination_hash=?)
          AND NOT EXISTS(SELECT 1 FROM surviving_opt_outs o WHERE o.channel='email' AND o.destination_hash=? AND o.occurred_at>=e.occurred_at AND ${ownStopSql('o')})
          AND NOT EXISTS(SELECT 1 FROM contact_email_addresses a WHERE a.email=e.destination AND a.contact_id<>p.contact_id)
        ON CONFLICT(id) DO NOTHING RETURNING id`).bind(now, confirmationId, tokenDigest, to, to, from),
      note(change, 'confirmation-attempted', 'A confirmation for the new address was authorized. The provider outcome is recorded separately.', now)]);
    return claimed[0].results.length === 1;
  }

  async function dispatch(change: AddressChange, evidence: Evidence, tokenFor: (id: string, digest: string, expiresAt: Date) => Promise<boolean>, expiresAt: Date) {
    const { publicTokens, confirmationDispatcher } = tools.dependencies(), id = `${evidence.id}_confirmation`;
    const token = await publicTokens.issuePublicToken(id, 'consent-confirmation', expiresAt), digest = await sha256(token);
    if (!await tokenFor(id, digest, expiresAt)) return false;
    const sent = await confirmationDispatcher.sendConfirmation({ channel: 'email', destination: change.to_email, token, expiresAt,
      contactId: change.contact_id, consentId: evidence.id, newAddress: true }, () => claim(id, digest, change));
    return sent !== false;
  }

  async function start(change: AddressChange, offer: ReaderOffer): Promise<MoveOutcome> {
    const { contactHashSalt } = tools.dependencies(), capacity = await signupCapacity(db), id = `address-change_${ulid()}`;
    const [destinationHash, networkKey] = await Promise.all([
      sha256(`${contactHashSalt}:signup-email:${change.to_email}`), sha256(`${contactHashSalt}:signup:${change.requested_by}`)]);
    const admitted = await admitSignup(db, { id, destinationHash, destinationCounterKey: await dailyConfirmationKey(contactHashSalt, change.to_email), networkKey, kiosk: false, challenged: false, confirmation: true, levels: capacity.levels });
    if (admitted.kind !== 'accepted') return 'too_many_confirmations';
    // The reader confirms the list they already read here, or the newsletter when none was confirmed.
    const now = new Date(admitted.now), held = await db.prepare(`SELECT message_category category FROM consent_evidence
      WHERE contact_id=? AND channel='email' AND destination=? AND brand_or_legal_sender=? AND confirmed_at IS NOT NULL
      ORDER BY message_category='newsletter' DESC,confirmed_at DESC LIMIT 1`).bind(change.contact_id, change.from_email, offer.sender).first<{ category: string }>();
    const evidence = await repository.recordConsent({ id, contactId: change.contact_id, channel: 'email', destination: change.to_email,
      brandOrLegalSender: offer.sender, smsProgram: null, messageCategory: held?.category ?? 'newsletter', frequencyDisclosure: offer.frequencyDisclosure,
      destinationJurisdiction: 'Not provided', captureMethod: addressChangeMethod, captureSource: 'The reader asked to move to this address',
      consentText: `I want the email newsletters from ${offer.sender} at this address. I can unsubscribe at any time.`, consentVersion: 'address-change-v1',
      occurredAt: now, confirmationRequired: true, confirmedAt: null, createdAt: now, updatedAt: now });
    if (!evidence) throw new Error('The address confirmation could not be recorded.');
    const moved = await db.prepare(`UPDATE reader_address_changes SET state='confirm',evidence_id=?,updated_at=? WHERE id=? AND state IN ('owner','confirm')`)
      .bind(id, Date.now(), change.id).run();
    if (!moved.meta.changes) return 'busy';
    change = { ...change, state: 'confirm', evidence_id: id };
    try {
      const sent = await dispatch(change, evidence, async (confirmationId, tokenDigest, expiresAt) => {
        await repository.createConfirmation({ id: confirmationId, consentEvidenceId: id, contactId: change.contact_id, channel: 'email', tokenDigest,
          sentAt: now, expiresAt, confirmedAt: null, createdAt: now, updatedAt: now });
        return true;
      }, new Date(now.getTime() + lifetimeMs));
      await db.prepare('UPDATE audience_signup_requests SET status=? WHERE id=?').bind(sent ? 'sent' : 'unsent', id).run();
      return sent ? 'confirmation_accepted' : 'confirmation_not_sent';
    } catch (error) {
      const outcome = await settleSignupFailure(db, id, error);
      return outcome === 'waiting' ? 'confirmation_waiting' : outcome === 'uncertain' ? 'confirmation_unclear' : 'confirmation_not_sent';
    }
  }

  /** The new address belongs to this contact and is confirmed, so it becomes the reader's address. */
  async function finish(change: AddressChange, by?: string) {
    const { from_email: from, to_email: to, contact_id: contactId } = change, now = Date.now();
    const lists = (await db.prepare(`SELECT id FROM (SELECT e.id,row_number() OVER (PARTITION BY e.brand_or_legal_sender,e.message_category ORDER BY e.confirmed_at DESC) n
        FROM consent_evidence e WHERE e.contact_id=?1 AND e.channel='email' AND e.destination=?2
          AND (e.confirmed_at IS NOT NULL OR EXISTS(SELECT 1 FROM incumbent_consent_links l JOIN consent_attestations a ON a.id=l.attestation_id WHERE l.id=e.id AND a.revoked_at IS NULL))
          AND NOT EXISTS(SELECT 1 FROM consent_evidence h WHERE h.contact_id=?1 AND h.channel='email' AND h.destination=?3 AND h.confirmed_at IS NOT NULL
            AND h.brand_or_legal_sender=e.brand_or_legal_sender AND h.message_category=e.message_category)) WHERE n=1`)
      .bind(contactId, from, to).all<{ id: string }>()).results;
    // Only a failure to deliver to the old address is left behind. Any stop or block keeps the contact as it is.
    const held = [...await restrictions(from), ...await restrictions(to)].some(row => row.kind !== 'delivery');
    const open = `EXISTS(SELECT 1 FROM reader_address_changes WHERE id=? AND state IN ('owner','confirm'))`;
    await db.batch([
      // The lists the reader had agreed to. Their topics, pace and pause belong to the contact and need no copy.
      ...lists.map((list, index) => db.prepare(`INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,sms_program,message_category,
          frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
        SELECT ?,contact_id,'email',?,brand_or_legal_sender,NULL,message_category,frequency_disclosure,destination_jurisdiction,?,
          'Agreed at the earlier address, record '||id,consent_text,consent_version,?,1,?,?,? FROM consent_evidence WHERE id=? AND ${open} ON CONFLICT(id) DO NOTHING`)
        .bind(`${change.id}_list_${index}`, to, addressChangeMethod, now, now, now, now, list.id, change.id)),
      // The old address stays on the contact, so old links, late events and the payment provider still find this person.
      db.prepare(`UPDATE contact_email_addresses SET channel_status='non-subscribed',channel_status_at=?,updated_at=?
        WHERE contact_id=? AND email=? AND channel_status IN ('subscribed','pending') AND ${open}`).bind(now, now, contactId, from, change.id),
      db.prepare(`UPDATE contacts SET email=?,display_name=CASE WHEN lower(display_name)=? THEN ? ELSE display_name END,
        email_status=CASE WHEN ? AND email_status IN ('suppressed','non-subscribed','pending') THEN 'subscribed' ELSE email_status END,
        updated_at=? WHERE id=? AND ${open}`).bind(to, from, to, held ? 0 : 1, now, contactId, change.id),
      note(change, 'address-changed', 'The reader moved to a new address. Choices, history and paid access stayed with this contact.', now),
      db.prepare(`UPDATE reader_address_changes SET state='done',decided_by=COALESCE(?,decided_by),updated_at=? WHERE id=? AND state IN ('owner','confirm')`)
        .bind(by ?? null, now, change.id),
    ]);
  }

  const confirmedAt = (contactId: string, email: string) => db.prepare(`SELECT 1 FROM contact_email_addresses a WHERE a.contact_id=? AND a.email=? AND a.channel_status='subscribed'
    AND EXISTS(SELECT 1 FROM consent_evidence e WHERE e.contact_id=a.contact_id AND e.channel='email' AND e.destination=a.email AND e.confirmed_at IS NOT NULL)`)
    .bind(contactId, email).first();

  async function request(input: { from: string; to: string; writtenFrom?: string; agent: string; offer: ReaderOffer; canMail: boolean }): Promise<{ outcome: MoveOutcome; contactId?: string; reason?: string }> {
    const from = canonicalEmail(input.from), to = canonicalEmail(input.to), written = input.writtenFrom && canonicalEmail(input.writtenFrom);
    if (!from || !to) throw new Error('A move needs both addresses.');
    if (from === to) return { outcome: 'same_address' };
    await repository.claimPortableRestrictions(tools.dependencies().contactHashSalt, [from, to]);
    const [contact, other] = await Promise.all([repository.findContactByEmail(from), repository.findContactByEmail(to)]);
    if (!contact) return { outcome: 'not_on_list' };
    const contactId = contact.id, distinct = other && other.id !== contactId;
    if (contact.mergeLock || other?.mergeLock) return { outcome: 'busy', contactId };
    const previous = await db.prepare(`SELECT * FROM reader_address_changes WHERE contact_id=? AND from_email=? AND to_email=? ORDER BY requested_at DESC,id DESC LIMIT 1`)
      .bind(contactId, from, to).first<AddressChange>();
    if (previous?.state === 'done' && contact.email === to) return { outcome: 'already_moved', contactId };
    const [old, next] = await Promise.all([restrictions(from), restrictions(to)]);
    const stop = old.find(row => row.kind === 'stop'), id = `move_${ulid()}`;
    if (stop && !distinct) {
      if (!next.some(row => row.kind === 'stop')) await carryStop(from, to, stop.at, id);
      return { outcome: 'stop_kept', contactId };
    }
    if (old.some(row => row.kind === 'block') || (!old.length && contact.emailStatus === 'suppressed')) return { outcome: 'blocked', contactId };
    if (next.some(row => row.kind === 'stop')) return { outcome: 'new_address_said_stop', contactId };
    if (next.length) return { outcome: 'new_address_blocked', contactId };
    if (previous?.state === 'refused') return { outcome: 'refused_by_owner', contactId };
    const ready = !distinct && await confirmedAt(contactId, to);
    const reason = distinct ? 'both-on-list' : written === from || (ready && written === to) ? 'written-from-old-address' : 'old-address-not-proven';
    const needsOwner = reason !== 'written-from-old-address';
    if (previous?.state === 'confirm') {
      const state = await confirmationState(previous);
      if (state) return { outcome: state, contactId };
    }
    if (previous?.state === 'owner' && needsOwner) return { outcome: 'waiting_for_owner', contactId, reason: previous.reason };
    if (!needsOwner && !ready && !input.canMail) return { outcome: 'confirm_on_form', contactId };
    const now = Date.now(), change: AddressChange = { id, contact_id: contactId, from_email: from, to_email: to, state: needsOwner ? 'owner' : 'confirm', reason,
      evidence_id: null, requested_by: input.agent, decided_by: null, requested_at: now, updated_at: now };
    await db.batch([
      // The latest request is the reader's wish. An earlier link must not move them later.
      db.prepare("UPDATE reader_address_changes SET state='ended',updated_at=? WHERE contact_id=? AND state IN ('owner','confirm')").bind(now, contactId),
      db.prepare(`INSERT INTO reader_address_changes(id,contact_id,from_email,to_email,state,reason,evidence_id,requested_by,decided_by,requested_at,updated_at)
        VALUES(?,?,?,?,?,?,NULL,?,NULL,?,?)`).bind(id, contactId, from, to, change.state, reason, input.agent, now, now),
    ]);
    if (needsOwner) return { outcome: 'waiting_for_owner', contactId, reason };
    if (ready) { await finish(change); return { outcome: 'moved', contactId }; }
    return { outcome: await start(change, input.offer), contactId };
  }

  /** The owner's answer on the contact page. A yes replaces the proof from the old address, never the new inbox's own. */
  async function decide(id: string, allow: boolean, operator: string, offer: ReaderOffer, canMail: boolean): Promise<{ outcome: MoveOutcome; contactId: string } | undefined> {
    const change = await read(id);
    if (!change || change.state !== 'owner') return undefined;
    const record = (action: string) => recordActivity(db, { key: `${id}:${action}`, action, entityType: 'contact', entityId: change.contact_id, actorId: operator, detail: { reason: change.reason } });
    if (!allow) {
      await settle(change, 'refused', operator);
      await record('contact.address-change-refused');
      return { outcome: 'refused_by_owner', contactId: change.contact_id };
    }
    const contactId = change.contact_id, other = await repository.findContactByEmail(change.to_email);
    const rows = [...await restrictions(change.from_email), ...await restrictions(change.to_email)];
    if (rows.some(row => row.kind === 'block')) return { outcome: 'blocked', contactId };
    await record('contact.address-change-allowed');
    if (other && other.id !== contactId) await tools.merge(contactId, other.id, operator);
    const stop = rows.find(row => row.kind === 'stop');
    if (stop) {
      // Whichever address said stop, the person did. The merge already ended mail to both.
      await carryStop(change.from_email, change.to_email, stop.at, id);
      await settle(change, 'ended', operator);
      return { outcome: 'stop_kept', contactId };
    }
    if (await confirmedAt(contactId, change.to_email)) {
      await finish(change, operator);
      return { outcome: 'moved', contactId };
    }
    if (!canMail) return { outcome: 'confirm_on_form', contactId };
    await db.prepare('UPDATE reader_address_changes SET decided_by=? WHERE id=?').bind(operator, id).run();
    return { outcome: await start(change, offer), contactId };
  }

  /** Whether this confirmation may still move the reader. */
  async function openFor(evidence: Evidence, confirmation: Confirmation) {
    const change = await forEvidence(evidence.id);
    if (!change || change.state !== 'confirm' || change.contact_id !== confirmation.contactId) return undefined;
    const [owner, contact, old, next] = await Promise.all([repository.findContactByEmail(change.to_email), repository.getContact(change.contact_id),
      restrictions(change.from_email), restrictions(change.to_email)]);
    if (!contact || contact.mergeLock || (owner && owner.id !== contact.id) || next.length || old.some(row => row.kind === 'block')) return undefined;
    return { change, stop: old.find(row => row.kind === 'stop') };
  }

  async function confirm(evidence: Evidence, confirmation: Confirmation, now: Date, ip?: string) {
    const found = await openFor(evidence, confirmation);
    if (!found) return undefined;
    const { change, stop } = found;
    if (stop) {
      await carryStop(change.from_email, change.to_email, stop.at, change.id);
      await settle(change, 'ended');
      return undefined;
    }
    await db.batch([
      db.prepare(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
        SELECT ?,id,?,'pending',?,?,? FROM contacts WHERE id=? AND merge_lock IS NULL ON CONFLICT(email) DO NOTHING`)
        .bind(`${change.id}_email`, change.to_email, now.getTime(), now.getTime(), now.getTime(), change.contact_id),
      // Mail failed at the old address only. The click proves the new one works.
      db.prepare("UPDATE contacts SET email_status='non-subscribed',updated_at=? WHERE id=? AND email_status='suppressed'").bind(now.getTime(), change.contact_id),
    ]);
    const contact = await repository.confirmConsentAtomic(confirmation, evidence, await tools.hash(change.to_email), now, ip);
    if (!contact) {
      await db.prepare("DELETE FROM contact_email_addresses WHERE id=? AND channel_status='pending'").bind(`${change.id}_email`).run();
      return undefined;
    }
    await finish(change);
    return await repository.getContact(contact.id) ?? contact;
  }

  return {
    request, decide, confirm,
    async preview(evidence: Evidence, confirmation: Confirmation) {
      const found = await openFor(evidence, confirmation);
      return Boolean(found && !found.stop);
    },
    /** A confirmation that never left gets a new link, once, through the same claim. */
    async resume(evidence: Evidence, confirmation: Confirmation | undefined, now: Date) {
      const change = await forEvidence(evidence.id);
      if (!change || change.state !== 'confirm') return undefined;
      const expiresAt = confirmation?.expiresAt ?? new Date(now.getTime() + lifetimeMs);
      const sent = await dispatch(change, evidence, async (id, tokenDigest) => {
        if (confirmation) return repository.replaceUnsentConfirmationLink(id, tokenDigest, now);
        await repository.createConfirmation({ id, consentEvidenceId: evidence.id, contactId: change.contact_id, channel: 'email', tokenDigest,
          sentAt: now, expiresAt, confirmedAt: null, createdAt: now, updatedAt: now });
        return true;
      }, expiresAt);
      return sent ? { expiresAt } : undefined;
    },
    /** Finishes a move whose click was recorded before the Worker stopped, and closes links that ran out. */
    async maintain() {
      const { results } = await db.prepare(`SELECT r.* FROM reader_address_changes r JOIN consent_evidence e ON e.id=r.evidence_id
        WHERE r.state='confirm' AND e.confirmed_at IS NOT NULL LIMIT 20`).all<AddressChange>();
      for (const change of results) await finish(change);
      await db.prepare(`UPDATE reader_address_changes SET state='ended',updated_at=?1 WHERE state='confirm' AND EXISTS(
        SELECT 1 FROM consent_confirmations p WHERE p.consent_evidence_id=reader_address_changes.evidence_id AND p.confirmed_at IS NULL AND p.expires_at<=?1)`).bind(Date.now()).run();
    },
    /** Whether somebody confirmed this address already, so a move needs no further mail to it. */
    async confirmed(email: string) {
      const contact = await repository.findContactByEmail(email);
      return Boolean(contact && await confirmedAt(contact.id, email));
    },
    /** The latest request about this person, for the owner's page and the agent's answer. */
    async latest(contactId: string) {
      const change = await db.prepare('SELECT * FROM reader_address_changes WHERE contact_id=? ORDER BY requested_at DESC,id DESC LIMIT 1').bind(contactId).first<AddressChange>();
      return change && { ...change, confirmation: change.state === 'confirm' ? await confirmationState(change) : undefined };
    },
  };
}
