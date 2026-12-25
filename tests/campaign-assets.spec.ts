import { createLinkInspector } from '../src/core/platform/link-inspector';
import { fixtureLinkResponse } from './go-live/fixture-links';
import { expect, test } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { portabilityRuntime } from './portability/runtime.mjs';
import { durableRows } from './portability/flows';
import { campaignAssetLifecycle } from './support/campaign-asset-lifecycle';
import { png, pngHeaderOnly } from './support/images';
import { createDatabase } from '../src/core/platform/db/client';
import { createBlobStore } from '../src/core/platform/blobs';
import { runApprovalChecks } from '../src/core/features/lifecycle/checks';
import { createLifecycleRepository } from '../src/core/features/lifecycle/repository';
import { planRecipientLocalSteps } from '../src/core/features/lifecycle/schedule';
import type { CampaignRevisionSnapshot, FrozenCandidate, LifecyclePlatform } from '../src/core/features/lifecycle/types';

const limits = JSON.parse(readFileSync('seed.json', 'utf8')).limits;
type Runtime = Awaited<ReturnType<typeof portabilityRuntime>>;
let runtime: Runtime;
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { runtime = await portabilityRuntime(); });
test.afterAll(async () => { await runtime?.close(); });

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function upload(bytes: Uint8Array, contentType: string, { cookie = runtime.cookie as string | null, origin = runtime.origin } = {}) {
  const body = new FormData();
  body.append('file', new Blob([bytes], { type: contentType }), 'upload');
  return fetch(`${runtime.origin}/api/campaign-assets`, { method: 'POST', body,
    headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
}
const assetCount = async () => (await runtime.db.prepare('SELECT count(*) AS n FROM campaign_assets').first()).n as number;

test('[CAMP-012] an uploaded image is stored once by content hash and served publicly, immutable and cookie-free', async ({ page }) => {
  const image = png(4, 3), hash = sha(image), before = await assetCount();
  const first = await upload(image, 'image/png');
  expect(first.status).toBe(201);
  const { asset } = await first.json();
  expect(asset).toMatchObject({ sha256: hash, contentType: 'image/png', bytes: image.byteLength, width: 4, height: 3, url: `${runtime.origin}/media/${hash}` });
  const repeat = await upload(image, 'image/png');
  expect(repeat.status).toBe(200);
  expect((await repeat.json()).asset.id).toBe(asset.id);
  expect(await assetCount()).toBe(before + 1);

  const served = await fetch(asset.url);
  expect(served.status).toBe(200);
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(image);
  expect(served.headers.get('content-type')).toBe('image/png');
  expect(served.headers.get('x-content-type-options')).toBe('nosniff');
  expect(served.headers.get('cache-control')).toContain('immutable');
  expect(served.headers.get('set-cookie')).toBeNull();
  expect(served.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
  await page.goto(asset.url);
  await expect.poll(() => page.locator('img').evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight })))
    .toEqual({ width: 4, height: 3 });
  const head = await fetch(asset.url, { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(head.headers.get('content-type')).toBe('image/png');
  expect(head.headers.get('content-length')).toBe(String(image.byteLength));
  expect((await head.arrayBuffer()).byteLength).toBe(0);
  // The same address with its type's extension serves the same bytes; another type's extension names nothing.
  const named = await fetch(`${asset.url}.png`);
  expect(named.status).toBe(200);
  expect(new Uint8Array(await named.arrayBuffer())).toEqual(image);
  expect((await fetch(`${asset.url}.png`, { method: 'HEAD' })).status).toBe(200);
  expect((await fetch(`${asset.url}.jpg`)).status).toBe(404);

  expect((await fetch(`${runtime.origin}/media/${sha(randomBytes(16))}`)).status).toBe(404);
  expect((await fetch(`${runtime.origin}/media/${hash.toUpperCase()}`)).status).toBe(404);
  // Complete files encoded independently with Pillow, with deliberately misleading part types.
  // Expected dimensions describe the source raster, independent of Mango's header reader.
  for (const fixture of [
    { name: 'synthetic-mango-1.jpg', contentType: 'image/jpeg', declaredType: 'image/png', width: 7, height: 5 },
    { name: 'synthetic-mango-2.gif', contentType: 'image/gif', declaredType: 'text/html', width: 9, height: 6 },
    { name: 'synthetic-mango-3.webp', contentType: 'image/webp', declaredType: 'application/octet-stream', width: 11, height: 7 },
  ]) {
    const bytes = new Uint8Array(readFileSync(new URL(`./support/campaign-asset-images/${fixture.name}`, import.meta.url)));
    const digest = sha(bytes), count = await assetCount();
    const response = await upload(bytes, fixture.declaredType);
    expect(response.status).toBe(201);
    const stored = (await response.json()).asset;
    const expected = { sha256: digest, contentType: fixture.contentType, bytes: bytes.byteLength, width: fixture.width, height: fixture.height };
    expect(stored).toMatchObject({ ...expected, url: `${runtime.origin}/media/${digest}` });
    expect(await runtime.db.prepare('SELECT sha256,content_type AS contentType,bytes,width,height FROM campaign_assets WHERE id=?').bind(stored.id).first()).toEqual(expected);
    const object = await runtime.bucket.get(`campaign-assets/${digest}`);
    expect(object!.httpMetadata!.contentType).toBe(fixture.contentType);
    expect(new Uint8Array(await object!.arrayBuffer())).toEqual(bytes);
    expect(await assetCount()).toBe(count + 1);
    const publicImage = await fetch(stored.url);
    expect(publicImage.status).toBe(200);
    expect(publicImage.headers.get('content-type')).toBe(fixture.contentType);
    expect(publicImage.headers.get('content-length')).toBe(String(bytes.byteLength));
    expect(new Uint8Array(await publicImage.arrayBuffer())).toEqual(bytes);
    // Chromium must decode the bytes actually served by the public image door.
    await page.goto(stored.url);
    await expect.poll(() => page.locator('img').evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight })))
      .toEqual({ width: fixture.width, height: fixture.height });
    // Correcting the declaration must retain the same original and immutable asset.
    const repeated = await upload(bytes, fixture.contentType);
    expect(repeated.status).toBe(200);
    expect((await repeated.json()).asset).toEqual(stored);
    expect(await assetCount()).toBe(count + 1);
    await expect(runtime.db.prepare('UPDATE campaign_assets SET width=width+1 WHERE sha256=?').bind(digest).run()).rejects.toThrow(/CAMPAIGN_ASSET_IMMUTABLE/);
  }

  // Fetching an ordinary image writes only its shared allowance, never an open or requester fact.
  const productRows = async () => JSON.parse(await durableRows(runtime.db)).filter((table: { name: string }) => table.name !== 'oa_limits');
  const prior = await productRows();
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(asset.url, { method, headers: {
      'CF-Connecting-IP': '192.0.2.156', 'X-Forwarded-For': '192.0.2.157',
      'User-Agent': 'synthetic-mango-156-requester', Cookie: 'synthetic-mango-156=private-request',
    } });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    await response.arrayBuffer();
  }
  expect(await productRows()).toEqual(prior);

  // Bytes under an approved letter can never change: the record refuses edits and deletion.
  await expect(runtime.db.prepare("UPDATE campaign_assets SET content_type='image/gif' WHERE sha256=?").bind(hash).run()).rejects.toThrow(/CAMPAIGN_ASSET_IMMUTABLE/);
  await expect(runtime.db.prepare('DELETE FROM campaign_assets WHERE sha256=?').bind(hash).run()).rejects.toThrow(/CAMPAIGN_ASSET_IMMUTABLE/);
});

