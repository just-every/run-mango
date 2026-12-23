import type { Context } from 'hono';
import { sha256 as clickDigest } from '@/core/platform/crypto';
import { sha256 } from '@/core/shared/ids';
import { messagePage } from '../message-response';
import { besidePendingErasure } from './write-fence';

// Only links whose token names one reader. A confirmation link can still belong to an address that is being deleted.
const readerLinks: [path: RegExp, digest: (token: string) => Promise<string>, contact: string][] = [
  [/^\/(?:unsubscribe(?:\/one-click)?|preferences)\/([^/]+)$/, sha256, 'SELECT contact_id FROM public_action_tokens WHERE token_digest=?1'],
  [/^\/l\/([^/]+)$/, clickDigest, 'SELECT r.contact_id FROM tracked_links t JOIN recipient_steps r ON r.id=t.recipient_step_id WHERE t.token_digest=?1'],
];
const readerPage = /^\/(?:unsubscribe|preferences|consent|l)\//;
const readMethods = new Set(['GET', 'HEAD']);

/** The reader whose own link is opened while Mango deletes somebody else. Undefined when nothing is being deleted. */
export async function readerBesideErasure(db: D1Database, path: string): Promise<string | undefined> {
  const link = readerLinks.map(([pattern, digest, contact]) => ({ token: pattern.exec(path)?.[1], digest, contact })).find(row => row.token);
  if (!link || !await db.prepare("SELECT 1 FROM audience_erasures WHERE state='pending'").first()) return;
  let token: string;
  try { token = decodeURIComponent(link.token!); } catch { return; }
  const found = await db.prepare(link.contact).bind(await link.digest(token)).first<{ contact_id: string }>();
  if (found && await db.prepare(`SELECT 1 WHERE ${besidePendingErasure}`).bind(...Array(3).fill(found.contact_id)).first()) return found.contact_id;
}

/** The public archive is only read, so a deletion need not close it. */
export const archiveRead = (method: string, path: string) =>
  readMethods.has(method) && (path === '/archive/feed.xml' || path === '/archive/data' || path.startsWith('/archive/data/'));

/** What everybody else is told while the deletion runs. A reader gets a page, a program gets a code. */
export function erasureInProgress(context: Context) {
  context.header('Retry-After', '60');
  return readerPage.test(context.req.path)
    ? messagePage(context, 503, { title: 'Try again shortly', heading: 'This page is closed for a moment', text: 'Nothing was changed. Open the link again in a few minutes.' })
    : context.json({ error: 'contact_erasure_in_progress' }, 503);
}
