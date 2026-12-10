import { loadNewsletterFirstContent } from '@/core/features/audience/first-content';
import type { Platform } from '@/core/shared/platform';
import { postalAddressWait, senderIdentitySchema, senderProfileSchema, type SenderProfile } from './sender-validation';
import { SenderAuthorityChanged, senderWriteGuard, type SenderWriteAuthority } from './sender-authority';

type SenderPlatform = Pick<Platform, 'database' | 'config'>;

/** Environment identity initializes installations; a saved identity is authoritative. */
export async function loadSenderSettings(platform: SenderPlatform): Promise<SenderProfile> {
  const saved = await platform.database.$client.prepare(`SELECT display_name AS displayName, from_email AS fromEmail,
    reply_to_email AS replyToEmail, physical_address AS physicalAddress FROM sender_settings WHERE id = 'business'`).first<SenderProfile>();
  const {config} = platform;
  if (saved) {
    Object.assign(config.mailSender, senderProfileSchema.parse(saved));
  } else {
    const first = await loadNewsletterFirstContent(platform.database.$client);
    if (first) {
      const explicit = config.mailSenderOverrides;
      Object.assign(config.mailSender, {
        displayName: explicit?.displayName || first.senderName || config.mailSender.displayName,
        fromEmail: config.mailSender.fromEmail || config.initialOperatorEmails[0],
        replyToEmail: explicit?.replyToEmail || first.replyToEmail || config.mailSender.replyToEmail || config.initialOperatorEmails[0],
        physicalAddress: explicit?.physicalAddress || first.physicalAddress || config.mailSender.physicalAddress,
      });
    }
  }
  return platform.config.mailSender;
}

/** The desk opens once the owner has saved a sender profile, the installation came with a complete identity, or the
 * company's setup answers named one. A saved or company profile may still lack the postal address: sending waits for
 * it, nothing else does. */
export async function senderSetupComplete(platform: SenderPlatform): Promise<boolean> {
  const identity = await loadSenderSettings(platform);
  if (senderIdentitySchema.safeParse(identity).success) return true;
  const {$client: db} = platform.database;
  if (await db.prepare(`SELECT 1 AS saved FROM sender_settings WHERE id = 'business'`).first()) return true;
  return Boolean(await loadNewsletterFirstContent(db)) && senderProfileSchema.safeParse(identity).success;
}

/** Why this installation cannot send email yet, in the owner's words, or undefined when it can try. */
export async function sendingWait(platform: SenderPlatform): Promise<string | undefined> {
  if (platform.config.mailOff) return 'Email is off for this copy of Mango until it is deployed with a mail provider.';
  const identity = await loadSenderSettings(platform);
  if (senderIdentitySchema.safeParse(identity).success) return undefined;
  return senderProfileSchema.safeParse(identity).success ? postalAddressWait : 'Save your sender details in Settings first.';
}

export async function saveSenderSettings(platform: SenderPlatform, value: unknown, authority: SenderWriteAuthority) {
  const identity = senderProfileSchema.parse(value);
  const now = Date.now(), db = platform.database.$client;
  const guardValues = [authority.sessionId, authority.operatorId, authority.version, now];
  // D1 batches are atomic: no reader can observe new identity with old evidence.
  const results = await db.batch([
    db.prepare(`INSERT INTO sender_settings (id,display_name,from_email,reply_to_email,physical_address,updated_by,created_at,updated_at)
      SELECT 'business',?,?,?,?,?,?,? WHERE ${senderWriteGuard} ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,
      from_email=excluded.from_email,reply_to_email=excluded.reply_to_email,physical_address=excluded.physical_address,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at
      WHERE display_name <> excluded.display_name OR from_email <> excluded.from_email
        OR reply_to_email <> excluded.reply_to_email OR physical_address <> excluded.physical_address`)
      .bind(identity.displayName, identity.fromEmail, identity.replyToEmail, identity.physicalAddress, authority.operatorId, now, now, ...guardValues),
    db.prepare(`UPDATE sender_verification_state SET generation=generation+1,observation_id=NULL,
      revoked_at=NULL,reason='sender-settings-changed',updated_at=? WHERE changes()=1`).bind(now),
    db.prepare(`SELECT 1 AS authorized WHERE ${senderWriteGuard}`).bind(...guardValues),
  ]);
  if (!results[2].results.length) throw new SenderAuthorityChanged();
  return loadSenderSettings(platform);
}

/** Used inside the atomic provider handoff fence, after all asynchronous checks. */
export function savedSenderRevisionGuard(revisionAlias: string) {
  return `(NOT EXISTS (SELECT 1 FROM sender_settings WHERE id='business') OR EXISTS
    (SELECT 1 FROM sender_settings cfg WHERE cfg.id='business'
      AND cfg.display_name=${revisionAlias}.sender_name
      AND lower(cfg.from_email)=lower(${revisionAlias}.from_email)
      AND lower(cfg.reply_to_email)=lower(${revisionAlias}.reply_to_email)
      AND cfg.physical_address=${revisionAlias}.physical_address))`;
}
