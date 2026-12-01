import { expect, test } from '@playwright/test';
import { openPage, reloadPage } from '../support/navigation';
import { providerEdge, type EdgeSend } from './edge';
import { eventSigner } from './sendgrid-events';
import { approve, confirmedContact, draftCampaign, installation, json, sender } from './harness';
import type { SubjectTestResult } from '../../src/core/features/campaigns/subject-test';
import { restoreSubjectTests } from './subject-test-restore';

test('[EXP-001, EXP-005] approve three subjects and release the remainder once using the declared statistical plan', async ({page}) => {
  page.setDefaultTimeout(30_000);
  const destination = 'https://garden.example.test/market';
  const edge = await providerEdge({links:{[destination]:{}}});
  const signer = eventSigner();
  const site = await installation(edge, signer, {parallelQueue:true,networkHosts:[new URL(destination).hostname]});
  try {
    const cookie = await site.open();
    const [cookieName, cookieValue] = cookie.split('=');
    await page.context().addCookies([{name:cookieName,value:cookieValue,url:site.runtime.url}]);
    await json(await site.call('/api/settings/sender', {method:'PUT',cookie,body:sender}), 200);
    await site.control('/_golive/sender-evidence');
    await json(await site.call('/api/settings/link-hosts', {method:'PUT',cookie,body:{hosts:new URL(destination).hostname}}), 200);
    const perSubject = 8;
    const remainder = 3;
    const testSize = 3 * perSubject;
    const groups = ['winner', 'default', 'late'].map(outcome =>
      Array.from({length: testSize + remainder}, (_, index) => `${outcome}-${index}@example.test`));
    for (const email of groups.flat()) await confirmedContact(site, edge, cookie, email, 'Garden reader');
    const subjects = ['Garden market this Saturday', 'See what is growing',
      'Our March garden letter brings a weekend planting guide, a tour of the market and new seedlings'];
    const basePlan = {subjects, audiencePercent:90, durationMinutes:20, minimumClickPercent:5, baselineClickPercent:10, minimumDetectableEffect:80, defaultVariant:2};
    const clock = () => site.control('/_golive/clock') as Promise<{now:number}>;
    const advanceTo = async (time: number, hold = false) => {
      const {now} = await site.control('/_golive/clock', {hold:true});
      expect(now).toBeLessThanOrEqual(time);
      const advanced = await site.control('/_golive/clock', {advanceMs:time-now,hold});
      if (hold) expect(advanced.now).toBe(time);
    };
    const click = async (message: EdgeSend, agent = 'Mozilla/5.0 Mango reader') => {
      const html = message.body.content.find((part: {type:string}) => part.type === 'text/html').value as string;
      const url = /href="([^"]+\/l\/[^"]+)"/.exec(html)?.[1];
      expect(url).toBeDefined();
      const response = await site.call(new URL(url!).pathname, {headers:{'User-Agent':agent}});
      expect(response.status).toBe(302);
      const redirect = new URL(response.headers.get('Location')!);
      expect(redirect.origin + redirect.pathname).toBe(destination);
    };

    let winnerCampaignId: string;
    for (const [index, emails] of groups.entries()) {
      const winner = index === 0;
      const missedWindow = index === 2;
      const plan = missedWindow ? {...basePlan, minimumDetectableEffect: 5} : basePlan;
      const start = (await clock()).now + 5 * 60_000;
      const campaign = await draftCampaign(site, cookie, winner ? 'Garden market' : 'Garden letter', emails, new Date(start));
      const reviewUrl = `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`;
      const resultsUrl = `${site.runtime.url}/app/campaigns/${campaign.campaignId}/scheduled`;
      const api = `/api/campaigns/${campaign.campaignId}`;
      const edit = (body: unknown) => site.call(`/api/campaign-revisions/${campaign.revisionId}`, {method:'PATCH',cookie,body});
      const read = async () => json(await site.call(api, {cookie}), 200);
      await json(await edit({trackingEnabled:true,emailBody:`<p>Visit the <a href="${destination}">garden market</a>.</p>`}), 200);
      if (winner) {
        await json(await edit({subjectTest:{...plan,defaultVariant:3}}), 400);
        await json(await edit({subjectTest:{...plan,minimumDetectableEffect:95}}), 400);
        await json(await edit({subjectTest:{...plan,subjects:[subjects[0], '*|FNAME|*', subjects[2]]}}), 400);
        await json(await edit({subjectTest:{...plan,durationMinutes:120}}), 200);
        const blocked = await json(await site.call(`${api}/approve`, {method:'POST',cookie,
          body:{revisionId:campaign.revisionId,idempotencyKey:`blocked-${campaign.revisionId}`}}), 409);
        expect(blocked.blockers).toContainEqual(expect.objectContaining({kind:'experiment.subject-lines'}));
        await json(await edit({subjectTest:null}), 200);
        await json(await edit({emailSubject:''}), 200);
        await openPage(page, reviewUrl);
        await page.getByRole('checkbox',{name:'Run a subject-line test'}).check();
        await page.getByRole('button',{name:'Add subject line',exact:true}).click();
        for (const [variant, subject] of subjects.entries()) await page.getByLabel(`Subject line ${variant + 1}`,{exact:true}).fill(subject);
        await page.getByLabel('Test audience share (%)').fill(String(plan.audiencePercent));
        await page.getByLabel('Test duration (minutes)').fill(String(plan.durationMinutes));
        await page.getByLabel('Minimum click rate (%)').fill(String(plan.minimumClickPercent));
        await page.getByLabel('Default subject line').selectOption(String(plan.defaultVariant));
        await page.getByLabel('Expected baseline click rate (%)').fill(String(plan.baselineClickPercent));
        const effect = page.getByLabel('Minimum detectable effect (percentage points)');
        const sampleSize = page.getByRole('status',{name:'Required sample size'});
        const sample = async () => Number((await sampleSize.textContent())?.match(/^([\d,]+)/)?.[1].replaceAll(',', ''));
        await expect(page.getByLabel('Email subject (required for approval)', {exact:true})).toHaveCount(0);
        await effect.fill('20');
        const smallerEffectSample = await sample();
        await effect.fill(String(plan.minimumDetectableEffect));
        expect(await sample()).toBeLessThan(smallerEffectSample);
        expect(await sample()).toBeLessThanOrEqual(perSubject);
        const save = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes(campaign.revisionId));
        await page.getByRole('button',{name:'Save full draft',exact:true}).click();
        expect((await save).ok()).toBe(true);
        await expect(page.getByRole('region',{name:'Subject-line test',exact:true})).toContainText(subjects[2] + ' (default)');
        await reloadPage(page);
        await expect(page.getByLabel('Subject line 2',{exact:true})).toHaveValue(subjects[1]);
        await expect(effect).toHaveValue(String(plan.minimumDetectableEffect));
        const previews = page.getByRole('region',{name:'Saved revision previews'});
        await expect(previews.getByRole('heading',{name:subjects[2],exact:true})).toBeVisible();
        await previews.getByLabel('Preview subject line').selectOption('1');
        await expect(previews.getByRole('heading',{name:subjects[1],exact:true})).toBeVisible();
        await expect(page.getByText(/Subject line 3 is \d+ characters/)).toBeVisible();
        await json(await site.call(`${api}/test-send`, {method:'POST',cookie,
          body:{revisionId:campaign.revisionId,channel:'email',to:'owner@example.test'}}), 200);
        const testSubject = edge.sends.findLast(send => send.to === 'owner@example.test')?.body.subject;
        expect(testSubject).toContain('MANGO TEST');
        expect(testSubject.endsWith(subjects[2])).toBe(true);
        await page.getByRole('button',{name:'Approve & schedule',exact:true}).click();
        await page.getByRole('alertdialog',{name:'Approve and schedule?'}).getByRole('button',{name:'Approve & schedule',exact:true}).click();
        await expect.poll(async () => (await read()).revision.state).toBe('approved');
      } else {
        await json(await edit({subjectTest:plan}), 200);
        await approve(site, cookie, campaign);
      }
      const approved = await read();
      const {id:stepId,sendByAt} = approved.steps[0];
      const cutoff = Date.parse(approved.revision.subjectTestEndsAt);
      expect(approved.revision.subjectTest).toEqual(plan);
      expect(approved.revision.emailSubject).toBe(subjects[plan.defaultVariant]);
      expect(cutoff).toBe(start + plan.durationMinutes * 60_000);
      await json(await edit({subjectTest:null}), 409);

      const recipients = () => site.rows(`SELECT destination,subject_test_variant,transport_disposition,handed_off_at,next_attempt_at
        FROM recipient_steps WHERE step_id='${stepId}' ORDER BY destination`);
      const frozen = await recipients();
      const assigned = frozen.filter(row => row.subject_test_variant !== null);
      expect(assigned.map(row => row.subject_test_variant).sort()).toEqual(subjects.flatMap((_, variant) => Array(perSubject).fill(variant)));
      expect(frozen.filter(row => row.subject_test_variant === null)).toHaveLength(remainder);
      const sends = () => edge.sends.filter(send => emails.includes(send.to) && send.body.headers?.['List-Unsubscribe']);
      expect(sends()).toEqual([]);

      const retried = assigned.find(row => row.subject_test_variant === 1)!.destination;
      if (winner) edge.behavior.refuse(retried, 429, 1, 75);
      await advanceTo(start + 100);
      await site.control('/_golive/cron');
      if (winner) {
        await expect.poll(() => sends().length, {timeout:45_000}).toBe(testSize - 1);
        expect(sends().some(send => send.to === retried)).toBe(false);
        const retryAt = async () => (await recipients()).find(row => row.destination === retried)!.next_attempt_at as number;
        await expect.poll(retryAt).toBeGreaterThan(start + 60_000);
        await advanceTo(Math.max(await retryAt(), (await clock()).now) + 100);
        await site.control('/_golive/cron');
      }
      await expect.poll(async () => (await recipients()).filter(row => row.handed_off_at !== null).length, {timeout:45_000}).toBe(testSize);
      expect(Object.fromEntries(sends().map(send => [send.to, send.body.subject])))
        .toEqual(Object.fromEntries(assigned.map(row => [row.destination, subjects[row.subject_test_variant]])));
      if (winner) expect(edge.behavior.attempts.filter(attempt => attempt.to === retried).slice(-2).map(attempt => attempt.status)).toEqual([429,202]);

      const emissions = () => site.control('/_golive/emissions') as Promise<Array<{command:{kind:string;payload:{stepId:string}};completedQueues:string[]}>>;
      const replay = async () => {
        const jobs = await emissions();
        const job = jobs.findIndex(item => item.command.kind === 'campaign.dispatch' && item.command.payload.stepId === stepId);
        expect(job).toBeGreaterThanOrEqual(0);
        await site.control('/_golive/replay', {index:job,parallel:true});
        await expect.poll(async () => (await emissions())[job].completedQueues.length, {timeout:30_000}).toBeGreaterThan(jobs[job].completedQueues.length);
      };
      const messages = (variant: number) => sends().filter(send => send.body.subject === subjects[variant]);
      const leaderClicks = winner || missedWindow ? perSubject : 2;
      for (const message of messages(1).slice(0, leaderClicks)) await click(message);
      await click(messages(1)[0]); // Repeat clicks do not add another recipient.
      await click(messages(2)[0]);
      await click(messages(0)[0], 'Proofpoint URL scanner');
      await advanceTo(cutoff - 1, true);
      await replay();
      expect(sends()).toHaveLength(testSize);
      expect((await read()).results.steps[0].subjectTestResult).toBeUndefined();

      if (missedWindow) {
        // No dispatch job is due once the window expires. The cron must still
        // report the experiment using only evidence from before the cutoff.
        await advanceTo(Date.parse(sendByAt) + 1, true);
        await click(messages(0)[0]);
        await site.control('/_golive/cron');
        const decision = (await read()).results.steps[0].subjectTestResult as SubjectTestResult;
        expect(decision).toMatchObject({variant:plan.defaultVariant, reason:'underpowered',
          counts:[0, leaderClicks, 1].map((clicked, variant) => ({variant,accepted:perSubject,clicked}))});
        expect(decision.evidence!.requiredPerSubject).toBeGreaterThan(perSubject);
        expect(decision.evidence!.comparisons.every(comparison => comparison.lower > 0)).toBe(true);
        expect((await recipients()).filter(row => row.subject_test_variant === null).map(row => row.transport_disposition))
          .toEqual(Array(remainder).fill('skipped'));
        await replay();
        expect(sends()).toHaveLength(testSize);
        expect((await read()).results.steps[0].subjectTestResult).toEqual(decision);
        continue;
      }
      await advanceTo(cutoff, true);
      await click(messages(0)[0]); // At the cutoff, this click belongs only to campaign reporting.
      await Promise.all([site.control('/_golive/cron'), replay()]);
      await site.control('/_golive/clock', {hold:false});
      await expect.poll(async () => (await recipients()).filter(row => row.handed_off_at !== null).length, {timeout:45_000}).toBe(emails.length);
      const selected = winner ? 1 : 2;
      expect(sends().map(send => send.to).sort()).toEqual([...emails].sort());
      const originalTestMembers = new Set(assigned.map(row => row.destination));
      expect(sends().filter(send => !originalTestMembers.has(send.to)).map(send => send.body.subject)).toEqual(Array(remainder).fill(subjects[selected]));
      const rows = await recipients();
      expect(rows.map(row => [row.destination,row.subject_test_variant])).toEqual(frozen.map(row => [row.destination,row.subject_test_variant]));
      for (const row of rows) {
        expect(row.handed_off_at).toBeLessThan(row.subject_test_variant === null ? Date.parse(sendByAt) : cutoff);
        expect(row.handed_off_at >= cutoff).toBe(row.subject_test_variant === null);
      }

      const decision: SubjectTestResult = (await read()).results.steps[0].subjectTestResult;
      expect(decision).toMatchObject({
        variant:selected, reason:winner ? 'winner' : 'uncertain',
        counts:[0, leaderClicks, 1].map((clicked, variant) => ({variant,accepted:perSubject,clicked})),
        evidence:{method:'newcombe-bonferroni',leader:1},
      });
      const closest = decision.evidence!.comparisons.find(comparison => comparison.variant === 2)!;
      expect(closest.difference).toBe((leaderClicks - 1) / perSubject);
      expect(closest.upper).toBeGreaterThan(closest.difference);
      if (winner) expect(closest.lower).toBeGreaterThan(0);
      else expect(closest.lower).toBeLessThan(0);
      await replay();
      expect(sends()).toHaveLength(emails.length);
      expect((await read()).results.steps[0].subjectTestResult).toEqual(decision);

      if (!winner) await page.setViewportSize({width:390,height:844});
      await openPage(page, resultsUrl);
      const summary = page.getByRole('region',{name:'Subject-line test',exact:true});
      await expect(summary).toContainText(winner ? /winner/i : 'No reliable difference');
      await expect(summary).toContainText(subjects[selected]);
      await expect(summary).toContainText(/two-proportion/i);
      await expect(summary).toContainText(`${plan.minimumDetectableEffect} percentage points`);
      await expect(summary).toContainText(`${leaderClicks} of ${perSubject} accepted recipients clicked`);
      const comparisons = summary.getByRole('list',{name:'Click-rate differences and confidence intervals'});
      await expect(comparisons).toContainText(`+${100 * closest.difference} percentage points`);
      await expect(comparisons).toContainText(/confidence interval/i);
      if (winner) {
        winnerCampaignId = campaign.campaignId;
        const duplicate = await json(await site.call(`${api}/duplicate`,{method:'POST',cookie}),201);
        const template = await json(await site.call('/api/campaign-templates',{method:'POST',cookie,
          body:{name:'Garden experiment',revisionId:campaign.revisionId}}),201);
        const fromTemplate = await json(await site.call(`/api/campaign-templates/${template.id}/start`,{method:'POST',cookie}),201);
        for (const copy of [duplicate, fromTemplate]) {
          const detail = await json(await site.call(`/api/campaigns/${copy.campaignId}`,{cookie}),200);
          expect(detail.revision).toMatchObject({state:'draft', subjectTest:plan, subjectTestEndsAt:null,
            emailSubject:subjects[plan.defaultVariant]});
          expect(detail.results).toBeUndefined();
        }
        const author = await site.open('author@example.test','experiment-author');
        await json(await site.call('/api/operators/experiment-author/role',{method:'PUT',cookie,body:{role:'author'}}), 200);
        expect((await json(await site.call(api,{cookie:author}),200)).results.steps[0].subjectTestResult).toBeUndefined();
        expect((await json(await site.call(`${api}/review`,{cookie:author}),200)).results.steps[0].subjectTestResult).toBeUndefined();
        await json(await site.call(`${api}/results`,{cookie:author}),403);
      }
    }
    const followupSubject = 'More from the garden market';
    const followup = await json(await site.call(`/api/campaigns/${winnerCampaignId!}/followup`, {
      method:'POST',cookie,body:{subject:followupSubject,delayHours:1,metric:'click'},
    }),201);
    const followupDraft = await json(await site.call(`/api/campaigns/${followup.campaignId}`, {cookie}),200);
    expect(followupDraft.revision).toMatchObject({state:'draft',emailSubject:followupSubject,subjectTest:null});
    await restoreSubjectTests(site, cookie, edge, signer);
    expect(edge.unexpected).toEqual([]);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
