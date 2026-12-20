import {expect,test} from '@playwright/test';

import {archiveRecords,stageArchive,transferRequest} from '../portability/flows';
import {hydrated,openPage} from '../support/navigation';
import {providerEdge} from './edge';
import {availableTransport,consent,draftCampaign,installation,json,sender} from './harness';
import {eventSigner} from './sendgrid-events';

test('[OPER-005] a second operator approves the exact saved campaign from the request',async ({browser}) => {
  const edge = await providerEdge();
  const site = await installation(edge,eventSigner(),{managed:'connected'});
  const ownerBrowser = await browser.newContext();
  const editorBrowser = await browser.newContext();
  const emailBrowser = await browser.newContext();
  ownerBrowser.setDefaultTimeout(20_000);
  editorBrowser.setDefaultTimeout(20_000);
  emailBrowser.setDefaultTimeout(20_000);
  try {
    const ownerEmail = 'owner@example.test';
    const owner = await site.open(ownerEmail);
    const editor = await site.open('editor@example.test','campaign-editor');
    await json(await site.call('/api/operators/campaign-editor/role',{method:'PUT',cookie:owner,body:{role:'admin'}}),200);
    const settings = '/api/settings/campaign-approval';
    await json(await site.call(settings,{method:'PUT',cookie:editor,body:{enabled:true}}),403);

    await json(await site.call('/api/settings/sender',{method:'PUT',cookie:owner,body:sender}),200);
    await ownerBrowser.setExtraHTTPHeaders({Cookie:owner});
    await editorBrowser.setExtraHTTPHeaders({Cookie:editor});
    const settingsPage = await ownerBrowser.newPage();
    await openPage(settingsPage,site.runtime.url+'/app/settings');
    await expect(settingsPage.getByRole('checkbox',{name:'Allow fixed-time subject tests'})).not.toBeChecked();
    await expect(settingsPage.getByRole('checkbox',{name:'Allow retrospective review without a pre-send mark'})).not.toBeChecked();
    await json(await site.call(settings,{method:'PUT',cookie:editor,body:{
      delegation:{subjectTests:true,retrospective:true},expectedId:'disabled',
    }}),403);
    const policy = settingsPage.getByRole('checkbox',{name:/two-person campaign approval/i});
    await expect(policy).toBeEnabled();
    await expect(policy).not.toBeChecked();
    const [changed] = await Promise.all([
      settingsPage.waitForResponse(r => new URL(r.url()).pathname===settings && r.request().method()==='PUT'),
      policy.click(),
    ]);
    expect(changed.status(),await changed.text()).toBe(200);
    await expect(policy).toBeChecked();

    await site.control('/_golive/sender-evidence');
    const reader = 'reader@example.test';
    await availableTransport(site);
    await json(await site.call('/api/contacts/consent',{method:'POST',cookie:owner,body:{
      ...consent,contact:{email:reader,displayName:'Newsletter Reader'},occurredAt:new Date().toISOString(),
    }}),201);
    const confirmation = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(edge.relaySends.at(-1)!.body.text)![0];
    expect((await fetch(site.local(confirmation),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:'confirm=true'})).status).toBe(200);
    const name = 'Planting notes';
    const scheduled = new Date((await site.control('/_golive/clock')).now+2*3600_000);
    // The reviewer creates the draft. Who last saved it, rather than its
    // creator or requester role, determines who may approve it.
    const campaign = await draftCampaign(site,owner,name,[reader],scheduled);
    const api = `/api/campaigns/${campaign.campaignId}`;
    const reviewPath = `/app/campaigns/${campaign.campaignId}/review`;
    const draftPath = `/api/campaign-revisions/${campaign.revisionId}`;
    const saved = async (emailBody:string) => {
      const result = await json(await site.call(draftPath,{method:'PATCH',cookie:editor,body:{emailBody}}),200);
      return Date.parse(result.revision.updatedAt);
    };
    const tryApprove = (cookie:string,savedAt:number) => site.call(api+'/approve',{method:'POST',cookie,
      body:{revisionId:campaign.revisionId,savedAt,idempotencyKey:crypto.randomUUID()}});
    const request = (savedAt:number) => site.call(api+'/request-approval',{method:'POST',cookie:editor,
      body:{revisionId:campaign.revisionId,savedAt}});
    const inbox = async (cookie:string) => (await json(await site.call('/api/campaign-approval-requests',{cookie}),200)).requests;
    const mailLink = (index:number) => {
      const message = edge.sends[index];
      expect(message.to).toBe(ownerEmail);
      const text = message.body.content.find((part:{type:string}) => part.type==='text/plain').value;
      return new URL(/https:\/\/\S+/.exec(text)![0]);
    };

    const firstSave = await saved('<p>Plant the first batch this week.</p>');
    const denied = await json(await tryApprove(editor,firstSave),409);
    expect(denied.detail).toMatch(/different operator/i);
    expect((await json(await site.call(api,{cookie:owner}),200)).campaign.state).toBe('draft');

    const editPage = await editorBrowser.newPage();
    await openPage(editPage,site.runtime.url+reviewPath);
    await expect(editPage.getByRole('button',{name:'Approve & schedule'})).toBeDisabled();
    const firstMail = edge.sends.length;
    const relayBeforeApproval = edge.relaySends.length;
    const refusedRequest = await json(await site.call(api+'/request-approval',{method:'POST',cookie:owner,
      body:{revisionId:campaign.revisionId,savedAt:firstSave}}),409);
    expect(refusedRequest.error).toBe('editor_required');
    await availableTransport(site);
    await editPage.getByRole('button',{name:'Request approval'}).click();
    await expect.poll(()=>edge.sends.length).toBe(firstMail+1);
    const oldLink = mailLink(firstMail);
    expect(oldLink.searchParams.get('revisionId')).toBe(campaign.revisionId);
    expect(oldLink.searchParams.get('savedAt')).toBe(String(firstSave));
    expect(await inbox(editor)).toEqual([]);

    const lastSave = await saved('<p>Plant the second batch next week.</p>');
    expect(lastSave).toBeGreaterThan(firstSave);
    await json(await site.call(settings,{method:'PUT',cookie:owner,body:{enabled:false}}),200);
    await site.control('/_golive/barrier',{action:'arm',point:'approval',identity:campaign.revisionId});
    const racedApproval = tryApprove(editor,lastSave);
    try {
      await expect.poll(async () => (await site.control('/_golive/barrier',{action:'status'}))?.waiting).toBe(true);
      await json(await site.call(settings,{method:'PUT',cookie:owner,body:{enabled:true}}),200);
    } finally {
      await site.control('/_golive/barrier',{action:'release'});
    }
    await json(await racedApproval,409);
    await json(await tryApprove(owner,firstSave),409);
    await json(await request(firstSave),409);
    expect(await inbox(owner)).toEqual([]);
    const reviewPage = await ownerBrowser.newPage();
    await openPage(reviewPage,site.local(oldLink.href));
    await expect(reviewPage.getByRole('button',{name:'Approve & schedule'})).toHaveCount(0);
    await expect(reviewPage.getByRole('link',{name:/current campaign review/i})).toBeVisible();

    await availableTransport(site);
    edge.behavior.refuse(ownerEmail,400,1);
    const rejected = await json(await request(lastSave),200);
    expect(rejected).toMatchObject({emailPending:false,emailUnconfirmed:true});
    expect(edge.sends).toHaveLength(firstMail+1);
    await availableTransport(site);
    const accepted = await json(await request(lastSave),200);
    expect(accepted).toMatchObject({emailPending:false,emailUnconfirmed:false});
    await json(await request(lastSave),200);
    expect(edge.sends).toHaveLength(firstMail+2);
    expect(edge.relaySends).toHaveLength(relayBeforeApproval);
    const newLink = mailLink(firstMail+1);
    expect(newLink.searchParams.get('savedAt')).toBe(String(lastSave));

    await openPage(reviewPage,site.runtime.url+'/app');
    const notification = reviewPage.getByRole('region',{name:/campaigns requested for your approval/i}).getByRole('link',{name});
    await expect(notification).toHaveAttribute('href',newLink.pathname+newLink.search);
    await notification.click();
    await hydrated(reviewPage);
    await expect(reviewPage.frameLocator('iframe[title="Saved email preview"]').locator('body')).toContainText('Plant the second batch next week.');

    await availableTransport(site);
    const emailReview = await emailBrowser.newPage();
    await openPage(emailReview,site.local(newLink.href));
    expect(new URL(emailReview.url()).searchParams.get('returnTo')).toBe(newLink.pathname+newLink.search);
    const beforeSignIn = edge.relaySends.length;
    await emailReview.getByLabel('Email address').fill(ownerEmail);
    await emailReview.getByRole('button',{name:'Email sign-in link'}).click();
    await expect.poll(() => edge.relaySends.length).toBe(beforeSignIn+1);
    const signInLink = /https:\/\/\S+/.exec(edge.relaySends[beforeSignIn].body.text)![0];
    await emailReview.goto(site.local(signInLink));
    const [signInConfirmation] = await Promise.all([
      emailReview.waitForResponse(r => new URL(r.url()).pathname==='/auth/confirm' && r.request().method()==='POST'),
      emailReview.getByRole('button',{name:'Confirm',exact:true}).click(),
    ]);
    expect(signInConfirmation.status()).toBe(303);
    expect((await signInConfirmation.allHeaders()).location).toBe(newLink.pathname+newLink.search);
    await hydrated(emailReview);
    await expect(emailReview.frameLocator('iframe[title="Saved email preview"]').locator('body')).toContainText('Plant the second batch next week.');
    await reviewPage.getByRole('button',{name:'Approve & schedule'}).click();
    const [approved] = await Promise.all([
      reviewPage.waitForResponse(r => new URL(r.url()).pathname===api+'/approve'),
      reviewPage.getByRole('alertdialog').getByRole('button',{name:'Approve & schedule'}).click(),
    ]);
    expect(approved.status(),await approved.text()).toBe(200);
    await expect(reviewPage).toHaveURL(/\/scheduled$/);
    const scheduledCampaign = await json(await site.call(api,{cookie:owner}),200);
    expect(scheduledCampaign.campaign).toMatchObject({state:'scheduled',activeRevisionId:campaign.revisionId});
    expect(scheduledCampaign.revision.approvedByOperatorId).toBe('go-live-owner');
    expect(await inbox(owner)).toEqual([]);
  } finally {
    await Promise.all([ownerBrowser.close(),editorBrowser.close(),emailBrowser.close()]);
    await site.runtime.close();
    await edge.close();
  }
});

