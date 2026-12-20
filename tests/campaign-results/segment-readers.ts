import { expect } from '@playwright/test'
import { sender } from '../go-live/harness'

// Existing local newsletter and property facts only. No signup, confirmation
// message, diagnostic mail or delivery is needed for this fixture.
export async function segmentReaders(site) {
  const { api } = site
  await api('/api/settings/sender', 'PUT', sender)
  for (const key of ['market', 'hold']) {
    await api('/api/settings/properties', 'POST', { key, label: key, type: 'boolean', options: [] })
  }
  const db = await site.database('DB')
  const at = Date.now() - 60000
  const change = (n: number, market: boolean) => api('/api/contacts/segment-reader-' + n + '/properties', 'PUT',
    { fields: { market, hold: n === 7 } })
  for (let n = 1; n <= 10; n++) {
    const id = 'segment-reader-' + n, email = id + '@example.test'
    const status = n === 6 ? 'pending' : n === 9 ? 'suppressed' : 'subscribed'
    await db.prepare(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at)
      VALUES(?,?,'Synthetic reader',?,'non-subscribed',?,?,?)`).bind(id, email, status, at, at, at).run()
    await db.prepare(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?)`).bind(id, id, email, status, at, at, at).run()
    if (n !== 5) await db.prepare(`INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,
      frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,
      occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
      VALUES(?,?,'email',?,?,?,'Weekly','AU','csv-import','Synthetic fixture','Weekly news','v1',?,1,?,?,?)`)
      .bind(id, id, email, sender.displayName, n === 10 ? 'other' : 'newsletter', at, n === 6 ? null : at, at, at).run()
    if (n === 8) {
      await db.prepare("INSERT INTO subscriber_preferences(contact_id,revision,updated_at) VALUES(?,'optout',?)").bind(id, at).run()
      await db.prepare("INSERT INTO subscriber_topic_opt_outs(contact_id,sender,topic,occurred_at) VALUES(?,?,'newsletter',?)")
        .bind(id, sender.displayName, at).run()
    }
    await change(n, n !== 3 && n !== 4)
  }
  return change
}

// Complete only the synthetic sender fixture. Actual lease and approval checks
// inspect the configured provider and DNS at the loopback edge on every review.
export async function observedSender(db) {
  const now = Date.now()
  const observation = JSON.stringify({ reason: 'owner-confirmed', authentication: { spf: true, dkim: true, dmarc: true, aligned: true } })
  const result = await db.prepare(`INSERT INTO sender_verification_observations
    (id,challenge_id,receipt_key,receipt_digest,binding_digest,configuration_digest,result_json,observed_at,expires_at,created_at)
    SELECT 'synthetic','synthetic','synthetic','synthetic',binding_digest,configuration_digest,?,?,?,?
    FROM sender_verification_state WHERE configuration_digest IS NOT NULL`).bind(observation, now, now + 86400000, now).run()
  expect(result.meta.changes).toBe(1)
  await db.prepare("UPDATE sender_verification_state SET observation_id='synthetic',generation=generation+1").run()
}
