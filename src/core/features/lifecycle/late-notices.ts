import { activeProductOperators, eligibleCampaignReviewer } from '@/core/features/auth/campaign-approval-policy';
import { escapeHtml } from '@/core/features/campaigns/email-html-policy';
import { createBaseMailSender } from '@/core/platform/adapters/base-mail';
import type { Platform } from '@/core/shared/platform';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { lateLetters } from './late-copies';

const retry = 60_000;
/** The letters of the same run wait for these mails, so only a few go at once. The next minute takes the rest. */
const perRun = 3;

/** Tells everybody who may approve a letter, once for each send-by time it has, that not all of its copies can leave
 * before then. It goes the way sign-in mail goes, so it also works with the company's own mail service. An unclear
 * answer from that service is never sent again. */
export async function tellLateLetters(platform: Platform) {
  const { config, database } = platform, db = database.$client;
  if (config.local || config.demo || config.mailOff || !(config.authMail ?? config.mailProvider)) return;
  let left = perRun;
  for (const letter of await lateLetters(platform)) {
    if (!left) return;
    // Readers in an early time zone can be past help while the later ones still wait. That mail must not use up the one that asks for more time.
    const now = Date.now(), asks = `send-by-notice:${letter.stepId}:${letter.deadline}`, key = letter.later ? asks : `${asks}:passed`;
    await db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
      SELECT ?1||':'||n.id,?1||':'||n.id,'system','send-by-watch','send-by-notice','campaign-revision',?2,json_object('operatorId',n.id,'state','pending'),?3,?3
      FROM ${activeProductOperators} WHERE ${eligibleCampaignReviewer} AND NOT EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?4||':'||n.id)
      ON CONFLICT DO NOTHING`).bind(key, letter.revisionId, now, asks).run();
    const { results } = await db.prepare(`SELECT a.id,n.email FROM ${activeProductOperators} JOIN lifecycle_audit_entries a ON a.id=?1||':'||n.id
      WHERE json_extract(a.detail_json,'$.state')='pending' AND COALESCE(json_extract(a.detail_json,'$.retryAt'),0)<=?2
        AND ${eligibleCampaignReviewer}`).bind(key, now).all<{ id: string; email: string }>();
    if (!results.length) continue;
    const name = letter.name.replace(/\s+/g, ' ').trim() || 'Untitled campaign';
    const page = new URL(`/app/campaigns/${letter.campaignId}/scheduled`, config.publicBaseUrl).href;
    const next = letter.later ? 'Nothing leaves after the send-by time unless you allow a later one. You can do that here:' : 'You see who did not get it here:';
    const text = `${name}: ${letter.says}\n\n${next}\n${page}`;
    for (const { id, email } of results.slice(0, left)) {
      left--;
      const state = (value: string, retryAt?: number) => db.prepare("UPDATE lifecycle_audit_entries SET detail_json=json_set(detail_json,'$.state',?,'$.retryAt',?) WHERE id=?").bind(value, retryAt ?? null, id).run();
      const claimed = await db.prepare("UPDATE lifecycle_audit_entries SET detail_json=json_set(detail_json,'$.state','handoff-unknown') WHERE id=? AND json_extract(detail_json,'$.state')='pending' RETURNING id").bind(id).first();
      if (!claimed) continue;
      try {
        const receipt = await createBaseMailSender(config, database).send({ deliveryId: id, from: config.mailAuthFrom, to: [email], headers: {},
          // Run Edit Run takes a Business tool's mail once for each key. Other providers have no such field.
          ...((config.authMail?.provider ?? config.mailProvider) === 'rer' ? { messageKey: id } : {}),
          subject:`Not every reader can get "${name}" in time`.slice(0, 200), text,
          html: `<p>${escapeHtml(`${name}: ${letter.says}`)}</p><p>${escapeHtml(next)} <a href="${escapeHtml(page)}">${escapeHtml(page)}</a></p>` });
        // A full mail account took nothing, so the notice can still go.
        if (receipt.status === 'rate_limited') await state('pending', now + retry);
        else await state(receipt.status);
      } catch (error) {
        if (error instanceof ProviderDeferredError) await state('pending', error.retryAt.getTime());
      }
    }
  }
}
