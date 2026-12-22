import { devices, expect, test, type Page } from '@playwright/test';
import type { SignupFormsReport } from '../../src/core/features/insights/signup-forms-report';
import { eraseHttp } from '../audience-import/erase';
import { openPage, reloadPage } from '../support/navigation';
import { kioskInstallation } from './kiosk-harness';
import { confirmationLink, messagesFor, ownerRequest, responseJson, subscribedContact } from './resubscribe-support';

async function submit(page: Page, email: string) {
  await page.getByRole('textbox',{name:'Email address'}).fill(email);
  await page.getByRole('checkbox').check();
  await page.getByRole('button',{name:'Request confirmation',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Request received');
}

test('[FORM-005] equal hosted signup traffic produces separate copy funnels and withholds a winner', async ({page:operator,browser}) => {
  const site = await kioskInstallation(false);
  const desktop = await browser.newContext({extraHTTPHeaders:{'CF-Connecting-IP':'192.0.2.44'}});
  const mobile = await browser.newContext({...devices['iPhone 13'],extraHTTPHeaders:{'CF-Connecting-IP':'192.0.2.45'}});
  const returning = 'returning-form@example.test';
  const path = '/api/insights/signup-forms';
  const report = async (): Promise<SignupFormsReport> => responseJson(await ownerRequest(site,path));
  try {
    const returningId = await subscribedContact(site,returning);
    const unsubscribe = await site.control('/_kiosk/unsubscribe',{contactId:returningId});
    const unsubscribed = await fetch(unsubscribe.url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'});
    expect(unsubscribed.status).toBe(200);
    expect((await site.call(path)).status).toBe(401);
    expect((await report()).breakdown).toEqual([]);

    const emailPage = await desktop.newPage(), socialPage = await mobile.newPage();
    await Promise.all([
      openPage(emailPage,site.runtime.url+'/subscribe?utm_medium=email'),
      openPage(socialPage,site.runtime.url+'/subscribe?utm_medium=social'),
    ]);
    await Promise.all([emailPage,socialPage].map(page =>
      expect(page.getByRole('button',{name:'Request confirmation',exact:true})).toBeEnabled()));
    const emailCopy = await emailPage.locator('h1').innerText();
    const socialCopy = await socialPage.locator('h1').innerText();
    expect(emailCopy).not.toBe(socialCopy);
    await submit(emailPage,'pending-form@example.test');
    const allowance = await responseJson(await ownerRequest(site,'/api/audience/signup-allowance'));
    for (let attempt=0; attempt<=allowance.destinationPerDay; attempt++) {
      // One hour, one address, one mail: each later request comes after that hour.
      if (attempt) await site.control('/_kiosk/next-hour',{});
      await submit(socialPage,returning);
    }
    const links = await messagesFor(site,returning);
    expect(links).toHaveLength(1+allowance.destinationPerDay);
    const confirmation = confirmationLink(site,links.at(-1)!);
    await socialPage.goto(confirmation);
    await socialPage.getByRole('button',{name:'Confirm subscription',exact:true}).click();
    await expect(socialPage.getByRole('heading',{name:'Subscription confirmed'})).toBeVisible();

    const data = await report();
    const variants = Object.fromEntries(data.experiment.variants.map(row => [data.experiment.headlines[row.variant],row]));
    expect(variants[emailCopy]).toMatchObject({views:1,submissions:1,confirmations:0});
    expect(variants[socialCopy]).toMatchObject({views:1,submissions:1+allowance.destinationPerDay,confirmations:1});
    expect(data.breakdown).toEqual([
      expect.objectContaining({page:'/subscribe',device:'Desktop',source:'Email',views:1,submissions:1,confirmationRequests:1,confirmations:0,refusals:0}),
      expect.objectContaining({page:'/subscribe',device:'Mobile',source:'Social',views:1,submissions:1+allowance.destinationPerDay,
        confirmationRequests:allowance.destinationPerDay,confirmations:1,resubscriptions:1,refusals:1}),
    ]);
    expect(data.refusals).toEqual([expect.objectContaining({page:'/subscribe',device:'Mobile',source:'Social',reason:'daily-allowance',refusals:1})]);
    expect(data.experiment.samplePerVariant).toBeGreaterThan(data.experiment.result.a.n);
    expect(data.experiment.result).toMatchObject({winner:null,ready:false,interval:[expect.any(Number),expect.any(Number)]});
    expect(data.ordersAvailable).toBe(false);

    // Use synthetic order facts around the real confirmation time, including
    // a repeat purchase. The funnel counts buyers once, after signup.
    const addOrders = (offsets: string) => site.runtime.sql(`INSERT INTO commerce_orders(source_record_id,provider_order_id,contact_id,purchased_at,
      gross_amount_minor,reported_refund_minor,currency,qualifying,financial_status,updated_at)
      SELECT 'form-order-'||offset,'order-'||offset,e.contact_id,e.confirmed_at+offset,2000,
        CASE WHEN offset=4 THEN 2000 ELSE 0 END,'USD',
        CASE WHEN offset=3 THEN 0 ELSE 1 END,'PAID',e.confirmed_at+offset
      FROM consent_evidence e CROSS JOIN (${offsets})
      WHERE e.contact_id='${returningId}' AND e.capture_method='hosted-signup-form' AND e.confirmed_at IS NOT NULL`);
    await addOrders('SELECT -1 offset UNION ALL SELECT 3 UNION ALL SELECT 4');
    const excludedOrders = await report();
    expect(excludedOrders.ordersAvailable).toBe(true);
    expect(excludedOrders.breakdown.map(row => row.purchasers)).toEqual([0,0]);
    await addOrders('SELECT 1 offset UNION ALL SELECT 2');
    expect((await report()).breakdown.map(row => row.purchasers)).toEqual([0,1]);

    const [name,value] = site.cookie.split('=');
    await operator.context().addCookies([{name,value,url:site.runtime.url}]);
    await openPage(operator,site.runtime.url+'/app/insights');
    const panel = operator.getByRole('region',{name:'Signup form performance'});
    const comparison = panel.getByRole('table',{name:'Signup copy variant funnel'});
    for (const copy of [emailCopy,socialCopy]) {
      const row = comparison.getByRole('row').filter({hasText:copy});
      for (const [label,count] of Object.entries({Views:variants[copy].views,Submissions:variants[copy].submissions,Confirmations:variants[copy].confirmations})) {
        await expect(row.locator(`[data-label="${label}"]`)).toHaveText(String(count));
      }
    }
    await expect(panel.getByRole('status')).toContainText('No winner');
    await expect(panel.getByText(/Wilson-based interval/)).toBeVisible();
    await expect(panel.getByRole('table',{name:'Hosted signup allowance refusals by hour'})).toContainText('Destination');
    const breakdown = panel.getByRole('table',{name:'Signup funnel by device, page and source'});
    await expect(breakdown.locator('tr').filter({hasText:'Social'}).locator('[data-label="Later purchasers"]')).toHaveText('1');
    await operator.setViewportSize({width:390,height:900});
    expect(await operator.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    const erasureSite = {call:(route:string,options:{cookie:string;method:string}) => fetch(site.runtime.url+route,{
      method:options.method,headers:{Cookie:options.cookie,Origin:site.runtime.url},
    })};
    expect((await eraseHttp(erasureSite,site.cookie,returningId)).state).toBe('complete');
    const erased = await report();
    expect(erased.breakdown).toContainEqual(expect.objectContaining({source:'Social',confirmations:1,resubscriptions:1,purchasers:0}));
    expect(await site.rows('SELECT evidence_id FROM signup_form_captures WHERE source=\'Social\' AND evidence_id IS NOT NULL')).toEqual([]);
    await reloadPage(operator);
    await expect(panel.getByRole('status')).toContainText('No winner');
  } finally {
    await Promise.all([desktop.close(),mobile.close()]);
    await site.runtime.close();
  }
});
