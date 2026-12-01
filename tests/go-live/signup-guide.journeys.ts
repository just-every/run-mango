import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openPage } from '../support/navigation';
import { availableTransport, installation, json, sender } from './harness';
import { providerEdge } from './edge';
import { eventSigner } from './sendgrid-events';
import { eraseHttp } from '../audience-import/erase';

// A one-page PDF with an empty page and a valid cross-reference table.
const guide = Buffer.from(`%PDF-1.4
1 0 obj
<</Type/Catalog/Pages 2 0 R>>
endobj
2 0 obj
<</Type/Pages/Kids[3 0 R]/Count 1>>
endobj
3 0 obj
<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>
endobj
xref
0 4
0000000000 65535 f\r
0000000009 00000 n\r
0000000054 00000 n\r
0000000105 00000 n\r
trailer
<</Size 4/Root 1 0 R>>
startxref
168
%%EOF
`);

test('[FORM-003] a hosted signup releases a private guide after explicit email confirmation', async ({browser, page}) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  const reader = await browser.newContext({extraHTTPHeaders: {'CF-Connecting-IP': '192.0.2.181'}});
  const signup = await reader.newPage();
  const filename = 'Garden guide.pdf';
  const email = 'guide-reader@example.test';
  const guideSettings = '/api/audience/signup/guide';
  const entitlements = () => site.rows('SELECT contact_id,guide_id,created_at FROM signup_guide_entitlements');

  async function submit(withName = false) {
    await openPage(signup, site.runtime.url + '/subscribe');
    await expect(signup.getByText(filename)).toBeVisible();
    await expect(signup.getByLabel('Given name')).toHaveCount(0);
    await signup.getByLabel('Email address').fill(email);
    await signup.getByRole('checkbox').check();
    await signup.getByRole('button', {name: 'Continue'}).click();
    await expect(signup.getByRole('heading', {name: /optional/})).toBeFocused();
    if (withName) {
      await signup.getByLabel('Given name').fill('Jules');
      await signup.getByLabel('Family name').fill('Reed');
    }
    await expect(signup.getByRole('link', {name: /download/i})).toHaveCount(0);
    const submitted = signup.waitForResponse(response => new URL(response.url()).pathname === '/subscribe' && response.request().method() === 'POST');
    await signup.getByRole('button', {name: 'Request confirmation'}).click();
    expect((await submitted).status()).toBe(202);
    await expect(signup.getByRole('status')).toContainText('Request received');
    await expect(signup.getByRole('link', {name: /download/i})).toHaveCount(0);
  }

  async function confirmMail(index: number) {
    const messages = edge.sends.filter(send => send.to === email);
    expect(messages).toHaveLength(index + 1);
    const text = messages[index].body.content.find((part: {type: string}) => part.type === 'text/plain').value;
    const link = site.local(/https:\/\/\S+\/consent\/confirm\/\S+/.exec(text)![0]);
    const pendingUrl = link.replace('/consent/confirm/', '/consent/download/');
    expect((await reader.request.get(pendingUrl)).status()).toBe(404);
    expect((await signup.goto(link))?.status()).toBe(200);
    await expect(signup.getByRole('link', {name: /download/i})).toHaveCount(0);
    expect((await reader.request.get(pendingUrl)).status()).toBe(404);
    await signup.getByRole('button', {name: 'Confirm subscription', exact: true}).click();
    const downloadLink = signup.getByRole('link', {name: 'Download your guide'});
    const downloaded = signup.waitForEvent('download');
    await downloadLink.click();
    const attachment = await downloaded;
    expect(attachment.suggestedFilename()).toBe(filename);
    expect(await readFile((await attachment.path())!)).toEqual(guide);
    expect((await reader.request.get(pendingUrl)).headers()).toMatchObject({
      'content-type': 'application/pdf', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    });
    return pendingUrl;
  }

  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await json(await site.call('/api/settings/opt-in/hosted', {method: 'PUT', cookie, body: {mode: 'single'}}), 200);
    expect((await site.call(guideSettings, {method: 'PUT'})).status).toBe(401);
    await page.context().addCookies([{name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url}]);
    await openPage(page, site.runtime.url + '/app/audience');
    const operatorForm = page.getByRole('form', {name: 'Signup guide'});
    await operatorForm.getByLabel(/Guide PDF/).setInputFiles({name: filename, mimeType: 'application/pdf', buffer: Buffer.from('not a PDF')});
    await operatorForm.getByRole('button', {name: 'Publish guide'}).click();
    await expect(operatorForm.getByRole('alert')).toBeVisible();
    await operatorForm.getByLabel(/Guide PDF/).setInputFiles({name: filename, mimeType: 'application/pdf', buffer: guide});
    await operatorForm.getByRole('button', {name: 'Publish guide'}).click();
    await expect(operatorForm.getByText(filename)).toBeVisible();

    await submit(true);
    const [contact] = await site.rows(`SELECT id,display_name,email_status FROM contacts WHERE email='${email}'`);
    expect(contact).toMatchObject({display_name: 'Jules Reed', email_status: 'pending'});
    expect(await entitlements()).toEqual([]);
    const downloadUrl = await confirmMail(0);
    const granted = await entitlements();
    expect(granted).toHaveLength(1);
    expect((await reader.request.get(`${site.runtime.url}/media/${granted[0].guide_id}`)).status()).toBe(404);

    await submit();
    expect(edge.sends.filter(send => send.to === email)).toHaveLength(1);
    expect(await entitlements()).toEqual(granted);

    // A new affirmative confirmation after an unsubscribe can reuse the guide
    // without issuing another grant. The original confirmation remains one-use.
    const unsubscribe = await site.control('/_golive/unsubscribe-link', {contactId: contact.id});
    expect((await reader.request.post(site.local(unsubscribe.url), {form: {confirm: 'true'}})).status()).toBe(200);
    await availableTransport(site);
    await submit();
    await confirmMail(1);
    expect(await entitlements()).toEqual(granted);

    await operatorForm.getByRole('button', {name: 'Withdraw guide'}).click();
    await expect(operatorForm.getByRole('status')).toContainText('withdrawn');
    await openPage(signup, site.runtime.url + '/subscribe');
    await expect(signup.getByText(filename)).toHaveCount(0);
    expect((await reader.request.get(downloadUrl)).status()).toBe(200);
    expect((await eraseHttp(site, cookie, contact.id)).state).toBe('complete');
    expect(await entitlements()).toEqual([]);
    expect(await site.rows('SELECT consent_evidence_id FROM signup_guide_requests')).toEqual([]);
    expect((await reader.request.get(downloadUrl)).status()).toBe(404);
  } finally {
    await reader.close();
    await site.runtime.close();
    await edge.close();
  }
});
