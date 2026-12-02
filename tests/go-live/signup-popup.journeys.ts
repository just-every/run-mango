import {createServer} from 'node:http';
import {AxeBuilder} from '@axe-core/playwright';
import {expect, test, type Page} from '@playwright/test';
import {openPage} from '../support/navigation';
import {providerEdge} from './edge';
import {installation, json, sender} from './harness';
import {eventSigner} from './sendgrid-events';

async function storefront(snippet: () => string) {
  const server = createServer((_request, response) => {
    response.writeHead(200, {'Content-Type': 'text/html'});
    response.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Storefront</title><main><h1>Storefront</h1><button>Browse products</button></main>${snippet()}</html>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Storefront did not start.');
  return {url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  })};
}

async function exitAtTop(page: Page) {
  await page.mouse.move(50, 50);
  await page.mouse.move(50, -2);
}

test('[FORM-002] configured desktop exit popup contains focus, remembers dismissal and confirms a signup by email', async ({page, browser}) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  let snippet = '';
  const allowed = await storefront(() => snippet);
  const unlisted = await storefront(() => snippet);
  const visitor = await browser.newContext({extraHTTPHeaders: {'CF-Connecting-IP': '192.0.2.178'}});
  const shop = await visitor.newPage();
  const loader = site.runtime.url + '/subscribe/popup.js';
  const popupUrl = (origin: string) => '/subscribe?' + new URLSearchParams({popup: origin});
  const dialog = shop.getByRole('dialog', {name: 'Newsletter signup'});
  const frame = dialog.frameLocator('iframe');
  const close = dialog.getByRole('button', {name: 'Close'});
  const email = frame.getByLabel('Email address');
  const submit = frame.getByRole('button', {name: 'Request confirmation'});
  let frameLoads = 0;
  shop.on('request', request => {
    if (request.isNavigationRequest() && request.url() === site.runtime.url + popupUrl(allowed.url)) frameLoads++;
  });

  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method:'PUT', cookie, body:sender}), 200);
    await page.context().addCookies([{name:cookie.split('=')[0], value:cookie.split('=')[1], url:site.runtime.url}]);
    await openPage(page, site.runtime.url + '/app/audience');
    const settings = page.getByRole('form', {name:'Signup-form settings'});
    await expect(settings.getByRole('checkbox', {name:'Enable desktop exit-intent popup'})).not.toBeChecked();
    expect((await site.call('/subscribe/popup.js', {headers:{Origin:allowed.url}})).status).toBe(404);
    // The popup always requires confirmation even if the standalone form is set to single opt-in.
    await json(await site.call('/api/settings/opt-in/hosted', {method:'PUT', cookie, body:{mode:'single'}}), 200);
    await settings.getByLabel('Allowed embed origins').fill(allowed.url);
    await settings.getByRole('checkbox', {name:'Enable desktop exit-intent popup'}).check();
    const requireVerification = settings.getByRole('checkbox', {name:'Require visitor verification on the popup'});
    await expect(requireVerification).toBeChecked();
    const days = 2;
    await settings.getByLabel('Days to hide after dismissal').fill(String(days));
    await settings.getByRole('button', {name:'Save signup settings'}).click();
    const publishedSnippet = page.getByRole('textbox', {name:'Popup script', exact:true});
    await expect(publishedSnippet).toBeVisible();
    snippet = await publishedSnippet.inputValue();

    const unavailable = await visitor.newPage();
    try {
      // Load the signup document before exercising the storefront's exit event.
      // The iframe still has to load the same document under its own origin restrictions.
      await openPage(unavailable, site.runtime.url + popupUrl(allowed.url));
      await expect(unavailable.getByRole('alert')).toContainText('Signup verification is unavailable');
      await unavailable.goto(allowed.url);
      await exitAtTop(unavailable);
      const blockedForm = unavailable.frameLocator('dialog iframe');
      await expect(blockedForm.getByRole('alert')).toContainText('Signup verification is unavailable', {timeout:15000});
      await expect(blockedForm.getByRole('button', {name:'Request confirmation'})).toHaveCount(0);
    } finally { await unavailable.close(); }
    const offered = await json(await site.call('/subscribe/info'), 200);
    const blockedSignup = await site.call(popupUrl(allowed.url), {
      method:'POST', headers:{'CF-Connecting-IP':'192.0.2.178'},
      body:{email:'blocked@example.test',consent:true,disclosure:JSON.stringify({disclosure:offered.disclosure,popup:true})},
    });
    expect(await json(blockedSignup, 503)).toMatchObject({error:'popup_verification_unavailable'});
    expect(await site.count('audience_signup_requests')).toBe(0);
    await openPage(page, site.runtime.url + '/app');
    await expect(page.getByRole('alert', {name:'Signup popup verification'})).toBeVisible();

    const author = await site.open('popup-author@example.test', 'popup-author');
    await json(await site.call('/api/operators/popup-author/role', {method:'PUT', cookie, body:{role:'author'}}), 200);
    const unauthorizedChange = await site.call('/api/audience/signup', {
      method:'PUT', cookie:author, body:{frequencyDisclosure:'Weekly',popupChallengeEnabled:false},
    });
    expect(await json(unauthorizedChange, 403)).toMatchObject({error:'challenge_change_owner_or_admin_required'});
    expect(await json(await site.call('/api/audience/signup', {cookie}), 200)).toMatchObject({
      popupChallengeEnabled:true, frequencyDisclosure:offered.frequencyDisclosure, embedOrigins:[allowed.url],
    });
    await openPage(page, site.runtime.url + '/app/audience');
    await requireVerification.uncheck();
    await settings.getByRole('button', {name:'Save signup settings'}).click();
    await expect(settings.getByRole('status')).toContainText('Signup settings saved');
    const challengeChanges = await site.rows("SELECT actor_id,detail_json FROM lifecycle_audit_entries WHERE action='signup.challenge.changed'");
    expect(challengeChanges).toEqual([{actor_id:'go-live-owner', detail_json:JSON.stringify({challengeEnabled:true,popupChallengeEnabled:false})}]);

    const blocked = shop.waitForResponse(response => response.url() === loader);
    await shop.goto(unlisted.url);
    expect((await blocked).status()).toBe(404);
    await exitAtTop(shop);
    await expect(dialog).toHaveCount(0);
    expect((await site.call(popupUrl(unlisted.url))).status).toBe(404);

    const touch = await browser.newContext({isMobile:true, hasTouch:true, viewport:{width:390,height:844}});
    try {
      const phone = await touch.newPage();
      await phone.goto(allowed.url);
      await exitAtTop(phone);
      await expect(phone.getByRole('dialog')).toHaveCount(0);
    } finally { await touch.close(); }

    const now = new Date();
    await shop.clock.setFixedTime(now);
    await shop.goto(allowed.url);
    const browse = shop.getByRole('button', {name:'Browse products'});
    await browse.focus();
    await shop.mouse.move(50, 50);
    await shop.mouse.move(-2, 50);
    expect(frameLoads).toBe(0);
    await exitAtTop(shop);
    await expect(email).toBeVisible();
    await expect(close).toBeFocused();
    await shop.keyboard.press('Shift+Tab');
    await expect(submit).toBeFocused();
    await shop.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await shop.keyboard.press('Tab');
    await expect(email).toBeFocused();
    const audit = await new AxeBuilder({page:shop}).analyze();
    expect(audit.violations.filter(result => result.impact === 'serious' || result.impact === 'critical')).toEqual([]);
    await shop.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(browse).toBeFocused();
    await shop.reload();
    await exitAtTop(shop);
    await expect(dialog).toHaveCount(0);
    expect(frameLoads).toBe(1);
    expect(edge.sends).toHaveLength(0);

    await shop.clock.setFixedTime(new Date(now.getTime() + days * 86400000 + 1));
    await shop.reload();
    await exitAtTop(shop);
    const destination = 'popup-reader@example.test';
    await email.fill(destination);
    await frame.getByRole('checkbox').check();
    const postSignup = async () => {
      const result = shop.waitForResponse(response => response.url() === site.runtime.url + popupUrl(allowed.url)
        && response.request().method() === 'POST');
      await submit.click();
      return (await result).status();
    };
    const saved = await json(await site.call('/api/audience/signup', {cookie}), 200);
    const saveOrigins = async (embedOrigins: string[]) => json(await site.call('/api/audience/signup', {
      method:'PUT', cookie, body:{frequencyDisclosure:saved.frequencyDisclosure, embedOrigins},
    }), 200);
    expect((await saveOrigins([])).popupDismissDays).toBe(days);
    expect(await postSignup()).toBe(404);
    await expect(frame.getByRole('alert')).toBeVisible();
    await expect(email).toHaveValue(destination);
    expect(edge.sends).toHaveLength(0);
    expect((await saveOrigins([allowed.url])).popupDismissDays).toBe(days);
    expect(await postSignup()).toBe(202);
    await expect(frame.getByRole('status')).toContainText('Request received');
    const contact = () => site.call('/api/contacts/search?address=' + encodeURIComponent(destination), {cookie})
      .then(response => json(response, 200)).then(result => result.contacts[0]);
    expect(await contact()).toMatchObject({email:destination, emailStatus:'pending'});
    const evidence = await site.rows("SELECT capture_method,capture_source,confirmation_required FROM consent_evidence");
    expect(evidence).toEqual([{capture_method:'exit-intent-popup',capture_source:site.runtime.url + popupUrl(allowed.url),confirmation_required:1}]);
    const matching = edge.sends.filter(send => send.to === destination);
    expect(matching).toHaveLength(1);
    const content = matching[0].body.content.find((part: {type:string}) => part.type === 'text/plain').value;
    const confirmation = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(content);
    expect(confirmation).not.toBeNull();
    await shop.reload();
    await exitAtTop(shop);
    await expect(dialog).toHaveCount(0);
    expect(frameLoads).toBe(2);
    await shop.goto(site.local(confirmation![0]));
    expect(await contact()).toMatchObject({emailStatus:'pending'});
    await shop.getByRole('button', {name:'Confirm subscription'}).click();
    await expect.poll(contact).toMatchObject({emailStatus:'subscribed'});

    await shop.clock.setFixedTime(new Date(now.getTime() + days * 3 * 86400000));
    await shop.goto(allowed.url);
    await exitAtTop(shop);
    await expect(dialog).toHaveCount(0);
    expect(frameLoads).toBe(2);

    await openPage(page, site.runtime.url + '/app/audience');
    await expect(settings.getByLabel('Days to hide after dismissal')).toHaveValue(String(days));
    await settings.getByRole('checkbox', {name:'Enable desktop exit-intent popup'}).uncheck();
    await settings.getByRole('button', {name:'Save signup settings'}).click();
    await expect(publishedSnippet).toHaveCount(0);
    expect((await site.call('/subscribe/popup.js', {headers:{Origin:allowed.url}})).status).toBe(404);
    expect(edge.unexpected).toEqual([]);
  } finally {
    await visitor.close();
    await allowed.close(); await unlisted.close();
    await site.runtime.close(); await edge.close();
  }
});