test('[CAMP-012] uploads without a session, from another origin, of the wrong type, oversize or out of bounds store nothing', async () => {
  const before = await assetCount(), objects = (await runtime.bucket.list()).objects.length;
  const image = png(2, 2, 7);
  expect((await upload(image, 'image/png', { cookie: null })).status).toBe(401);
  expect((await upload(image, 'image/png', { origin: 'https://other.example.test' })).status).toBe(403);
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  expect((await upload(svg, 'image/svg+xml')).status).toBe(415);
  expect((await upload(svg, 'image/png')).status).toBe(415);
  expect((await upload(new TextEncoder().encode('<html><script>alert(1)</script></html>'), 'text/html')).status).toBe(415);
  const truncated = png(40, 40, 9);
  expect((await upload(truncated.slice(0, truncated.length - 20), 'image/png')).status).toBe(400);
  const oversize = new Uint8Array(limits.maxCampaignAssetBytes + 1);
  oversize.set(image);
  expect((await upload(oversize, 'image/png')).status).toBe(413);
  expect((await upload(pngHeaderOnly(limits.maxCampaignAssetPixelsPerSide + 1, 2), 'image/png')).status).toBe(422);
  expect((await upload(pngHeaderOnly(0, 2), 'image/png')).status).toBe(422);
  expect((await upload(new Uint8Array(), 'image/png')).status).toBe(400);
  expect(await assetCount()).toBe(before);
  expect((await runtime.bucket.list()).objects.length).toBe(objects);
});

