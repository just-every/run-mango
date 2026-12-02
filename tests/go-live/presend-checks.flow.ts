const width = 1440;
import { png } from '../support/images';
import { expect } from '@playwright/test';
import { providerEdge } from './edge';
import { eventSigner } from './sendgrid-events';
import { installation, json, sender, consent, confirmedContact, draftCampaign, approve, availableTransport } from './harness';
import { openPage, reloadPage } from '../support/navigation';
import { measureEmailSize, formatEmailSize } from '../../src/core/features/campaigns/email-size';



export const walk0 = async ({page}, info) => {
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await site.control('/_golive/sender-evidence');
    const upload=new FormData();upload.set('file',new File([png(100,100)],'garden.png',{type:'image/png'}));
    const {asset}=await json(await site.call('/api/campaign-assets',{method:'POST',cookie,raw:upload}),201);
    const named = 'ava@example.test', unnamed = 'reader@example.test';
    await confirmedContact(site, edge, cookie, named, 'Ava <b>Gardener</b> & Co');
    await confirmedContact(site, edge, cookie, unnamed, '');
    // Capture a third, independently known candidate without confirming it.
    const pending = ['synthetic-mango-31', 'example.test'].join(String.fromCharCode(64));
    await availableTransport(site);
    const captured = await json(await site.call('/api/contacts/consent', {method: 'POST', cookie,
      body: {...consent, contact: {email: pending, displayName: 'Pending gardener'}, occurredAt: new Date().toISOString()}}), 201);
    expect(captured).toMatchObject({contact: {email: pending, emailStatus: 'pending'}, confirmationRequired: true});
    const people = (await json(await site.call('/api/audience', {cookie}), 200)).contacts;
    const eligible = [named, unnamed].map(email => {
      const person = people.find((contact: any) => contact.email === email);
      expect(person).toMatchObject({email, emailStatus: 'subscribed'});
      return {email, id: person.id};
    });
    const addresses = [named, unnamed, pending];
    const expectedRule = {version: 1, operator: 'any', predicates: addresses.map(value =>
      ({sourceType: 'contact', field: 'email', comparator: 'eq', value}))};
    const clock = await site.control('/_golive/clock', {hold: true});
    const campaign = await draftCampaign(site, cookie, 'Garden preview checks', addresses, new Date(clock.now + 3600000));
    const path = `/api/campaign-revisions/${campaign.revisionId}`;
    const patch = (body: unknown) => site.call(path, {method: 'PATCH', cookie, body}).then(response => json(response, 200));
    const read = () => site.call(`/api/campaigns/${campaign.campaignId}`, {cookie}).then(response => json(response, 200));
    const review = async () => {await json(await site.call(`/api/campaigns/${campaign.campaignId}/checks`, {method: 'POST', cookie, body: {revisionId: campaign.revisionId}}),200);return read();};
    const acknowledge = (check: any, status = 200) => site.call(`/api/campaigns/${campaign.campaignId}/checks/${check.id}/acknowledge`, {
      method: 'POST', cookie, body: {revisionId: campaign.revisionId, findingIdentity: check.findingIdentity},
    }).then(response => json(response, status));
    // Two email steps distinguish eligible contacts from recipient-step counts.
    await patch({steps: [1, 2].map(hour => ({channel: 'email', timezone: 'Australia/Brisbane',
      scheduledAt: new Date(clock.now + hour * 3600000).toISOString(),
      sendByAt: new Date(clock.now + (hour + 2) * 3600000).toISOString(), whyThisTime: 'Owner chose this time'}))});
    await patch({emailSubject: 'Act now: your garden letter', preheader: 'For {{displayName | fallback: Garden friend}}',
      emailBody: '<h1>Your garden</h1><h3>Spring notes</h3><p>Hello {{displayName | fallback: Garden friend}}.</p>'
        + '<p style="color:#bbbbbb">Low contrast garden note.</p>'
        + `<img src="${asset.url}" width="100" height="100">`
        + `<img src="${asset.url}.png" width="100" height="100" alt="">`
        + '<p><a href="mailto:garden@example.test">Click here</a></p>'});
    const initial = (await read()).revision;
    const initialSize = measureEmailSize(initial, {publicBaseUrl: site.origin, openTrackingEnabled: true,values:{displayName:'Ava <b>Gardener</b> & Co'}});
    const targetBytes = 95 * 1024;
    const paddingBytes = targetBytes - initialSize.htmlBytes - '<p></p>'.length;
    const sentence = 'Seeds and garden notes. ';
    // Exercise the same byte threshold with text that wraps normally in both previews.
    const padding = sentence.repeat(Math.ceil(paddingBytes / sentence.length)).slice(0, paddingBytes - 1) + '.';
    await patch({emailBody: initial.emailBody + `<p>${padding}</p>`});
    const saved = (await read()).revision;
    const measured = measureEmailSize(saved, {publicBaseUrl: site.origin, openTrackingEnabled: true,values:{displayName:'Ava <b>Gardener</b> & Co'}});
    expect(measured.htmlBytes).toBe(targetBytes);
    const checked = await review();
    const advisories = checked.checks.filter((check: any) => check.status === 'advisory');
    for (const kind of ['image-alt', 'heading-order', 'link-text', 'spam-wording', 'size-advisory']) {
      const finding = advisories.find((check: any) => check.kind === `message.email-${kind}`);
      expect(finding, kind).toMatchObject({blocking: false});
      expect(finding.findingIdentity).toBeTruthy();
    }
    const alt = advisories.find((check: any) => check.kind === 'message.email-image-alt');
    expect(alt.detail).toContain('HTML body > img[1]');
    expect(alt.detail).not.toContain('img[2]');
    expect(advisories.find((check: any) => check.kind === 'message.email-heading-order').detail).toContain('HTML body > h3[1]');
    expect(advisories.find((check: any) => check.kind === 'message.email-link-text').detail).toContain('Click here');
    expect(advisories.find((check: any) => check.kind === 'message.email-spam-wording').detail).toContain('Email subject');
    const sizeFinding = advisories.find((check: any) => check.kind === 'message.email-size-advisory');
    expect(sizeFinding.detail).toContain(formatEmailSize(measured));
    for (const block of measured.largestBlocks.slice(0, 3)) expect(sizeFinding.detail).toContain(block.location);
    const blocker = checked.checks.find((check: any) => check.kind === 'message.content' && check.blocking);
    expect(blocker.detail).toContain('contrast');

    await page.context().addCookies([{name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url}]);
    await openPage(page, `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`);
    const altRow = page.locator('.check-list__item').filter({hasText: 'missing alt attribute'});
    await altRow.getByRole('button', {name: 'Acknowledge advisory', exact: true}).click();
    await expect(altRow).toContainText('Acknowledged by');
    for (const check of advisories.filter((check: any) => check.id !== alt.id)) await acknowledge(check);
    await json(await site.call(`/api/campaigns/${campaign.campaignId}/approve`, {method: 'POST', cookie,
      body: {revisionId: campaign.revisionId, idempotencyKey: 'contrast-still-blocks'}}), 409);
    expect(await site.count('recipient_steps')).toBe(0);
    expect(await site.count('campaign_approval_requests')).toBe(0);
    expect((await read()).revision.state).toBe('draft');

    // Correcting a blocker changes the exact saved revision and invalidates every prior acknowledgement.
    await patch({emailBody: saved.emailBody.replace('#bbbbbb', '#242821')});
    const corrected = await review();
    const currentAdvisories = corrected.checks.filter((check: any) => check.status === 'advisory');
    expect(currentAdvisories.every((check: any) => !check.acknowledgement)).toBe(true);
    expect(corrected.checks.filter((check: any) => check.blocking)).toEqual([]);
    const currentAlt = currentAdvisories.find((check: any) => check.kind === alt.kind);
    expect(await acknowledge({...currentAlt, findingIdentity: alt.findingIdentity}, 409)).toMatchObject({error: 'stale_finding'});

     {
      await page.setViewportSize({width, height: 1000});
      await reloadPage(page);
      await page.locator('.approval-checks').screenshot({path:info.outputPath(`presend-findings-${width}.png`)});
      await page.setViewportSize({width: 390, height: 1000});
      await page.locator('.approval-checks').screenshot({path:info.outputPath('presend-findings-390.png')});
      await page.setViewportSize({width, height: 1000});
      const email = page.locator('.message-preview--email');
      await email.getByText('Preview as a contact', {exact: true}).click();
      await email.getByLabel('Contact email or phone', {exact: true}).fill(named);
      await email.getByRole('button', {name: 'Find preview contact', exact: true}).click();
      const contactSelect = email.getByRole('combobox',{name:'Preview contact',exact:true});
      await expect(contactSelect.locator('option')).toHaveCount(2);
      await contactSelect.selectOption({index: 1});
      const body = page.frameLocator('iframe[title="Saved email preview"]').locator('body');
      await expect(body).toContainText('Hello Ava <b>Gardener</b> & Co.');
      await expect(body.locator('b')).toHaveCount(0);
      await expect(page.locator('.message-preview--plain')).toContainText('Hello Ava <b>Gardener</b> & Co.');
      await expect(email).toContainText('Preheader: For Ava <b>Gardener</b> & Co');
      await email.getByRole('button', {name: 'Mobile email', exact: true}).click();
      await expect(email.locator('.email-preview-frame')).toHaveClass(/--mobile/);
      await email.getByRole('button', {name: 'Dark approximation', exact: true}).click();
      await email.screenshot({path: info.outputPath(`contact-dark-mobile-${width}.png`)});
      await email.getByRole('button', {name: 'Desktop email', exact: true}).click();
      await email.getByRole('button', {name: 'Light mode', exact: true}).click();
      await expect(body).toContainText('Hello Ava <b>Gardener</b> & Co.');
      await email.screenshot({path: info.outputPath(`contact-light-desktop-${width}.png`)});
      await email.getByLabel('Contact email or phone', {exact: true}).fill(unnamed);
      await email.getByRole('button', {name: 'Find preview contact', exact: true}).click();
      await expect(contactSelect.locator('option')).toHaveCount(2);
      await contactSelect.selectOption({index: 1});
      await expect(body).toContainText('Hello Garden friend.');
      await expect(page.locator('.message-preview--plain')).toContainText('Hello Garden friend.');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    for (const check of currentAdvisories) await acknowledge(check);
    const approval = await approve(site, cookie, campaign);
    expect(approval).toMatchObject({status: 'scheduled', idempotent: false, revisionDigest: expect.stringMatching(/^[a-f0-9]{64}$/)});
    const approved = await read();
    expect(approved.campaign).toMatchObject({id: campaign.campaignId, state: 'scheduled', activeRevisionId: campaign.revisionId});
    expect(approved.revision).toMatchObject({id: campaign.revisionId, state: 'approved',
      emailBody: corrected.revision.emailBody, contentDigest: approval.revisionDigest, approvedByOperatorId: 'go-live-owner'});
    expect(approved.revision.approvedAt).toBe(new Date(clock.now).toISOString());
    const approvalRecords = () => site.rows(`SELECT * FROM campaign_approval_requests WHERE campaign_id='${campaign.campaignId}'`);
    const records = await approvalRecords();
    expect(records).toEqual([expect.objectContaining({idempotency_key: `approve-${campaign.revisionId}`,
      campaign_id: campaign.campaignId, revision_id: campaign.revisionId, revision_digest: approval.revisionDigest,
      operator_id: 'go-live-owner', approved_at: clock.now, created_at: clock.now})]);
    const expectedCounts = {candidateCount: addresses.length, excludedCount: 1, eligibleCount: eligible.length};
    const expectedExclusions = {'email-pending': 1};
    expect(approved.audienceState).toBe('saved');
    expect(approved.audience).toMatchObject({...expectedCounts, asOfAt: new Date(clock.now).toISOString()});
    expect(JSON.parse(approved.audience.exclusions)).toEqual(expectedExclusions);
    expect(JSON.parse(approved.revision.inclusionRuleJson)).toEqual(expectedRule);
    expect(JSON.parse(approved.revision.exclusionRulesJson)).toEqual([]);
    expect(approved.steps.map((step: any) => step.channel)).toEqual(['email', 'email']);
    expect(approved.audienceChannelCounts).toEqual([expect.objectContaining({channel: 'email',
      recipientStepCount: eligible.length * 2, eligibleContactCount: eligible.length, fallbackContactCount: 1})]);
    const snapshotRows = () => site.rows(`SELECT * FROM campaign_audiences WHERE revision_id='${campaign.revisionId}'`);
    const channelRows = () => site.rows(`SELECT * FROM campaign_audience_channel_counts WHERE audience_id='${approved.audience.id}' ORDER BY channel`);
    const candidateRows = () => site.rows(`SELECT * FROM campaign_revision_candidates WHERE revision_id='${campaign.revisionId}' ORDER BY contact_id`);
    const recipientRows = () => site.rows(`SELECT * FROM recipient_steps WHERE revision_id='${campaign.revisionId}' ORDER BY contact_id, step_id`);
    const dispatchEmissions = async () => (await site.control('/_golive/emissions'))
      .filter((item: any) => item.command.kind === 'campaign.dispatch' && item.command.payload.campaignId === campaign.campaignId);
    const storedSnapshot = await snapshotRows(), storedChannels = await channelRows();
    const frozen = await candidateRows(), recipients = await recipientRows(), emissions = await dispatchEmissions();
    expect(storedSnapshot).toEqual([expect.objectContaining({id: approved.audience.id, revision_id: campaign.revisionId,
      as_of_at: clock.now, candidate_count: addresses.length, excluded_count: 1, eligible_count: eligible.length})]);
    expect(JSON.parse(storedSnapshot[0].exclusions)).toEqual(expectedExclusions);
    expect(storedChannels).toEqual([expect.objectContaining({id: approved.audienceChannelCounts[0].id,
      channel: 'email', recipient_step_count: eligible.length * 2, eligible_contact_count: eligible.length, fallback_contact_count: 1})]);
    expect(frozen.map(row => row.contact_id)).toEqual(eligible.map(person => person.id).sort());
    expect(recipients.map(row => ({contact: row.contact_id, destination: row.destination, step: row.step_id,
      channel: row.channel, disposition: row.transport_disposition, attempts: row.attempt_count})))
      .toEqual(eligible.flatMap(person => approved.steps.map((step: any) => ({contact: person.id, destination: person.email,
        step: step.id, channel: 'email', disposition: 'queued', attempts: 0})))
        .sort((left, right) => left.contact.localeCompare(right.contact) || left.step.localeCompare(right.step)));
    expect(emissions.map((item: any) => item.command.payload.stepId).sort()).toEqual(approved.steps.map((step: any) => step.id).sort());
    const marketingSends = () => edge.sends.filter(send => send.body.headers?.['List-Unsubscribe']);
    expect(marketingSends()).toEqual([]);
    const assertUnchanged = async () => {
      const reopened = await read();
      expect(reopened.campaign).toEqual(approved.campaign);
      expect(reopened.revision).toEqual(approved.revision);
      expect(reopened.audience).toEqual(approved.audience);
      expect(reopened.audienceChannelCounts).toEqual(approved.audienceChannelCounts);
      expect(await approvalRecords()).toEqual(records);
      expect(await snapshotRows()).toEqual(storedSnapshot);
      expect(await channelRows()).toEqual(storedChannels);
      expect(await candidateRows()).toEqual(frozen);
      expect(await recipientRows()).toEqual(recipients);
      expect(await dispatchEmissions()).toEqual(emissions);
      expect(marketingSends()).toEqual([]);
    };
    // Replaying approval and attempting an edit cannot replace the approved revision or its authority record.
    expect(await approve(site, cookie, campaign)).toEqual({...approval, idempotent: true});
    expect(await json(await site.call(path, {method: 'PATCH', cookie, body: {emailSubject: 'Changed after approval'}}), 409))
      .toMatchObject({error: 'revision_not_draft'});
    expect((await read()).revision).toEqual(approved.revision);
    expect(await approvalRecords()).toEqual(records);
     {
      await page.setViewportSize({width,height:1000});
      await openPage(page,`${site.runtime.url}/app/campaigns/${campaign.campaignId}`);
      // Root hydration precedes this page's independent campaign-data request.
      await expect(page.getByRole('region',{name:'Saved revision previews',exact:true})).toBeVisible({timeout:30000});
      const email=page.locator('.message-preview--email');
      await expect(email.getByRole('button',{name:'Dark approximation',exact:true})).toBeVisible();
      await expect(page.frameLocator('iframe[title="Saved email preview"]').locator('body')).toContainText('Hello Alex Example.');
      const snapshot = page.locator('.audience-snapshot');
      const formattedAsOf = await page.evaluate(at => new Intl.DateTimeFormat('en-AU',
        {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(at)), clock.now);
      const expectedSummary = 'Contacts matching any of these conditions: '
        + addresses.map(address => `Email address is "${address}"`).join('; ') + '. No additional exclusions.';
      const inspectSnapshot = async () => {
        await expect(snapshot.getByRole('heading', {level: 2})).toHaveText(`Saved ${formattedAsOf}`);
        await expect(snapshot.getByLabel('Saved audience rule', {exact: true})).toHaveText(expectedSummary);
        for (const [label, count] of [['Candidates', addresses.length], ['Excluded', 1], ['Eligible contacts', eligible.length]] as const) {
          await expect(snapshot.locator('dl > div').filter({has: page.getByText(label, {exact: true})}).locator('dd')).toHaveText(String(count));
        }
        const channels = snapshot.getByLabel('Saved channel step counts', {exact: true}).locator('p').filter({has: page.locator('strong')});
        await expect(channels).toHaveCount(1);
        await expect(channels.locator('span')).toHaveText('Email');
        await expect(channels.locator('strong')).toHaveText(String(eligible.length * 2));
        const exclusions = snapshot.getByLabel('Saved audience exclusions', {exact: true}).locator('p').filter({has: page.locator('strong')});
        await expect(exclusions).toHaveCount(Object.keys(expectedExclusions).length);
        await expect(exclusions.locator('span')).toHaveText('Email Pending');
        await expect(exclusions.locator('strong')).toHaveText('1');
      };
      await inspectSnapshot();
      await assertUnchanged();
      await reloadPage(page);
      await inspectSnapshot();
      await assertUnchanged();
      await snapshot.screenshot({path: info.outputPath(`approved-audience-${width}.png`)});
      await email.screenshot({path:info.outputPath(`approved-preview-${width}.png`)});
      await page.setViewportSize({width: 390, height: 1000});
      await snapshot.screenshot({path: info.outputPath('approved-audience-390.png')});
      await email.screenshot({path:info.outputPath('approved-preview-390.png')});
      await reloadPage(page);
      await assertUnchanged();
      await page.setViewportSize({width, height: 1000});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  } finally { await site.runtime.close(); await edge.close(); }
};
