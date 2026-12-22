import {createHmac} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,type Page} from '@playwright/test';
import {providerEdge} from './edge';
import {resendWebhookSecret} from './resend-bindings';
import {eventSigner} from './sendgrid-events';
import {approve,availableTransport,consent,draftCampaign,installation,json,sender} from './harness';

const hour=3600000;

/** A new owner's Resend installation: deploy.json's own values and no provider evidence.
 * One answer is lost. One copy is refused, then misses its deadline before the retry. */
export async function resendShippedSettings(page:Page) {
  const edge=await providerEdge(),signer=eventSigner(),directory=await mkdtemp(join(tmpdir(),'mango-resend-shipped-'));
  const options={token:crypto.randomUUID(),stateDirectory:join(directory,'state'),mailProvider:'resend' as const,resendCoverage:'shipped' as const};
  let site=await installation(edge,signer,options);
  try {
    let cookie=await site.open();
    await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:sender}),200);
    await site.control('/_golive/sender-evidence');
    const lost='lost-answer@example.test',refused='refused-once@example.test',steady='steady@example.test';
    const readers=[lost,refused,steady];
    for(const email of readers) {
      await availableTransport(site);
      await json(await site.call('/api/contacts/consent',{method:'POST',cookie,body:{...consent,contact:{email,displayName:email},occurredAt:new Date().toISOString()}}),201);
      const sent=edge.resend.sends.findLast(send=>send.body.to[0]===email)!;
      const link=/https:\/\/\S+\/consent\/confirm\/\S+/.exec(sent.body.text)![0];
      expect((await fetch(site.local(link),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'})).status).toBe(200);
    }
    const issue=await draftCampaign(site,cookie,'First issue',readers,new Date(Date.now()-1000));
    const requests=()=>edge.resend.attempts.filter(send=>send.body.headers?.['List-Unsubscribe']).map(send=>send.body.to[0]).sort();
    const copies=()=>site.rows(`SELECT transport_disposition,skip_reason,attempt_count,reconcile_until
      FROM recipient_steps WHERE revision_id='${issue.revisionId}' ORDER BY destination`);
    const states=async()=>(await copies()).map(row=>row.transport_disposition);

    const checks=await json(await site.call(`/api/campaigns/${issue.campaignId}/checks`,{method:'POST',cookie,body:{revisionId:issue.revisionId}}),200);
    expect(checks).toMatchObject({eligibleCount:3,blockers:[]});
    edge.resend.loseResponseFor(lost);edge.resend.refuseOnce(refused);
    await availableTransport(site);await approve(site,cookie,issue);
    await expect.poll(states,{timeout:60000}).toEqual(['handoff-unknown','queued','accepted']);
    expect(requests()).toEqual(readers);

    // Restart the Worker, then pass Resend's 24-hour key and the issue's own
    // deadline while the refused copy still waits. Nothing may ask Resend again.
    await site.runtime.close();site=await installation(edge,signer,options);
    const clock=await site.control('/_golive/clock',{advanceMs:25*hour});edge.resend.setClock(clock.now);
    cookie=await site.open();
    await site.control('/_golive/cron');
    await expect.poll(states,{timeout:60000}).toEqual(['handoff-unknown','skipped','accepted']);
    await site.control('/_golive/cron');
    const reconciled=async()=>(await site.control('/_golive/emissions')).filter((item:any)=>item.command.kind==='delivery.reconcile');
    await expect.poll(async()=>(await reconciled()).filter((item:any)=>item.completedQueues.length).length,{timeout:60000}).toBeGreaterThanOrEqual(2);
    expect(requests()).toEqual(readers);
    expect(await copies()).toMatchObject([
      {transport_disposition:'handoff-unknown',attempt_count:1,reconcile_until:null},
      {transport_disposition:'skipped',skip_reason:'send-window-expired',attempt_count:1},
      {transport_disposition:'accepted',attempt_count:1,reconcile_until:null}]);
    // Without lookup evidence Mango reads nothing back from Resend.
    expect(edge.resend.reads.filter(read=>/^\/(emails|webhooks)/.test(read.path))).toEqual([]);

    await page.context().addCookies([{name:cookie.split('=')[0],value:cookie.split('=')[1],url:site.runtime.url}]);
    await page.goto(`${site.runtime.url}/app/campaigns/${issue.campaignId}`);
    const uncertain=page.locator('.uncertain-deliveries');
    await expect(uncertain.getByRole('listitem')).toHaveCount(1);
    await expect(uncertain).toContainText(lost);

    // The unclear copy counted as received for a day. The same reader now gets
    // the next issue once, while the first copy stays open and is never repeated.
    await site.control('/_golive/sender-evidence');
    const next=await draftCampaign(site,cookie,'Second issue',[lost],new Date((await site.control('/_golive/clock')).now-1000));
    expect(await json(await site.call(`/api/campaigns/${next.campaignId}/checks`,{method:'POST',cookie,body:{revisionId:next.revisionId}}),200))
      .toMatchObject({eligibleCount:1,blockers:[]});
    edge.resend.answerFor(lost);
    await availableTransport(site);await approve(site,cookie,next);
    await expect.poll(async()=>(await site.rows(`SELECT transport_disposition,attempt_count FROM recipient_steps WHERE revision_id='${next.revisionId}'`)),{timeout:60000})
      .toEqual([{transport_disposition:'accepted',attempt_count:1}]);
    expect(requests()).toEqual([lost,...readers]);
    expect(await states()).toEqual(['handoff-unknown','skipped','accepted']);

    // Resend's signed event settles the copy, even after its key has expired.
    const message=edge.resend.sends.find(send=>send.body.to[0]===lost&&send.body.headers?.['List-Unsubscribe'])!;
    const raw=JSON.stringify({type:'email.delivered',created_at:new Date(message.at).toISOString(),
      data:{email_id:message.messageId,to:[lost],tags:Object.fromEntries(message.body.tags.map((tag:{name:string;value:string})=>[tag.name,tag.value]))}});
    const id=crypto.randomUUID(),timestamp=String(Math.floor((await site.control('/_golive/clock')).now/1000));
    const signature=createHmac('sha256',Buffer.from(resendWebhookSecret.slice(6),'base64')).update(id+'.'+timestamp+'.'+raw).digest('base64');
    expect((await site.call('/webhooks/mail/resend',{method:'POST',raw,headers:{'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+signature}})).status).toBe(204);
    await expect.poll(states,{timeout:60000}).toEqual(['delivered','skipped','accepted']);
    expect(requests()).toEqual([lost,...readers]);
    expect(edge.unexpected).toEqual([]);
  } finally {await page.goto('about:blank');await page.context().clearCookies();await site.runtime.close();await edge.close();await rm(directory,{recursive:true,force:true});}
}
