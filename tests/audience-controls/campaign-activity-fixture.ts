import { recipient, seedCampaign } from '../campaign-results/fixtures';

export const activityPeople = ['reader', 'link-two', 'scanner', 'accepted', 'never-sent', 'link-one', 'older-only'] as const;
export const activityAddress = (person: typeof activityPeople[number]) => `activity-${person}@example.test`;
export const activityCampaign = 'activity-letter-6';

/** Historical provider and click facts for six campaigns, plus a queued draft. */
export async function seedCampaignActivity(db: D1Database) {
  const now = Date.now(), day = 86_400_000;
  const contacts = (await db.prepare("SELECT id,email FROM contacts WHERE email LIKE 'activity-%@example.test'").all<{id: string; email: string}>()).results;
  const people = new Map(contacts.map(contact => [contact.email, contact.id]));
  for (let number = 1; number <= 6; number++) {
    const campaignId = `activity-letter-${number}`;
    const sent = now - (9 - number) * day;
    const latest = campaignId === activityCampaign;
    const {revisionId} = await seedCampaign(db, campaignId, 'completed', latest ? ['email', 'email'] : ['email']);
    await db.prepare('UPDATE campaign_revisions SET name=?,tracking_enabled=1 WHERE id=?').bind(`Garden letter ${number}`, revisionId).run();
    if (latest) {
      for (const [index, label] of ['Garden notes', 'Seed catalog'].entries()) {
        await db.prepare(`INSERT INTO campaign_revision_links(id,revision_id,sequence,label,destination_url,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?)`).bind(`activity-link-${index + 1}`, revisionId, index + 1, label, `https://garden.example.test/${index + 1}`, sent, sent).run();
      }
    }
    for (const person of activityPeople) {
      if (person === 'never-sent' || (person === 'accepted' && !latest) || (person === 'older-only' && latest)) continue;
      const destination = activityAddress(person), contactId = people.get(destination)!;
      const transport = {contactId, contactIdentityKey: contactId, destination, handedOffAt: new Date(sent), providerAcceptedAt: new Date(sent)};
      const delivered = latest && ['reader', 'link-two', 'scanner'].includes(person);
      const first = await recipient(db, campaignId, 1, delivered ? 'delivered' : 'accepted', null,
        {...transport, deliveredAt: delivered ? new Date(sent + 1000) : null});
      if (delivered) await db.prepare(`INSERT INTO delivery_facts (id,identity_key,recipient_step_id,provider,provider_message_id,kind,provider_occurred_at,payload_digest,detail_json,created_at)
        VALUES (?,?,?,'sendgrid',?,'delivered',?,?,'{}',?)`)
        .bind(first, first, first, first, sent + 1000, first, sent + 1000).run();
      const clickStep = latest && person === 'link-two' ? await recipient(db, campaignId, 2, 'accepted', null, transport) : first;
      const link = latest ? ({'link-one': 'activity-link-1', 'link-two': 'activity-link-2', scanner: 'activity-link-2'} as Record<string,string>)[person] : undefined;
      if (link || (number === 1 && person === 'reader')) {
        await db.prepare(`INSERT INTO link_click_facts (id,recipient_step_id,request_digest,occurred_at,automated,created_at,revision_link_id)
          VALUES (?,?,?,?,?,?,?)`).bind(clickStep, clickStep, clickStep, sent + 2000, Number(person === 'scanner'), sent + 2000, link ?? null).run();
      }
      if (latest && person === 'reader') await db.prepare('INSERT INTO open_estimate_facts (recipient_step_id,occurred_at) VALUES (?,?)').bind(first, sent + 2000).run();
    }
  }
  await seedCampaign(db, 'activity-queued', 'scheduled');
  await recipient(db, 'activity-queued', 1, 'queued', null, {createdAt: new Date(now)});
}