test('[CAMP-012] an image past its per-minute allowance answers 429 without affecting other images', async () => {
  const spent = png(3, 3, 1), other = png(3, 3, 2);
  const [a, b] = [await (await upload(spent, 'image/png')).json(), await (await upload(other, 'image/png')).json()];
  // Keep the seeded counter and the request inside one database-clock minute.
  if (Date.now() % 60_000 > 55_000) await new Promise(resolve => setTimeout(resolve, 6_000));
  await runtime.db.prepare("INSERT OR REPLACE INTO oa_limits(key,window,count) VALUES(?,CAST(strftime('%s','now') AS INTEGER)/60,?)")
    .bind(`media:${a.asset.sha256}`, limits.mediaRequestsPerMinutePerAsset).run();
  expect((await fetch(a.asset.url)).status).toBe(429);
  expect((await fetch(b.asset.url)).status).toBe(200);
  for (const address of ['192.0.2.158', '192.0.2.159']) {
    const headers = { 'CF-Connecting-IP': address, 'X-Forwarded-For': address };
    const refused = await fetch(a.asset.url, { headers });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await fetch(b.asset.url, { headers })).status).toBe(200);
  }

});

test('[CAMP-012] approval verifies this deployment\'s own images in storage, never through a network inspection', async () => {
  const image = png(6, 4, 3), { asset } = await (await upload(image, 'image/png')).json();
  const publicBaseUrl = new URL('https://mango.example.test');
  const now = new Date();
  const inspected: string[] = [];
  const capabilities = { configured: true, canSendMarketing: true, effectiveDeduplication: true, effectiveReconciliation: true,
    deduplicationWindowMs: 7 * 86400000, reconciliationWindowMs: 7 * 86400000, authentication: { spf: true, dkim: true, dmarc: true, aligned: true }, detail: 'Provider edge fake' };
  const sender = { async capabilities() { return capabilities; }, async validateSender() { return { ready: true, detail: 'Provider edge fake' }; },
    async inspectSender() { return { ready: true, reason: 'authentication-observed', checkedAt: now.getTime(), expiresAt: now.getTime() + 300000,
      lease: { id: 'lease', stateId: 'state', generation: 1, bindingDigest: 'binding', configurationDigest: 'configuration', observationId: 'observation', expiresAt: now.getTime() + 300000 },
      authentication: { spf: true, dkim: true, dmarc: true, aligned: true } }; } };
  const platform = { database: createDatabase(runtime.db), blobs: createBlobStore(runtime.bucket), mailer: sender,
    config: { publicBaseUrl, allowedLinkHosts: ['shop.example.test'], unresolvedProviderOutcomeHours: 1, emailHandoffsPerMinute: 50, providerReconciliationIntervalMinutes: 1, deliverabilityReportingWindowDays: 30,
      mailSender: { displayName: 'Mango', fromEmail: 'offers@example.test', replyToEmail: 'help@example.test', physicalAddress: '5 Main Street' } },
    linkInspector: { async inspect(url: string) { inspected.push(url); return { ok: url.startsWith('https://shop.example.test/'), finalUrl: url, detail: 'Network edge fake' }; } },
  } as unknown as LifecyclePlatform;
  const repository = createLifecycleRepository(platform.database);
  const offer = 'https://shop.example.test/offer';
  async function approve(imageHash: string) {
    const src = new URL(`/media/${imageHash}`, publicBaseUrl).toString();
    const snapshot: CampaignRevisionSnapshot = {
      campaign: { id: 'campaign', state: 'draft', activeRevisionId: null, updatedAt: now },
      revision: { id: 'revision', campaignId: 'campaign', state: 'draft', version: 1, name: 'Images', audienceRule: 'Subscribed',
        inclusionRuleJson: JSON.stringify({ version: 1, operator: 'all', predicates: [{ sourceType: 'contact', field: 'emailStatus', comparator: 'eq', value: 'subscribed' }] }),
        exclusionRulesJson: '[]', sourceTypesJson: '[]', emailSubject: 'Pictures', preheader: 'A picture',
        emailBody: `<p><img src="${src}" alt="Orchard" width="600" height="400"></p><p><a href="${offer}">Read offer</a></p><p>{{physical_address}}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>`,
        emailText: `Read offer ${offer}\n{{physical_address}}\nUnsubscribe {{unsubscribe_url}}`, smsBody: '', senderName: 'Mango', fromEmail: 'offers@example.test',
        replyToEmail: 'help@example.test', smsSender: '', physicalAddress: '5 Main Street', messageCategory: 'offers', trackingEnabled: false, updatedAt: now },
      steps: [{ id: 'step', channel: 'email', sequence: 0, timezone: 'Etc/UTC', scheduledAt: now, sendByAt: new Date(now.getTime() + 86400000), whyThisTime: 'Fixture' }],
      links: [{ id: 'link', label: 'Offer', destinationUrl: offer, sequence: 0 }],
    };
    const candidates: FrozenCandidate[] = [{ contactId: 'contact', contactIdentityKey: 'contact', channels: {
      email: { destination: 'reader@example.test', consents: [{ destination: 'reader@example.test', brandOrLegalSender: 'Mango', category: 'offers', jurisdiction: 'email' }] },
    } }];
    const {schedule} = planRecipientLocalSteps(snapshot.steps, candidates, now);
    const result = await runApprovalChecks({ snapshot, platform, repository, now, candidates, recipientLocalSchedule: schedule });
    return { src, checks: new Map(result.checks.map(item => [item.kind, item])) };
  }
  const stored = await approve(asset.sha256);
  expect([...stored.checks.values()].filter(item => item.blocking)).toEqual([]);
  expect(inspected).toContain(offer);
  expect(inspected).not.toContain(stored.src);
  const unknown = await approve(sha(randomBytes(16)));
  expect(unknown.checks.get('message.links.resolved')).toMatchObject({ status: 'blocked', blocking: true });
  expect(unknown.checks.get('message.links.resolved')!.detail).toContain(unknown.src);
  expect(inspected).not.toContain(unknown.src);
});

