import { z } from 'zod';

let disposableDomains: Promise<Set<string>> | undefined;
const referralCodeSchema = z.string().regex(/^r_[0-9a-f]{32}$/);

// Include subdomains of listed disposable services without matching lookalike domains.
async function hasDisposableDomain(email: string) {
  // Ordinary signups do not need the disposable-domain catalogue.
  disposableDomains ??= import('disposable-email-domains/index.json', { with: { type: 'json' } })
    .then(({default: domains}) => new Set(domains));
  const disposable = await disposableDomains;
  const labels = email.slice(email.lastIndexOf('@') + 1).toLowerCase().split('.');
  return labels.some((_, index) => disposable.has(labels.slice(index).join('.')));
}

export async function signupReferral(db: D1Database, candidate: unknown, email: string) {
  const code = referralCodeSchema.safeParse(candidate);
  if (!code.success || await hasDisposableDomain(email)) return undefined;
  const link = await db.prepare(`SELECT l.code FROM subscriber_referral_links l JOIN contacts c ON c.id = l.contact_id
    WHERE l.code = ? AND c.email_status = 'subscribed' AND c.merge_lock IS NULL
      AND c.email IS NOT ? AND NOT EXISTS (SELECT 1 FROM contact_email_addresses a WHERE a.contact_id = c.id AND a.email = ?)`)
    .bind(code.data, email, email).first<{code: string}>();
  return link?.code;
}
