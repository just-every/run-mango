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

/** The mailbox behind an address: a +tag, and at Gmail a dot, still reaches the same person. It only decides referral credit. */
function mailbox(email: string) {
  const at = email.lastIndexOf('@'), domain = email.slice(at + 1).toLowerCase().replace(/^googlemail\.com$/, 'gmail.com');
  const name = email.slice(0, at).toLowerCase().replace(/(.)\+.*$/, '$1');
  return `${domain === 'gmail.com' ? name.replaceAll('.', '') : name}@${domain}`;
}

export async function signupReferral(db: D1Database, candidate: unknown, email: string) {
  const code = referralCodeSchema.safeParse(candidate);
  if (!code.success || await hasDisposableDomain(email)) return undefined;
  const {results} = await db.prepare(`SELECT l.code, c.email, a.email AS address FROM subscriber_referral_links l JOIN contacts c ON c.id = l.contact_id
    LEFT JOIN contact_email_addresses a ON a.contact_id = c.id
    WHERE l.code = ? AND c.email_status = 'subscribed' AND c.merge_lock IS NULL`)
    .bind(code.data).all<{code: string; email: string | null; address: string | null}>();
  const own = results.flatMap(row => [row.email, row.address]).some(held => held !== null && mailbox(held) === mailbox(email));
  return own ? undefined : results[0]?.code;
}