test('[CAMP-012] original image files survive export and a changed origin and are unavailable during erasure', async () => {
  test.setTimeout(360000);
  await campaignAssetLifecycle();
});

test('[MSG-006] the go-live destination uses injected DNS and HEAD responses while link policy still blocks unsafe destinations', async () => {
  const attempted: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init), url = new URL(request.url);
    const response = fixtureLinkResponse(url, request.method);
    if (response) return response;
    attempted.push(request.url);
    throw new Error('Synthetic edge is unavailable.');
  };
  const inspector = createLinkInspector(['shop.example.test'], transport);
  expect(await inspector.inspect('https://shop.example.test/market')).toMatchObject({ok: true, finalUrl: 'https://shop.example.test/market'});
  expect(await inspector.inspect('https://unlisted.example.test/market')).toMatchObject({ok: false, blockedHost: 'unlisted.example.test'});
  expect(await inspector.inspect('http://shop.example.test/market')).toMatchObject({ok: false});
  expect(await inspector.inspect('mailto:garden@example.test')).toMatchObject({ok: true});
  expect(attempted).toEqual([]);
  // The fixture does not turn unknown hosts into successful resolutions.
  const unavailable = createLinkInspector(['other.example.test'], transport);
  expect(await unavailable.inspect('https://other.example.test/market')).toMatchObject({ok: false, detail: expect.stringContaining('could not be resolved and checked')});
  expect(attempted).toHaveLength(1);
});
