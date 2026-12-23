// @ts-expect-error Base operator-auth internals are portable ESM without declarations.
import { configure } from '@/vendor/base/operator-auth/config.mjs';
// @ts-expect-error Base operator-auth internals are portable ESM without declarations.
import { requireOrigin } from '@/vendor/base/operator-auth/http.mjs';
// @ts-expect-error Base operator-auth internals are portable ESM without declarations.
import { validToken } from '@/vendor/base/operator-auth/crypto.mjs';
// @ts-expect-error Base operator-auth internals are portable ESM without declarations.
import { OWNER_SIGNIN_SECONDS, ownerSigninDigest } from '@/vendor/base/operator-auth/owner-signin-grant.mjs';
import { AuthError, type createOperatorAuth } from '@/vendor/base/operator-auth/index.mjs';
import { renderMessagePage } from '@/core/features/site/message-page';

async function page(status: number, content: Parameters<typeof renderMessagePage>[0]) {
  const { html, headers } = await renderMessagePage(content);
  return new Response(html, { status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    // same-origin, not no-referrer: Chrome sends Origin: null on a form POST from a no-referrer page.
    'Referrer-Policy': 'same-origin' } });
}
const invalid = () => page(404, { title: 'Link not valid', heading: 'This sign-in link is not valid',
  text: 'This link was already used or has expired. Run rer signin again for a new link.', links: [{ href: '/signin', label: 'Sign in by email' }] });

/**
 * The owner's way in without mail: the one-time link of `rer signin`. GET shows a Confirm page that names the
 * account and writes nothing (link scanners cannot spend it). Base consumes the grant on the POST: once, for the
 * active owner it names, within 15 minutes, with its audit entry and the fresh proof a sensitive change asks for.
 */
export async function ownerSignin(request: Request, db: D1Database, input: Record<string, unknown>, auth: ReturnType<typeof createOperatorAuth>) {
  const token = new URL(request.url).searchParams.get('token') ?? '';
  if (!validToken(token)) return invalid();
  if (request.method === 'POST') {
    try {
      const { cookie } = await auth.confirmOwnerSignIn!(request, { token });
      return new Response(null, { status: 303, headers: { Location: '/app', 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } });
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      if (error.code !== 'rate_limited') return invalid();
      return page(429, { title: 'Owner sign-in', heading: 'Too many attempts', text: 'Wait 15 minutes, then run rer signin for a new link.', links: [{ href: '/signin', label: 'Return to sign-in' }] });
    }
  }
  try { requireOrigin(request, configure(input)); } catch { return invalid(); }
  const now = Date.now();
  const grant = await db.prepare(`SELECT o.email FROM oa_owner_signins g JOIN oa_operators o ON o.id=g.operator_id
    WHERE g.token_hash=? AND g.consumed_at IS NULL AND g.expires_at>? AND g.expires_at<=? AND g.operator_version=o.version
      AND o.role='owner' AND o.status='active'`)
    .bind(await ownerSigninDigest(token), now, now + OWNER_SIGNIN_SECONDS * 1000).first<{ email: string }>();
  if (!grant) return invalid();
  return page(200, { title: 'Owner sign-in', heading: 'Sign in as the owner', mark: 'stamp',
    text: `This one-time link from rer signin signs in ${grant.email}.`, form: { action: `/auth/owner-signin?token=${token}`, button: 'Sign in' } });
}
