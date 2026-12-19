import {isIP} from 'node:net';
import { contactLink } from '@/core/features/campaigns/contact-links';
import { allowedLinkHost } from '@/core/features/settings/link-hosts-validation';
import type { LinkInspection, LinkInspector } from '@/core/shared/platform';

const resolver = 'https://cloudflare-dns.com/dns-query';
const maxRedirects = 3;
const timeoutMs = 5_000;

function privateAddress(value: string) {
  const address = value.toLowerCase();
  if (address === '::1' || address.startsWith('fc') || address.startsWith('fd') || address.startsWith('fe80:')) return true;
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = parts;
  return first === 0 || first === 10 || first === 127 || first >= 224
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 198 && (second === 18 || second === 19));
}

async function addressesFor(host: string, request: typeof fetch, addressRecordsOnly = false): Promise<string[]> {
  const found = new Set<string>();
  for (const type of ['A', 'AAAA']) {
    const response = await request(`${resolver}?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { Accept: 'application/dns-json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`DNS resolver returned HTTP ${response.status}.`);
    const body = await response.json() as { Answer?: Array<{ data?: unknown; type?: number }> };
    for (const answer of body.Answer ?? []) {
      if (typeof answer.data === 'string' && (!addressRecordsOnly || answer.type === 1 || answer.type === 28)) found.add(answer.data);
    }
  }
  return [...found];
}

export function createLinkInspector(allowedHosts: string[], request: typeof fetch = fetch): LinkInspector {
  return {
    async inspect(value: string): Promise<LinkInspection> {
      if (contactLink(value)) return {ok: true, detail: 'Validated contact link; no network host.'};
      let current: URL;
      try {
        current = new URL(value);
      } catch {
        return { ok: false, detail: 'Link is not an absolute URL.' };
      }
      for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
        const via = redirect ? 'Link redirects to ' : 'Link uses ';
        if (current.protocol !== 'https:') return { ok: false, detail: `${via}the ${current.protocol} scheme; it must use HTTPS.` };
        if (!allowedLinkHost(current.hostname, allowedHosts)) return { ok: false, blockedHost: current.hostname, detail: redirect ? `Link redirects to host ${current.hostname}, which is not allowed.` : `Link host ${current.hostname} is not allowed.` };
        if (privateAddress(current.hostname)) return { ok: false, detail: `Link host ${current.hostname} is a private-network address.` };
        try {
          const addresses = await addressesFor(current.hostname, request);
          if (addresses.length === 0) return { ok: false, detail: `Link host ${current.hostname} did not resolve.` };
          if (addresses.some(privateAddress)) return { ok: false, detail: `Link host ${current.hostname} resolves to a private-network address.` };
          const response = await request(current, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('Location');
            if (!location) return { ok: false, detail: 'Link redirect has no Location header.' };
            current = new URL(location, current);
            continue;
          }
          if (!response.ok) return { ok: false, detail: `Link returned HTTP ${response.status}.` };
          return { ok: true, finalUrl: current.toString(), detail: 'Link and every redirect target are reachable and allowed.' };
        } catch {
          return { ok: false, detail: `Link host ${current.hostname} could not be resolved and checked.` };
        }
      }
      return { ok: false, detail: `Link exceeded the ${maxRedirects} redirect limit.` };
    },
  };
}

/** Import-time image read: the same DNS/private-address policy as link checks,
 * with no redirects and a bounded body. No credentials or cookies are sent. */
export async function readInspectedImage(value: string, allowedHosts: string[], limit: number, request: typeof fetch = fetch) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowedLinkHost(url.hostname, allowedHosts)) throw new Error(`Image host ${url.hostname} is not permitted: images import only over HTTPS on the default port, without credentials, from ${allowedHosts.join(', ') || 'no allowed hosts'}.`);
  if (privateAddress(url.hostname)) throw new Error('Image host is a private-network address.');
  const addresses = await addressesFor(url.hostname, request);
  if (!addresses.length) throw new Error('Image host did not resolve.');
  if (addresses.some(privateAddress)) throw new Error('Image host resolves to a private-network address.');
  const response = await request(url, {redirect:'manual', signal:AbortSignal.timeout(timeoutMs)});
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Image returned HTTP ${response.status}.`); }
  return readBoundedBody(response, limit, 'Image');
}

/** The proposal reads only one HTTPS document. The Worker uses public outbound fetch. */
export async function readStorefrontPage(url: URL, request: typeof fetch = fetch) {
  const addresses = await addressesFor(url.hostname, request, true);
  if (!addresses.length || addresses.some(address => {
    const family = isIP(address);
    // Admit only global unicast IPv6, excluding the IPv4 transition allocations.
    if (family === 6) return !/^[23][a-f0-9]{3}:/i.test(address) || /^(?:2001:0{0,4}:|2002:)/i.test(address);
    return family !== 4 || privateAddress(address) || /^(?:169\.254\.|192\.0\.0\.|192\.88\.99\.)/.test(address);
  })) throw new Error('The storefront must resolve to public addresses.');
  const response = await request(url, {
    method:'GET', redirect:'manual', credentials:'omit',
    headers:{Accept:'text/html'}, signal:AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
    await response.body?.cancel();
    throw new Error('Use the direct HTTPS address of a public HTML page.');
  }
  return new TextDecoder().decode(await readBoundedBody(response, 512 * 1024, 'Storefront page'));
}

async function readBoundedBody(response: Response, limit: number, subject: string) {
  if (Number(response.headers.get('Content-Length') ?? 0) > limit) { await response.body?.cancel(); throw new Error(subject + ' exceeds the byte limit.'); }
  const reader = response.body?.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) try { for (;;) {
    const {done,value} = await reader.read(); if (done) break;
    total += value.length;
    if (total > limit) throw new Error(subject + ' exceeds the byte limit.');
    chunks.push(value);
  } } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
  return bytes;
}
