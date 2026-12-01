import {expect, test} from '@playwright/test';
import {openPage, reloadPage} from '../support/navigation';
import {providerEdge} from './edge';
import {eventSigner} from './sendgrid-events';
import {approve, availableTransport, confirmedContact, dispatch, draftCampaign, installation, json, sender} from './harness';

test('[BUILD-005] a saved newsletter previews and sends the matching block in both email parts', async ({page}) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:sender}),200);
    await site.control('/_golive/sender-evidence');
    const vip = 'vip-reader@example.test', regular = 'regular-reader@example.test';
    await confirmedContact(site,edge,cookie,vip,'VIP reader');
    await confirmedContact(site,edge,cookie,regular,'Regular reader');
    const findContact = async (email:string) => (await json(await site.call('/api/contacts/search?address='+encodeURIComponent(email),{cookie}),200)).contacts[0];
    const vipContact = await findContact(vip), regularContact = await findContact(regular);
    const property = 'reader_tier';
    await json(await site.call('/api/settings/properties',{method:'POST',cookie,body:{key:property,label:'Reader tier',type:'text'}}),201);
    await json(await site.call('/api/contacts/'+vipContact.id+'/properties',{method:'PUT',cookie,body:{fields:{[property]:'VIP'}}}),200);
    await json(await site.call('/api/contacts/'+regularContact.id+'/properties',{method:'PUT',cookie,body:{fields:{[property]:'regular'}}}),200);
    const segment = await json(await site.call('/api/audience/segments',{method:'POST',cookie,body:{
      name:'VIP readers',inclusionRuleJson:JSON.stringify({version:1,operator:'all',predicates:[
        {sourceType:'contact',field:'property',property,comparator:'eq',value:'VIP'},
      ]}),exclusionRulesJson:'[]',
    }}),201);
    const incompatible = await json(await site.call('/api/audience/segments',{method:'POST',cookie,body:{
      name:'Named readers',inclusionRuleJson:JSON.stringify({version:1,operator:'all',predicates:[
        {sourceType:'contact',field:'email',comparator:'eq',value:vip},
      ]}),exclusionRulesJson:'[]',
    }}),201);

    const clock = await site.control('/_golive/clock');
    const due = new Date(clock.now+3600000);
    const campaign = await draftCampaign(site,cookie,'Garden invitations',[vip,regular],due);
    const [name, value] = cookie.split('=');
    await page.context().addCookies([{name,value,url:site.runtime.url}]);
    await openPage(page,`${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`);

    const primary = 'Your VIP garden invitation';
    const fallback = 'Our next public garden day';
    const hidden = 'VIP garden tour details';
    const personalisedFallback = '<garden sponsor>';
    const personalisation = `${primary}, {{vip_title | fallback: "${personalisedFallback}"}}.`;
    const revisionPath = `/api/campaign-revisions/${campaign.revisionId}`;
    await page.getByRole('button',{name:'Block builder',exact:true}).click();
    await page.getByRole('button',{name:'Add block',exact:true}).click();
    const audience = page.getByRole('group',{name:'Block audience'});
    await page.getByRole('textbox',{name:'Block text',exact:true}).fill(personalisation);
    await audience.getByRole('checkbox').check();
    await audience.getByLabel('Block condition 1 field',{exact:true}).selectOption('contact:property');
    await audience.getByLabel('Block condition 1 property name',{exact:true}).fill(property);
    await audience.getByLabel('Block condition 1 value',{exact:true}).fill('VIP');
    await audience.getByLabel('Fallback text (optional)',{exact:true}).fill(fallback);
    await page.getByRole('spinbutton',{name:'Mobile font size',exact:true}).fill('18');
    await page.getByRole('button',{name:'Add block',exact:true}).click();
    await page.getByRole('textbox',{name:'Block text',exact:true}).fill(hidden);
    await audience.getByRole('checkbox').check();
    const segmentPicker = audience.getByLabel('Copy rules from a saved segment');
    await expect(segmentPicker.locator('option').filter({hasText:incompatible.segment.name})).toHaveJSProperty('disabled',true);
    await segmentPicker.selectOption(segment.segment.id);
    await page.getByRole('button',{name:'Save full draft',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Draft saved.'})).toBeVisible();
    const reviewPath = `/api/campaigns/${campaign.campaignId}/review`;
    await reloadPage(page);
    await page.getByRole('button',{name:'Block builder',exact:true}).click();
    await page.getByRole('button',{name:/^Block 2: text/}).click();
    await expect(audience.getByLabel('Fallback text (optional)',{exact:true})).toHaveValue(fallback);
    await expect(page.getByRole('textbox',{name:'Block text',exact:true})).toHaveValue(personalisation);

    const html = page.frameLocator('iframe[title="Saved email preview"]').locator('body');
    const plain = page.locator('.message-preview--plain .preview-plain-text');
    await page.getByText('Preview conditional branches',{exact:true}).click();
    await page.getByLabel('Conditional block 1',{exact:true}).selectOption('match');
    await expect(html).toContainText(primary);
    await expect(plain).toContainText(primary);
    await page.getByText('Preview conditional branches',{exact:true}).click();
    await page.getByText('Preview as a contact',{exact:true}).click();
    for (const [contact, match, other] of [[vipContact,primary,fallback],[regularContact,fallback,primary]] as const) {
      await page.getByLabel('Contact email or phone',{exact:true}).fill(contact.email);
      await page.getByRole('button',{name:'Find preview contact',exact:true}).click();
      await page.getByLabel('Preview contact',{exact:true}).selectOption(contact.id);
      for (const part of [html,plain]) {
        await expect(part).toContainText(match);
        await expect(part).not.toContainText(other);
        if (contact.id === vipContact.id) {
          await expect(part).toContainText(hidden);
          await expect(part).toContainText(personalisedFallback);
        }
        else await expect(part).not.toContainText(hidden);
      }
    }

    const saved = (await json(await site.call(reviewPath,{cookie}),200)).revision;
    const reviewed = await json(await site.call(`/api/campaigns/${campaign.campaignId}/checks`,{method:'POST',cookie,body:{revisionId:campaign.revisionId}}),200);
    expect(reviewed.channelCounts).toEqual([{channel:'email',eligibleContactCount:2,fallbackContactCount:1,recipientStepCount:2}]);
    const previewPath = `${revisionPath}/conditional-preview?contactId=${vipContact.id}&updatedAt=${Date.parse(saved.updatedAt)}`;
    await json(await site.call(previewPath),401);
    const restricted = await site.open('reader-analyst@example.test','reader-analyst');
    await json(await site.call('/api/operators/reader-analyst/role',{method:'PUT',cookie,body:{role:'analyst'}}),200);
    await json(await site.call(previewPath,{cookie:restricted}),403);
    const masked = await json(await site.call(reviewPath,{cookie:restricted}),200);
    expect(masked.revision.emailBody).toContain('The spring beds are in.');
    for (const privateValue of [property, primary, fallback, hidden, 'data-mango-condition']) {
      expect(JSON.stringify(masked)).not.toContain(privateValue);
    }
    const invalid = saved.emailBody.replace(primary,'{{physical_address}}');
    const marker = saved.emailBody.match(/data-mango-condition="[^"]+"/)?.[0];
    expect(marker).toBeDefined();
    const ambiguous = `<body ${marker!.replace('data-mango-condition', 'DATA-MANGO-CONDITION')}><p>${primary}</p></body>`;
    for (const emailBody of [invalid, ambiguous]) {
      const refused = await json(await site.call(revisionPath,{method:'PATCH',cookie,body:{emailBody}}),400);
      expect(refused.error).toBe('invalid_conditional_email');
    }
    const reusable = await json(await site.call('/api/reusable-email-blocks',{method:'POST',cookie,body:{
      name:'Private invitation',block:{html:`<p ${marker}>${primary}</p>`},
    }}),409);
    expect(reusable.error).toBe('reusable_block_conflict');
    await availableTransport(site);
    const testAddress = 'conditional-test@example.test';
    await json(await site.call(`/api/campaigns/${campaign.campaignId}/test-send`,{method:'POST',cookie,body:{
      revisionId:campaign.revisionId,channel:'email',to:testAddress,
    }}),200);
    const testParts = edge.sends.find(send=>send.to===testAddress)?.body.content;
    expect(testParts?.map((part:{type:string})=>part.type).sort()).toEqual(['text/html','text/plain']);
    for (const {value} of testParts) {
      expect(value).toContain(fallback);
      expect(value).not.toContain(primary);
      expect(value).not.toContain(hidden);
    }
    expect((await approve(site,cookie,campaign)).status).toBe('scheduled');
    await site.control('/_golive/clock',{advanceMs:3600001,hold:false});
    expect(await dispatch(site,campaign.campaignId,due)).toEqual([regular,vip].map(email=>expect.objectContaining({email,transport_disposition:'accepted'})));

    for (const [email, match, other] of [[vip,primary,fallback],[regular,fallback,primary]]) {
      const message = edge.sends.find(send=>send.to===email && send.body.headers?.['List-Unsubscribe']);
      expect(message?.body.content.map((part:{type:string})=>part.type).sort()).toEqual(['text/html','text/plain']);
      for (const {type,value} of message!.body.content) {
        expect(value).toContain(match);
        expect(value).not.toContain(other);
        expect(value).not.toContain('data-mango-condition');
        if (email === vip) {
          expect(value).toContain(hidden);
          expect(value).toContain(type === 'text/html' ? '&lt;garden sponsor&gt;' : personalisedFallback);
          if (type === 'text/html') expect(value).toContain('data-mango-mobile');
        } else {
          expect(value).not.toContain(hidden);
          expect(value).not.toContain(personalisedFallback);
          expect(value).not.toContain('data-mango-mobile');
        }
      }
    }
    await site.control('/_golive/cron');
    const publication = await json(await site.call(`/api/campaigns/${campaign.campaignId}/publications`,{method:'POST',cookie,body:{revisionId:campaign.revisionId}}),201);
    const issue = await json(await site.call(`/archive/data/${publication.id}`),200);
    expect(issue.body).toContain('The spring beds are in.');
    for (const privateValue of [primary,fallback,hidden,property]) expect(issue.body).not.toContain(privateValue);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
