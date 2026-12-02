import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openPage } from '../support/navigation';
import { kioskChallenge, kioskInstallation } from './kiosk-harness';
import { contactDetail, messagesFor, ownerRequest, responseJson } from './resubscribe-support';

test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 });

const signupHost = 'signup.mango.localhost';
const slug = 'orchard-waitlist';
const email = 'orchard-reader@example.test';
const title = 'The Orchard waitlist';
const description = 'Get early access to our orchard events.';
const privacy = 'https://orchard.example.test/privacy';
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<</Type /Catalog /Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type /Pages /Kids [] /Count 0>>\nendobj\ntrailer\n<</Root 1 0 R>>\n%%EOF\n');

test('[FORM-004] a published waitlist records page consent and releases its PDF after affirmative confirmation', async ({ page: operator, browser }) => {
  const site = await kioskInstallation(true,signupHost);
  const origin = site.runtime.url.replace('127.0.0.1',signupHost);
  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'CF-Connecting-IP': '192.0.2.73' } });
  const reader = await visitor.newPage();
  try {
    const [cookie, ...value] = site.cookie.split('=');
    await operator.context().addCookies([{ name: cookie, value: value.join('='), url: site.runtime.url }]);
    expect((await openPage(operator,`${site.runtime.url}/app/audience`))?.status()).toBe(200);
    const panel = operator.getByRole('region',{ name: 'Signup landing pages' });
    const publish = panel.getByRole('form');
    expect(await publish.getByRole('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))).toEqual([
      'lead-magnet','waitlist','giveaway','event','launch',
    ]);
    await publish.getByRole('combobox',{ name: 'Template' }).selectOption('waitlist');
    await publish.getByRole('textbox',{ name: 'Page title' }).fill(title);
    await publish.getByRole('textbox',{ name: 'Page slug' }).fill(slug);
    await publish.getByRole('textbox',{ name: 'Description' }).fill(description);
    await publish.getByRole('textbox',{ name: 'Privacy policy URL' }).fill(privacy);
    await publish.getByLabel('Social-share image').setInputFiles('tests/support/campaign-asset-images/synthetic-mango-1.jpg');
    await publish.getByLabel('Confirmation download').setInputFiles({ name: 'orchard.pdf', mimeType: 'application/pdf', buffer: pdf });
    await expect(publish.getByRole('checkbox',{ name: 'Require signup verification' })).toBeChecked();
    await publish.getByRole('button',{ name: 'Publish signup page' }).click();
    const publicLink = panel.getByRole('link',{ name: title });
    await expect(publicLink).toHaveAttribute('href',`${site.runtime.url}/join/${slug}`);
    const pageUrl = `${origin}${new URL((await publicLink.getAttribute('href'))!).pathname}`;

    await kioskChallenge(reader);
    const before = await reader.goto(pageUrl);
    expect(before?.status()).toBe(200);
    await reader.waitForFunction(() => document.documentElement.dataset.mangoHydrated==='true',undefined,{timeout:20_000});
    expect(before?.headers()['set-cookie']).toBeUndefined();
    expect(await before?.text()).toContain(title);
    await expect(reader).toHaveTitle(title);
    await expect(reader.getByRole('heading',{ name: title })).toBeVisible();
    await expect(reader.getByText(description,{exact:true})).toBeVisible();
    await expect(reader.getByRole('link',{ name: 'Privacy policy' })).toHaveAttribute('href',privacy);
    await expect(reader.locator('meta[property="og:image"]')).toHaveAttribute('content',new RegExp(`^http://${signupHost}:[0-9]+/media/[0-9a-f]{64}$`));
    const image = await reader.locator('meta[property="og:image"]').getAttribute('content');
    expect(await reader.evaluate(async url => (await fetch(url!)).ok,image)).toBe(true);
    expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(reader.getByText(/I agree to receive email newsletters from/)).toBeVisible();
    await expect(reader.getByRole('link',{ name: /download/i })).toHaveCount(0);

    const ip = '192.0.2.73';
    await reader.getByRole('textbox',{ name: 'Email address' }).fill(email);
    await reader.getByRole('checkbox').check();
    await reader.getByRole('button',{ name: 'Complete verification' }).click();
    const signup = reader.waitForResponse(response => response.url()===pageUrl && response.request().method()==='POST');
    await reader.getByRole('button',{ name: 'Join the waitlist' }).click();
    expect((await signup).status()).toBe(202);
    await expect(reader.getByRole('status')).toBeVisible();

    const [contact] = (await responseJson(await ownerRequest(site,`/api/contacts/search?address=${encodeURIComponent(email)}`))).contacts;
    const pending = await contactDetail(site,contact.id);
    expect(pending.contact.emailStatus).toBe('pending');
    expect(pending.consent).toEqual([expect.objectContaining({
      captureSource: pageUrl, captureMethod: 'landing-page', captureIp: ip, confirmationRequired: true, confirmedAt: null,
    })]);
    const sent = await messagesFor(site,email);
    expect(sent).toHaveLength(1);
    const confirmationUrl = sent[0].text.match(/https?:\/\/\S+\/consent\/confirm\/\S+/)![0];
    expect(new URL(confirmationUrl).origin).toBe(origin);
    const downloadPath = `/join/${slug}/download/${new URL(confirmationUrl).pathname.split('/').at(-1)}`;
    const downloadStatus = async () => (await fetch(`${site.runtime.url}${downloadPath}`,{
      method:'HEAD', headers:{Host:new URL(origin).host,'CF-Connecting-IP':ip},
    })).status;
    expect(await downloadStatus()).toBe(404);
    expect((await reader.goto(confirmationUrl))?.status()).toBe(200);
    expect(await downloadStatus()).toBe(404);
    await expect(reader.getByRole('link',{ name: /download/i })).toHaveCount(0);

    await reader.getByRole('button',{ name: 'Confirm subscription', exact: true }).click();
    await expect(reader.getByRole('heading',{ name: 'Subscription confirmed' })).toBeVisible();
    const grant = reader.getByRole('link',{ name: 'Download your PDF' });
    expect(await grant.getAttribute('href') === downloadPath).toBe(true);
    expect(await downloadStatus()).toBe(200);
    const downloading = reader.waitForEvent('download');
    await grant.click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(`${slug}.pdf`);
    expect(await readFile(await download.path())).toEqual(pdf);
    const confirmed = await contactDetail(site,contact.id);
    expect(confirmed.contact.emailStatus).toBe('subscribed');
    expect(confirmed.consent[0]).toMatchObject({captureSource:pageUrl,confirmationIp:ip,confirmedAt:expect.any(String)});

    await panel.getByRole('button',{ name: `Unpublish ${title}` }).click();
    await expect(panel.getByText(`${title} (unpublished)`)).toBeVisible();
    expect(await downloadStatus()).toBe(404);
    expect((await reader.goto(pageUrl))?.status()).toBe(404);
  } finally {
    await visitor.close();
    await site.runtime.close();
  }
});
