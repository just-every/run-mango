import disposableDomains from 'disposable-email-domains/index.json' with { type: 'json' };
import { z } from 'zod';

const disposable = new Set(disposableDomains);
export const referralCodeSchema = z.string().regex(/^[0-9a-f]{32}$/);

// Include subdomains of listed disposable services without matching lookalike domains.
function hasDisposableDomain(email: string) {
  const labels = email.slice(email.lastIndexOf('@') + 1).toLowerCase().split('.');
  return labels.some((_, index) => disposable.has(labels.slice(index).join('.')));
}

export async function signupReferral(db: D1Database, candidate: unknown, email: string) {
  const code = referralCodeSchema.safeParse(candidate);
  if (!code.success || hasDisposableDomain(email)) return undefined;
  const link = await db.prepare(`SELECT l.code FROM subscriber_referral_links l JOIN contacts c ON c.id = l.contact_id
    WHERE l.code = ? AND c.email_status = 'subscribed' AND c.merge_lock IS NULL
      AND c.email IS NOT ? AND NOT EXISTS (SELECT 1 FROM contact_email_addresses a WHERE a.contact_id = c.id AND a.email = ?)`)
    .bind(code.data, email, email).first<{code: string}>();
  return link?.code;
}