test('[DATA-001][OPER-004] restore keeps approval history without reviving source mail jobs', async () => {
  const edge = await providerEdge();
  const signer = eventSigner();
  const source = await installation(edge,signer,{managed:'connected'});
  let target: Awaited<ReturnType<typeof installation>> | undefined;
  try {
    const ownerEmail = 'owner@example.test';
    const owner = await source.open(ownerEmail);
    const editor = await source.open('editor@example.test','restore-campaign-editor');
    const settings = '/api/settings/campaign-approval';
    await json(await source.call('/api/settings/sender',{method:'PUT',cookie:owner,body:sender}),200);
    await json(await source.call(settings,{method:'PUT',cookie:owner,body:{enabled:true}}),200);
    const {campaignId,revisionId} = await json(await source.call('/api/campaigns',{method:'POST',cookie:editor,body:{}}),201);
    const {revision} = await json(await source.call(`/api/campaigns/${campaignId}/review`,{cookie:editor}),200);
    const savedAt = Date.parse(revision.updatedAt);
    edge.behavior.refuse(ownerEmail,429,1,1);
    const pending = await json(await source.call(`/api/campaigns/${campaignId}/request-approval`,
      {method:'POST',cookie:editor,body:{revisionId,savedAt}}),200);
    expect(pending).toMatchObject({emailPending:true,emailUnconfirmed:false});
    const notices = await source.rows('SELECT status FROM campaign_approval_notices');
    expect(notices).toEqual([{status:'pending'}]);

    const records = await archiveRecords(source,owner);
    expect(records[0].excludedTables).toContain('campaign_approval_notices');
    const archived = records.filter(record => record.kind==='part').flatMap(part => part.items);
    const policyRow = archived.find(row => row.kind==='row' && row.table==='campaign_approval_policy').row;
    const revisionRow = archived.find(row => row.kind==='row' && row.table==='campaign_revisions' && row.row.id===revisionId).row;
    const requestRow = archived.find(row => row.kind==='row' && row.table==='lifecycle_audit_entries'
      && row.row.entity_id===revisionId && row.row.action==='campaign.approval-requested').row;
    expect(archived.some(row => row.kind==='row' && row.table==='campaign_approval_notices')).toBe(false);

    target = await installation(edge,signer,{managed:'connected',origin:'https://restored-campaign.example.test',token:source.runtime.token,restore:true});
    const destination = {...target,cookie:await target.open('restored-owner@example.test','go-live-owner')};
    const job = await stageArchive(destination,records);
    const {contentHash,archiveHash} = records.at(-1);
    const {sourceIdentity,epoch,journal} = records[0];
    await json(await transferRequest(destination,`imports/${job}/finalize`,{contentHash,archiveHash,
      laterJournal:{sourceIdentity,epoch,journal}}),200);
    expect(await destination.rows('SELECT * FROM campaign_approval_policy')).toEqual([policyRow]);
    expect(await destination.rows('SELECT * FROM campaign_revisions')).toEqual([revisionRow]);
    expect(await destination.rows("SELECT * FROM lifecycle_audit_entries WHERE action='campaign.approval-requested'")).toEqual([requestRow]);
    expect(await destination.count('campaign_approval_notices')).toBe(0);

    await source.control('/_golive/clock',{advanceMs:120_000});
    await source.control('/_golive/cron');
    expect(edge.sends.map(mail => mail.to)).toEqual([ownerEmail]);
    await source.control('/_golive/cron');
    expect(edge.sends.map(mail => mail.to)).toEqual([ownerEmail]);
  } finally {
    await Promise.all([target?.runtime.close(),source.runtime.close()]);
    await edge.close();
  }
});
