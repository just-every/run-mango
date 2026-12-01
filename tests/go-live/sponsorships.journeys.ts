import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseCsv } from '../../src/core/features/audience/csv';
import { catalogBlockContent } from '../../src/core/features/campaigns/catalog-blocks';
import { transferClient } from '../../src/vendor/base/portability/http-client.mjs';
import { hydrated, openPage } from '../support/navigation';
import { scratchDirectory } from '../support/artifacts.mjs';
import { providerEdge } from './edge';
import { eventSigner } from './sendgrid-events';
import { chosenCatalogEdge } from './chosen-catalog-edge';
import { approve, confirmedContact, dispatch, draftCampaign, installation, json, sender, type Installation } from './harness';

const transfers = (site: Installation, cookie: string) => transferClient({
  endpoint: site.runtime.url + '/api/portability', origin: site.runtime.url, cookie,
});

async function restoreArchive(source: Installation, sourceCookie: string, target: Installation, targetCookie: string) {
  const exporter = transfers(source, sourceCookie);
  const importer = transfers(target, targetCookie);
  const { id } = await exporter.get('exports', 'POST', {});
  const path = `exports/${id}`;
  let status = await exporter.get(path);
  while (status.phase === 'building') {
    status = await exporter.get(`${path}/advance`, 'POST', { expectedPart: status.completed, maxParts: 16 });
  }
  expect(status.phase).toBe('complete');
  let targetPath = '';
  for await (const record of await exporter.download(id)) {
    if (record.kind === 'manifest') {
      const imported = await importer.get('imports', 'POST', { confirmed: true, manifest: record });
      targetPath = `imports/${imported.id}`;
    } else if (record.kind === 'part') {
      await importer.get(`${targetPath}/parts/${record.index}`, 'PUT', record);
    } else {
      await importer.get(`${targetPath}/finalize`, 'POST', { contentHash: record.contentHash, archiveHash: record.archiveHash });
    }
  }
  await exporter.get(`${path}/abort`, 'POST', {});
}

