import { expect, type Page } from '@playwright/test';
import { authoringRuntime } from '../campaign-authoring/browser-runtime.mjs';
import { localSessionCookieName } from '../support/local-session';
import { openPage, reloadPage } from '../support/navigation';
import { seedPredictionOrders } from './predictions-fixture';
import { predictionWindowDays, purchasePredictionMinimum } from '../../src/core/features/insights/retention/prediction-fields';

export async function purchasePredictionsJourney(page: Page) {
  const runtime = await authoringRuntime({suite:'purchase-predictions', vars:(url:string)=>({MANGO_PUBLIC_BASE_URL:url})});
  try {
    const open = await page.request.post(`${runtime.url}/_authoring/open`, {headers:{'X-Test-Token':runtime.token}});
    expect(open.status()).toBe(200);
    await page.context().addCookies([{name:localSessionCookieName(runtime.url),value:(await open.json()).token,url:runtime.url}]);
    const fixture = await seedPredictionOrders(runtime.sql);
    const get = async (path: string) => {
      const response = await page.request.get(runtime.url + path);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const readContact = (id: number) => get(`/api/contacts/forecast-${id}`);
    const segmentName = 'High-value repeat customers';
    const contactPage = `${runtime.url}/app/audience/forecast-0`;
    const panel = page.getByRole('region', {name:'Contact predictions'});
    const estimate = page.getByLabel('Live audience estimate', {exact:true});
    const label = (text: string) => page.getByLabel(text, {exact:true});
    const predicates = [
      ['predictedNextOrderDate','on',fixture.nextOrderDate],
      ['predictedSpend12mUsd','gte','10000'],
      ['predictedChurnRisk','lt','50'],
      ['averageDaysBetweenOrders','gte','40'],
    ];
    await openPage(page, contactPage);
    await expect(panel).toContainText(/not enough history/i);
    await openPage(page, `${runtime.url}/app/audience`);
    await page.getByRole('button',{name:'Create segment',exact:true}).click();
    await label('Segment name').fill(segmentName);
    for (const [index, [field, comparison, value]] of predicates.entries()) {
      if (index) await page.getByRole('button',{name:'Add inclusion condition',exact:true}).click();
      const prefix = `Include ${index + 1}`;
      await label(`${prefix} field`).selectOption(`contact:${field}`);
      await label(`${prefix} comparison`).selectOption(comparison);
      await label(`${prefix} value`).fill(value);
    }
    await expect(estimate).toContainText(/not enough history/i);
    await page.getByRole('button',{name:'Save segment',exact:true}).click();
    await expect(page.getByRole('button',{name:`Edit ${segmentName}`,exact:true})).toBeVisible();
    const [segment] = (await get('/api/audience/segments')).segments;
    const preview = async (rules = {inclusionRuleJson:segment.inclusionRuleJson, exclusionRulesJson:segment.exclusionRulesJson}) => {
      const response = await page.request.post(`${runtime.url}/api/campaign-authoring/audience`, {data:{...rules,channels:['email']}});
      expect(response.status()).toBe(200);
      return response.json();
    };
    const missingZip = '00000';
    const withPrivateOrigin = JSON.parse(segment.inclusionRuleJson);
    withPrivateOrigin.predicates.push({sourceType:'contact',field:'distanceMiles',originZip:missingZip,comparator:'lt',value:10});
    const blocked = await preview({inclusionRuleJson:JSON.stringify(withPrivateOrigin),exclusionRulesJson:'[]'});
    expect(blocked.status).toBe('unavailable');
    expect(blocked.detail).toMatch(/not enough history/i);
    expect(blocked.detail).not.toContain(missingZip);
    const exclusion = {
      inclusionRuleJson: JSON.stringify({version:1,operator:'all',predicates:[{sourceType:'contact',field:'id',comparator:'eq',value:'forecast-0'}]}),
      exclusionRulesJson: JSON.stringify([{version:1,reason:'low-churn-risk',predicate:{sourceType:'contact',field:'predictedChurnRisk',comparator:'lt',value:50}}]),
    };
    const search = () => page.request.get(`${runtime.url}/api/audience/search?field=segment&value=${segment.id}`);
    const unavailable = async () => {
      const response = await search();
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({error:'segment_unavailable',detail:expect.stringMatching(/not enough history/i)});
      for (const rules of [undefined, exclusion]) {
        const result = await preview(rules);
        expect(result, result.detail).toMatchObject({status:'unavailable',candidateCount:null,eligibleCount:null,detail:expect.stringMatching(/not enough history/i)});
      }
      expect((await readContact(0)).profile).toMatchObject({
        predictions:{status:'not-enough-history'},segments:[{id:segment.id,state:'unavailable'}],
      });
    };
    await unavailable();
    await fixture.reachCustomerMinimum();
    await unavailable();
    await openPage(page, contactPage);
    await expect(panel).toContainText(/not enough history/i);

    await fixture.reachHistoryMinimum();
    const { profile } = await readContact(0);
    expect(profile.segments).toEqual([{id:segment.id,name:segmentName,state:'member'}]);
    const { status, values, evidence } = profile.predictions;
    expect(status).toBe('available');
    const trainedAt = Date.parse(evidence.trainedAt), cutoff = Date.parse(evidence.holdoutFrom);
    expect(trainedAt - cutoff).toBe(predictionWindowDays * fixture.day);
    const annual = Math.round(5000 * 365 / ((trainedAt - fixture.first) / fixture.day) * 100) / 100;
    expect(values).toEqual({
      predictedNextOrderDate:fixture.nextOrderDate,predictedSpend12mUsd:annual,predictedChurnRisk:0,averageDaysBetweenOrders:45,
    });
    const oldestForecast = Math.round(20 * predictionWindowDays / ((cutoff - fixture.oldest) / fixture.day) * 100) / 100;
    expect(evidence.spendValidationDays).toBe(predictionWindowDays);
    expect(evidence.errors).toEqual({
      predictedNextOrderDate:{value:30,customers:1},predictedSpend12mUsd:{value:(1000 + oldestForecast) / 2,customers:2},
      predictedChurnRisk:{value:0.5,customers:2},averageDaysBetweenOrders:{value:30,customers:1},
    });
    expect((await readContact(1)).profile.segments).toEqual([]);
    expect((await readContact(2)).profile.predictions.values.predictedSpend12mUsd).toBeNull();
    expect((await readContact(purchasePredictionMinimum.customers)).profile.predictions.status).toBe('no-orders');
    const found = await search();
    expect(found.status()).toBe(200);
    expect(await found.json()).toMatchObject({total:1,contacts:[{id:'forecast-0'}]});
    const result = await preview();
    expect(result, result.detail).toMatchObject({status:'ok',candidateCount:1,eligibleCount:1});
    expect(await preview(exclusion)).toMatchObject({status:'ok',candidateCount:1,eligibleCount:0,exclusions:[{reason:'low-churn-risk',count:1}]});

    // Toggle each comparison individually. A selected contact must satisfy all
    // four actual values, including the date and the model's zero risk.
    const opposing = ['before','lt','gte','lt'];
    for (const [index, comparator] of opposing.entries()) {
      const rules = JSON.parse(segment.inclusionRuleJson);
      rules.predicates[index].comparator = comparator;
      expect(await preview({inclusionRuleJson:JSON.stringify(rules),exclusionRulesJson:'[]'})).toMatchObject({status:'ok',candidateCount:0});
    }
    await reloadPage(page);
    await expect(panel.locator('time').first()).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    await expect(panel.locator('time[datetime="' + fixture.nextOrderDate + '"]')).toBeVisible();
    await expect(panel.locator('dt')).toHaveCount(4);
    await expect(panel.locator('dd').filter({hasText:/mean absolute|Brier score/i})).toHaveCount(4);
    await expect(panel.getByText('45 days',{exact:true})).toBeVisible();
    await expect(panel.getByText('0%',{exact:true})).toBeVisible();
    await expect(panel.getByText(/projects recorded net USD spend/i)).toBeVisible();
    // A second installation has the same IDs and orders but still lacks one
    // purchaser. Its operator must not inherit this installation's fit.
    const other = await authoringRuntime({suite:'purchase-predictions-isolation',vars:(url:string)=>({MANGO_PUBLIC_BASE_URL:url})});
    try {
      const openOther = await page.request.post(other.url + '/_authoring/open', {headers:{'X-Test-Token':other.token}});
      expect(openOther.status()).toBe(200);
      await seedPredictionOrders(other.sql);
      const cookie = localSessionCookieName(other.url) + '=' + (await openOther.json()).token;
      const otherContact = await page.request.get(other.url + '/api/contacts/forecast-0', {headers:{Cookie:cookie}});
      expect(otherContact.status()).toBe(200);
      expect((await otherContact.json()).profile.predictions.status).toBe('not-enough-history');
      expect((await readContact(0)).profile.predictions.status).toBe('available');
    } finally { await other.close(); }

    await fixture.addAnnualHistoryAndLateRefund();
    const updated = (await readContact(0)).profile;
    expect(updated.segments).toEqual([{id:segment.id,name:segmentName,state:'unavailable'}]);
    expect(updated.predictions.evidence.spendValidationDays).toBe(365);
    expect(updated.predictions.evidence.errors.predictedSpend12mUsd.customers).toBe(1);
    // At the annual cutoff the buyer had spent $20 in the minimum exposure
    // window. Their single purchase in the following year was $1,000.
    expect(updated.predictions.evidence.errors.predictedSpend12mUsd.value).toBeCloseTo(1000 - 20 * 365 / predictionWindowDays, 2);
    // Only forecast-0 repeated in the short holdout. Its earlier order was
    // revised by the late refund, so there is no comparable interval or date.
    expect(updated.predictions.values).toMatchObject({averageDaysBetweenOrders:null,predictedNextOrderDate:null});
    expect(updated.predictions.evidence.errors).toMatchObject({averageDaysBetweenOrders:null,predictedNextOrderDate:null});
    expect(await preview()).toMatchObject({status:'unavailable',candidateCount:null});
    await reloadPage(page);
    await expect(panel).toContainText(/mean absolute USD error over 365 days/i);
    await expect(panel).toContainText(/held-out error unavailable/i);
  } finally { await runtime.close(); }
}
