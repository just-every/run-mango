import {sha256} from '@/core/shared/ids';
import {mailbox} from './identity';
import type { Platform } from '@/core/shared/platform';

// URL's IPv6 parser canonicalizes valid alternate forms; explicit character and
// IPv4 checks prevent URL syntax, zones, abbreviated IPv4 and hostnames entering keys.
export function signupNetwork(ip: string): string | undefined {
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    const bytes = ip.split('.');
    if (bytes.some(part => Number(part) > 255 || String(Number(part)) !== part)) return undefined;
    return bytes.join('.');
  }
  if (!/^[a-fA-F0-9:.]+$/.test(ip) || !ip.includes(':')) return undefined;
  let canonical: string;
  try { canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1); } catch { return undefined; }
  const [left, right] = canonical.split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const parts = canonical.includes('::') ? [...start, ...Array(8 - start.length - end.length).fill('0'), ...end] : start;
  if (parts.length !== 8) return undefined;
  const words = parts.map(part => parseInt(part, 16));
  if (words.slice(0,5).every(word=>word===0) && words[5]===0xffff) return [words[6]>>8,words[6]&255,words[7]>>8,words[7]&255].join('.');
  return `${words.slice(0,4).map(word=>word.toString(16)).join(':')}::/64`;
}

/** The /48 around an IPv6 network, hashed like the network itself. One customer often holds all 65,536 networks in it. */
export async function networkBlockKey(salt: string, network: string) {
  return network.endsWith('::/64') ? sha256(`${salt}:signup:${network.split(':').slice(0,3).join(':')}::/48`) : undefined;
}

/** The key of a mailbox's three confirmations a day. An address with a +tag shares the one of its plain address. */
export const dailyConfirmationKey = async (salt: string, email: string) => `signup-email:${await sha256(`${salt}:signup-email:${mailbox(email)}`)}`;

const reservationTimeSql = "CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)";

// Both variants share the monotonic atomic counter. Public requests use the
// database-clock variant so awaited input or challenge work cannot freeze a window.
function allowanceSql(windowSql: string) {
  return `INSERT INTO oa_limits(key,window,count) VALUES(?,${windowSql},1)
    ON CONFLICT(key) DO UPDATE SET window=excluded.window,
      count=CASE WHEN oa_limits.window=excluded.window THEN oa_limits.count+1 ELSE 1 END
    WHERE oa_limits.window<excluded.window OR (oa_limits.window=excluded.window AND oa_limits.count<?)
    RETURNING count, window, ${reservationTimeSql} AS reservedAt`;
}

export async function takeSignupAllowance(db: D1Database, key: string, window: number, limit: number) {
  return Boolean(await db.prepare(allowanceSql('?')).bind(key, window, limit).first());
}

export async function reserveSignupAllowance(db: D1Database, key: string, period: 'minute' | 'hour' | 'day', limit: number) {
  const seconds = period === 'minute' ? 60 : period === 'hour' ? 3600 : 86400;
  // SQLite guarantees every 'now' in one step has the same value, including RETURNING.
  return db.prepare(allowanceSql(`CAST(strftime('%s','now') AS INTEGER)/${seconds}`))
    .bind(key, limit).first<{count: number; window: number; reservedAt: number}>();
}

/** Per-visitor counters whose window has passed. Without this they stay for every address that ever asked. */
export async function clearPassedAllowances(db: D1Database) {
  const passed: [string, number][] = [['signup-landing-read:', 60], ['open:', 60], ['signup-block-minute:', 60], ['signup-block:', 3600], ['signup:', 3600], ['signup-refused:', 3600],
    ['signup-kiosk:', 3600], ['signup-paid:', 3600], ['signup-seen:', 3600], ['signup-email:', 86400], ['signup-sms:', 86400]];
  // These two are kept by the second: a used challenge until its token has expired, a refusal for the last hour's count.
  const bySecond: [string, number][] = [['signup-challenge:', 300], ['signup-refusal-alert:', 3600]];
  // One window is kept behind the current one: a request in flight may still return what it reserved there.
  await db.batch([...passed.map(([prefix, seconds]) => db.prepare(`DELETE FROM oa_limits WHERE key GLOB ?
    AND window<CAST(strftime('%s','now') AS INTEGER)/${seconds}-1`).bind(`${prefix}*`)),
  ...bySecond.map(([prefix, seconds]) => db.prepare(`DELETE FROM oa_limits WHERE key GLOB ?
    AND window<CAST(strftime('%s','now') AS INTEGER)-${seconds}`).bind(`${prefix}*`))]);
}

export async function verifySignupChallenge(platform: Platform, token: unknown, ip: string, db?:D1Database) {
  const config = platform.config.signupTurnstile;
  if (!config) return true;
  if (!config.siteKey || !config.secretKey || typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    if(db){
      const key=`signup-challenge:${await sha256(token)}`;
      const claimed=await db.prepare("INSERT INTO oa_limits(key,window,count) VALUES(?,CAST(strftime('%s','now') AS INTEGER),1) ON CONFLICT(key) DO NOTHING RETURNING key").bind(key).first();
      if(!claimed)return false;
    }
    // @ts-expect-error Base's portable fetch policy is runtime ESM.
    const { fetchDemoRead } = await import('@/vendor/base/demo/effects.mjs');
    const response = await fetchDemoRead('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: {'Content-Type':'application/x-www-form-urlencoded'},
      body: new URLSearchParams({secret:config.secretKey,response:token,remoteip:ip}).toString(),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const result: unknown = await response.json();
    if (!result || typeof result !== 'object' || !('success' in result) || result.success !== true) return false;
    // Demo config uses Cloudflare's published test keys, whose answer names example.com and no action.
    if (platform.config.demo && 'metadata' in result && (result.metadata as {result_with_testing_key?: unknown} | null)?.result_with_testing_key === true) return true;
    if(db){
      const at='challenge_ts' in result&&typeof result.challenge_ts==='string'?Date.parse(result.challenge_ts):NaN;
      const now=(await db.prepare("SELECT CAST(strftime('%s','now') AS INTEGER)*1000 AS now").first<{now:number}>())!.now;
      if(!Number.isFinite(at)||at>now+1000||now-at>300000)return false;
    }
    return Boolean('action' in result && result.action === 'newsletter-signup'
      && 'hostname' in result && result.hostname === platform.config.publicBaseUrl.hostname);
  } catch { return false; }
}

/** mail.sender's MAIL_SUBSCRIBE_SITE_KEY: present only for a Business tool's relay key, whose visitors are confirmed through
 * RER's relay subscriber route with a token from the relay's own Turnstile widget (action `subscribe`). */
export function relaySubscribeSiteKey(platform: Platform) {
  return platform.config.authMail?.subscribeSiteKey;
}

/** What the relay needs to check this visitor. Mango never verifies the token itself, because a token verifies once:
 * undefined when the relay is not used, null when it is and the form sent no usable token. */
export function relayVisitor(platform: Platform, token: unknown, ip: string) {
  if (!relaySubscribeSiteKey(platform)) return undefined;
  return typeof token === 'string' && token && token.length <= 2048 ? { turnstileToken: token, remoteIp: ip } : null;
}

/** The relay's one spelling (platform README "Subscribers"): a plain dot-atom local part, no +tag, `%` route, quote,
 * comment or address literal. */
export function relayPlainAddress(email: string) {
  return /^[a-z0-9!#$&'*/=?^_`{|}~-]+(?:\.[a-z0-9!#$&'*/=?^_`{|}~-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email);
}
