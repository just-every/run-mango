import { z } from 'zod';
import {effectiveRole} from '@/core/features/auth/product-roles';
import { ulid } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from '@/core/features/settings/sender-authority';
export const embedOrigin = z.string().max(300).refine(value => {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && url.origin === value && !value.includes('*'); }
  catch { return false; }
}, 'Use an exact HTTP or HTTPS origin without a path, wildcard or credentials.');
export const frequencyWords = z.string().trim().min(3, 'Describe how often subscribers will receive the newsletter.').max(200, 'Use at most 200 characters.').refine(value => !/[<>\u0000-\u001f\u007f]/u.test(value), 'Use plain text without markup or control characters.');
/** What the form says until someone chooses. */
export const defaultFrequency = 'Occasional newsletters';
export const maxEmbedOrigins = 30;
export const signupSettingsSchema = z.object({
  frequencyDisclosure: frequencyWords,
  embedOrigins: z.array(embedOrigin).max(maxEmbedOrigins).default([]),
  challengeEnabled: z.boolean().default(true),
  kioskEnabled: z.boolean().default(false),
  kioskDeviceLabel: z.string().trim().max(100).refine(value=>!/[<>\u0000-\u001f\u007f]/u.test(value),'Use a plain-text device label.').default(''),
  popupDismissDays: z.number().int().min(1).max(365).nullable().optional(),
  popupChallengeEnabled: z.boolean().optional(),
}).strict().refine(value=>!value.kioskEnabled||value.kioskDeviceLabel.length>0,{path:['kioskDeviceLabel'],message:'Name the shared device or event.'});
export async function loadSignupSettings(platform: Pick<Platform, 'database'>) {
  const saved = await platform.database.$client.prepare(`SELECT frequency_disclosure AS frequencyDisclosure,
    embed_origins AS embedOrigins, kiosk_enabled AS kioskEnabled, kiosk_device_label AS kioskDeviceLabel,
    challenge_enabled AS challengeEnabled, popup_dismiss_days AS popupDismissDays,
    popup_challenge_enabled AS popupChallengeEnabled
    FROM signup_settings WHERE id='newsletter'`).first<{frequencyDisclosure:string;embedOrigins:string;kioskEnabled:number;kioskDeviceLabel:string;challengeEnabled:number;popupDismissDays:number|null;popupChallengeEnabled:number}>();
  if (!saved) return {frequencyDisclosure:defaultFrequency,embedOrigins:[] as string[],kioskEnabled:false,kioskDeviceLabel:'',challengeEnabled:true,popupDismissDays:null,popupChallengeEnabled:true};
  const popupChallengeEnabled = Boolean(saved.popupChallengeEnabled);
  return {...signupSettingsSchema.parse({...saved,challengeEnabled:Boolean(saved.challengeEnabled),kioskEnabled:Boolean(saved.kioskEnabled),embedOrigins:JSON.parse(saved.embedOrigins),popupChallengeEnabled}),popupChallengeEnabled};
}
export async function saveSignupSettings(platform: Platform, value: unknown, operatorId: string, request: Request) {
  const settings = signupSettingsSchema.parse(value);
  if(settings.kioskEnabled&&!settings.challengeEnabled)throw new Error('kiosk_challenge_required');
  const authority = await senderWriteAuthority(platform, request, operatorId), now = Date.now();
  const {challengeEnabled, popupChallengeEnabled} = settings;
  const popupChallenge = popupChallengeEnabled === undefined ? null : Number(popupChallengeEnabled);
  const challengeValues = [Number(challengeEnabled), popupChallenge, popupChallenge];
  const db=platform.database.$client, id=ulid(now), settingsChange=ulid(now+1), origins=[...new Set(settings.embedOrigins)];
  const guard=[authority.sessionId,authority.operatorId,authority.version,now];
  const challengeChange=ulid(now+2);
  const changePopup = Number(settings.popupDismissDays !== undefined);
  const popupDays = settings.popupDismissDays ?? null;
  const challengeGuard=`EXISTS(SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id LEFT JOIN operator_product_roles r ON r.operator_id=n.id WHERE n.id=? AND n.status='active' AND ${effectiveRole} IN ('owner','admin'))`;
  const challengesMatch = `(COALESCE((SELECT challenge_enabled FROM signup_settings WHERE id='newsletter'),1)=?
    AND (? IS NULL OR COALESCE((SELECT popup_challenge_enabled FROM signup_settings WHERE id='newsletter'),1)=?))`;
  const result = await db.batch<{popupDismissDays:number|null;popupChallengeEnabled:number}>([
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'signup-form','newsletter','signup.challenge.changed','operator',?,?,?,? WHERE ${senderWriteGuard} AND ${challengeGuard}
      AND NOT ${challengesMatch}`)
      .bind(challengeChange,challengeChange,operatorId,JSON.stringify({challengeEnabled,popupChallengeEnabled}),now,now,...guard,operatorId,...challengeValues),
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'signup-form','newsletter','signup.kiosk.changed','operator',?,?,?,? WHERE ${senderWriteGuard}
      AND (${challengesMatch} OR EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?))
      AND (COALESCE((SELECT kiosk_enabled FROM signup_settings WHERE id='newsletter'),0)<>?
        OR COALESCE((SELECT kiosk_device_label FROM signup_settings WHERE id='newsletter'),'')<>?)`)
      .bind(id,id,operatorId,JSON.stringify({kioskEnabled:settings.kioskEnabled,deviceLabel:settings.kioskDeviceLabel}),now,now,...guard,...challengeValues,challengeChange,Number(settings.kioskEnabled),settings.kioskDeviceLabel),
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'signup-form','newsletter','signup.settings.changed','operator',?,?,?,? WHERE ${senderWriteGuard}
      AND (${challengesMatch} OR EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?))
      AND (COALESCE((SELECT frequency_disclosure FROM signup_settings WHERE id='newsletter'),'Occasional newsletters')<>?
        OR COALESCE((SELECT embed_origins FROM signup_settings WHERE id='newsletter'),'[]')<>?
        OR (? AND (SELECT popup_dismiss_days FROM signup_settings WHERE id='newsletter') IS NOT ?))`)
      .bind(settingsChange,settingsChange,operatorId,JSON.stringify({frequencyDisclosure:settings.frequencyDisclosure,embedOrigins:origins,popupDismissDays:settings.popupDismissDays}),now,now,...guard,...challengeValues,challengeChange,settings.frequencyDisclosure,JSON.stringify(origins),changePopup,popupDays),
    db.prepare(`INSERT INTO signup_settings(id,frequency_disclosure,embed_origins,kiosk_enabled,kiosk_device_label,challenge_enabled,popup_dismiss_days,popup_challenge_enabled,updated_by,updated_at)
      SELECT 'newsletter',?,?,?,?,?,?,?,?,? WHERE (${senderWriteGuard}) AND (${challengesMatch} OR EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?))
      ON CONFLICT(id) DO UPDATE SET frequency_disclosure=excluded.frequency_disclosure,embed_origins=excluded.embed_origins,
        kiosk_enabled=excluded.kiosk_enabled,kiosk_device_label=excluded.kiosk_device_label,challenge_enabled=excluded.challenge_enabled,
        popup_dismiss_days=CASE WHEN ? THEN excluded.popup_dismiss_days ELSE signup_settings.popup_dismiss_days END,
        popup_challenge_enabled=COALESCE(?,signup_settings.popup_challenge_enabled),
        updated_by=excluded.updated_by,updated_at=excluded.updated_at
      RETURNING popup_dismiss_days AS popupDismissDays,popup_challenge_enabled AS popupChallengeEnabled`)
      .bind(settings.frequencyDisclosure,JSON.stringify(origins),Number(settings.kioskEnabled),settings.kioskDeviceLabel,Number(challengeEnabled),popupDays,popupChallenge??1,operatorId,now,...guard,...challengeValues,challengeChange,changePopup,popupChallenge),
  ]);
  const saved = result[3].results[0];
  if (!saved) throw new SenderAuthorityChanged();
  return {...settings,...saved,popupChallengeEnabled:Boolean(saved.popupChallengeEnabled)};
}

export type SignupSettings = Awaited<ReturnType<typeof loadSignupSettings>>;

/** Save only the allowed sites and the frequency for an agent. False when either changed since `before` was read.
 * `commit` runs the statements as one guarded batch; the first is the setting itself. */
export async function changeSignupForm(db: D1Database, before: SignupSettings, next: Pick<SignupSettings, 'embedOrigins' | 'frequencyDisclosure'>,
  agentId: string, commit: (statements: D1PreparedStatement[]) => Promise<D1Result[]>) {
  const now = Date.now(), id = ulid(now);
  const { embedOrigins, frequencyDisclosure } = next;
  const previous = { frequencyDisclosure: before.frequencyDisclosure, embedOrigins: before.embedOrigins };
  const [saved] = await commit([
    db.prepare(`INSERT INTO signup_settings(id,frequency_disclosure,embed_origins,updated_by,updated_at)
      SELECT 'newsletter',?,?,?,? WHERE COALESCE((SELECT frequency_disclosure FROM signup_settings WHERE id='newsletter'),?)=?
        AND COALESCE((SELECT embed_origins FROM signup_settings WHERE id='newsletter'),'[]')=?
      ON CONFLICT(id) DO UPDATE SET frequency_disclosure=excluded.frequency_disclosure,embed_origins=excluded.embed_origins,
        updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
      .bind(frequencyDisclosure, JSON.stringify(embedOrigins), agentId, now, defaultFrequency, before.frequencyDisclosure, JSON.stringify(before.embedOrigins)),
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'signup-form','newsletter','signup.settings.changed','agent',?,?,?,? WHERE changes()=1`)
      .bind(id, id, agentId, JSON.stringify({ frequencyDisclosure, embedOrigins, previous }), now, now),
  ]);
  return saved.meta.changes === 1;
}

export function popupAllowed(settings: SignupSettings, siteOrigin: string) {
  return settings.popupDismissDays != null && settings.embedOrigins.includes(siteOrigin);
}

/** The hosted form's address and the code that puts it on another website.
 * At 960 pixels the whole form fits a frame 320 pixels wide, bot check and two-line headline included. */
export function signupEmbed(settings: SignupSettings, origin: string | URL) {
  const url = new URL('/subscribe', origin).toString();
  return {
    url,
    embed: `<iframe src="${url}" title="Subscribe to the newsletter" width="100%" height="960" style="border:0"></iframe>`,
    popupEmbed: settings.popupDismissDays != null && settings.embedOrigins.length
      ? `<script async src="${new URL('/subscribe/popup.js', origin)}" crossorigin="anonymous" referrerpolicy="no-referrer"></script>`
      : null,
  };
}