test('[PUB-004] books a newsletter sponsor and shares only that issue’s recorded human sponsor clicks', async ({ page }) => {
  const catalog = chosenCatalogEdge();
  const edge = await providerEdge({ commerce: catalog.commerce, links: catalog.links });
  const signer = eventSigner();
  let site: Installation | undefined;
  let restored: Installation | undefined;
  let restoreDirectory: string | undefined;
  try {
    const mango = site = await installation(edge, signer, { commerce: true, networkHosts: ['cdn.shopify.com'] });
    const cookie = await mango.open();
    const [cookieName, cookieValue] = cookie.split('=');
    await page.context().addCookies([{ name: cookieName, value: cookieValue, url: mango.runtime.url }]);
    await json(await mango.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
    await json(await mango.call('/api/settings/link-hosts', {
      method: 'PUT', cookie, body: { hosts: 'mango.example.test,shop.example.test,cdn.shopify.com' },
    }), 200);
    await mango.control('/_golive/sender-evidence');
    const sponsorReader = 'sponsor-reader@example.test';
    const otherReader = 'other-issue-reader@example.test';
    await confirmedContact(mango, edge, cookie, sponsorReader, 'Studio reader');
    await confirmedContact(mango, edge, cookie, otherReader, 'Second reader');
    const clock = await mango.control('/_golive/clock', { hold: true });
    const due = new Date(clock.now + 3600_000);
    const otherDue = new Date(due.getTime() + 300_000);
    const issueName = 'December studio letter';
    const sponsorName = 'Oak & Ash';
    const destinationUrl = 'https://shop.example.test/studio?from=letter&offer=wood';
    catalog.url(160, destinationUrl);
    const editorialUrl = 'https://shop.example.test/notes';
    const issue = await draftCampaign(mango, cookie, issueName, [sponsorReader], due);
    const other = await draftCampaign(mango, cookie, 'January studio letter', [otherReader], otherDue);
    const revise = (revisionId: string, body: unknown) => mango.call(`/api/campaign-revisions/${revisionId}`, { method: 'PATCH', cookie, body });
    const editorial = '<p>News from the studio.</p>';
    const overlappingBody = `<p><a href="${destinationUrl.replaceAll('&', '&amp;')}">The editorial studio link</a></p>`;
    await json(await revise(issue.revisionId, { emailBody: editorial + overlappingBody }), 200);
    await json(await revise(other.revisionId, { emailBody: overlappingBody, trackingEnabled: true }), 200);
    const slotsPath = '/api/sponsorship-slots';
    const book = (sponsor = sponsorName) => mango.call(slotsPath, {
      method: 'POST', cookie, body: { revisionId: issue.revisionId, sponsorName: sponsor, destinationUrl },
    });
    expect((await mango.call(slotsPath)).status).toBe(401);
    expect(await json(await book(), 409)).toMatchObject({ error: 'sponsor_link_conflict' });
    const product = catalogBlockContent({ version: 1, provider: 'shopify', layout: 'product', empty: 'hide',
      items: [{ productId: 'gid://shopify/Product/160', variantId: 'gid://shopify/ProductVariant/1601' }] });
    await json(await revise(issue.revisionId, { emailBody: `${editorial}<p><a href="${editorialUrl}">Read the studio notes</a></p>${product}` }), 200);

    await openPage(page, mango.runtime.url + '/app/campaigns');
    const agenda = page.getByRole('group', { name: 'Available issue slots' });
    await expect(agenda.locator('time')).toHaveCount(2);
    expect(await agenda.locator('time').evaluateAll(times => times.map(time => time.getAttribute('datetime'))))
      .toEqual([due.toISOString(), otherDue.toISOString()]);
    await agenda.getByRole('radio', { name: new RegExp(issueName) }).check();
    await page.getByLabel('Sponsor name').fill(sponsorName);
    await page.getByLabel('Sponsor link').fill(destinationUrl);
    const booking = page.waitForResponse(response => new URL(response.url()).pathname === slotsPath
      && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Book sponsor slot' }).click();
    expect((await booking).status()).toBe(201);
    await expect(page).toHaveURL(`${mango.runtime.url}/app/campaigns/${issue.campaignId}/review`, { timeout: 30000 });
    await hydrated(page);
    const editor = page.getByRole('textbox', { name: 'Email body', exact: true });
    await expect(editor).toContainText('News from the studio.');
    await expect(editor).toContainText(`Sponsored by ${sponsorName}`);
    await expect(editor.getByRole('link', { name: `Visit ${sponsorName}` })).toHaveAttribute('href', destinationUrl);
    const tracking = page.getByRole('checkbox', { name: 'Track link clicks' });
    await expect(tracking).toBeChecked();
    await expect(tracking).toBeDisabled();

    expect(await json(await book('Other sponsor'), 409)).toMatchObject({ error: 'slot_booked' });
    const available = await json(await mango.call(slotsPath, { cookie }), 200);
    expect(available.slots.map((slot: { revisionId: string }) => slot.revisionId)).toEqual([other.revisionId]);
    const review = await json(await mango.call(`/api/campaigns/${issue.campaignId}/review`, { cookie }), 200);
    expect(review.revision).toMatchObject({ state: 'draft', trackingEnabled: true });
    expect(review.revision.emailText).toContain(destinationUrl);
    expect(review.revision.emailText).not.toContain('Other sponsor');
    expect(await json(await revise(issue.revisionId, { emailBody: review.revision.emailBody + overlappingBody }), 409))
      .toMatchObject({ error: 'sponsor_link_conflict' });
    expect(await json(await revise(issue.revisionId, { emailBody: editorial }), 409))
      .toMatchObject({ error: 'sponsor_link_conflict' });
    expect(await json(await revise(issue.revisionId, { emailBody: review.revision.emailBody.replace('Sponsored by', 'Featured') }), 409))
      .toMatchObject({ error: 'sponsor_link_conflict' });
    expect(await json(await revise(issue.revisionId, { trackingEnabled: false }), 409))
      .toMatchObject({ error: 'sponsorship_tracking_required' });
    expect(await json(await revise(issue.revisionId, { steps: [] }), 409))
      .toMatchObject({ error: 'sponsorship_email_required' });
    await page.getByRole('textbox', { name: /Email preheader/ }).fill('News and notes from the studio');
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/campaign-revisions/${issue.revisionId}`
      && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: 'Save full draft' }).click();
    expect((await saved).status()).toBe(200);

    const reportList = '/api/insights/sponsorships';
    const { issues } = await json(await mango.call(reportList, { cookie }), 200);
    expect(issues).toHaveLength(1);
    const reportPath = `${reportList}/${issues[0].id}`;
    const readReport = async () => json(await mango.call(reportPath, { cookie }), 200);
    expect(await readReport()).toEqual({ id: issues[0].id, issueName, sponsorName, clicks: 0 });
    expect((await mango.call(`${reportPath}?format=csv`)).status).toBe(401);
    const analyst = await mango.open('sponsor-analyst@example.test', 'sponsor-analyst');
    await json(await mango.call('/api/operators/sponsor-analyst/role', { method: 'PUT', cookie, body: { role: 'analyst' } }), 200);
    expect((await mango.call(`${reportPath}?format=csv`, { cookie: analyst })).status).toBe(200);
    expect((await mango.call(slotsPath, { method: 'POST', cookie: analyst,
      body: { revisionId: other.revisionId, sponsorName, destinationUrl } })).status).toBe(403);

    await approve(mango, cookie, issue);
    await approve(mango, cookie, other);
    await mango.control('/_golive/clock', { advanceMs: 3600_001 });
    expect((await dispatch(mango, issue.campaignId, due)).map(row => row.transport_disposition)).toEqual(['accepted']);
    await mango.control('/_golive/clock', { advanceMs: 300_000 });
    expect((await dispatch(mango, other.campaignId, otherDue)).map(row => row.transport_disposition)).toEqual(['accepted']);
    function deliveredLink(recipient: string, label: string) {
      const send = edge.sends.findLast(item => item.to === recipient && item.body.headers?.['List-Unsubscribe']);
      expect(send, 'A provider handoff carries this reader’s newsletter').toBeDefined();
      const html = send!.body.content.find((part: { type: string }) => part.type === 'text/html').value as string;
      const matching = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
        .find(match => match[2].replaceAll('&amp;', '&') === label);
      expect(matching?.[1]).toContain('/l/');
      return matching![1];
    }
    async function click(link: string, ray: string, automated = false) {
      const response = await fetch(mango.local(link), {
        redirect: 'manual',
        headers: { 'CF-Ray': ray, 'User-Agent': automated ? 'Barracuda LinkProtect' : 'Mozilla/5.0 Studio reader' },
      });
      expect(response.status).toBe(302);
      return response.headers.get('Location');
    }

    const sponsorLink = deliveredLink(sponsorReader, `Visit ${sponsorName}`);
    const editorialLink = deliveredLink(sponsorReader, 'Read the studio notes');
    const catalogLink = deliveredLink(sponsorReader, 'View product');
    expect(catalogLink === sponsorLink).toBe(false);
    const deliveredText = edge.sends.findLast(item => item.to === sponsorReader && item.body.headers?.['List-Unsubscribe'])!
      .body.content.find((part: { type: string }) => part.type === 'text/plain').value as string;
    expect(deliveredText.includes(`Visit ${sponsorName} (${sponsorLink})`)).toBe(true);
    expect(deliveredText.includes(`\n${catalogLink}\n`)).toBe(true);
    const otherIssueLink = deliveredLink(otherReader, 'The editorial studio link');
    expect(await click(sponsorLink, 'sponsor-scan', true)).toContain(destinationUrl);
    expect(await click(otherIssueLink, 'other-issue')).toContain(destinationUrl);
    expect(await click(editorialLink, 'editorial')).toContain(editorialUrl);
    expect(await click(catalogLink, 'catalog')).toContain(destinationUrl);
    expect((await readReport()).clicks).toBe(0);
    await click(sponsorLink, 'sponsor-human-1');
    await click(sponsorLink, 'sponsor-human-1'); // request replay
    await click(sponsorLink, 'sponsor-human-2');
    expect(await readReport()).toEqual({ id: issues[0].id, issueName, sponsorName, clicks: 2 });

    await openPage(page, mango.runtime.url + '/app/insights');
    const report = page.getByRole('region', { name: 'Newsletter sponsorship reports' });
    await expect(report.getByLabel('Sponsored issue').locator('option:checked')).toHaveText(`${issueName} · ${sponsorName}`);
    await expect(report).toContainText('Recorded human clicks 2');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      report.getByRole('link', { name: 'Download sponsor report CSV' }).click(),
    ]);
    expect(parseCsv(await readFile((await download.path())!, 'utf8'))).toEqual([
      { issue: issueName, sponsor: sponsorName, 'recorded human clicks': '2' },
    ]);

    const scratch = scratchDirectory('go-live');
    await mkdir(scratch, { recursive: true });
    restoreDirectory = await mkdtemp(join(scratch, 'sponsor-restore-'));
    const restoreOptions = { token: mango.runtime.token, origin: 'https://restored-sponsors.example.test',
      stateDirectory: join(restoreDirectory, 'state') };
    restored = await installation(edge, signer, { ...restoreOptions, restore: true });
    const restoredCookie = await restored.open();
    expect(await restored.count('newsletter_sponsorships')).toBe(0);
    expect(await json(await restored.call(reportPath, { cookie: restoredCookie }), 503)).toEqual({ error: 'restore_in_progress' });
    await restoreArchive(mango, cookie, restored, restoredCookie);
    await restored.runtime.close();
    restored = await installation(edge, signer, restoreOptions);
    for (const table of ['newsletter_sponsorships', 'link_click_facts']) {
      const rows = `SELECT * FROM ${table} ORDER BY id`;
      expect(await restored.rows(rows)).toEqual(await mango.rows(rows));
    }
    const reopenedCookie = await restored.open();
    const foreignCookie = `${reopenedCookie.split('=')[0]}=${cookie.split('=')[1]}`;
    expect((await restored.call(reportPath, { cookie: foreignCookie })).status).toBe(401);
    expect(await json(await restored.call(reportPath, { cookie: reopenedCookie }), 200)).toEqual(await readReport());
  } finally {
    await restored?.runtime.close();
    if (restoreDirectory) await rm(restoreDirectory, { recursive: true, force: true });
    await site?.runtime.close();
    await edge.close();
  }
});
