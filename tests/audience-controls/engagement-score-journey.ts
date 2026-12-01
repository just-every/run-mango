import { expect, type Page } from '@playwright/test';
import { providerEdge } from '../go-live/edge';
import { installation, json, sender } from '../go-live/harness';
import { eventSigner } from '../go-live/sendgrid-events';
import { accountExport } from '../move-in/archive';
import { importArchive } from '../move-in/support';
import { openPage, reloadPage } from '../support/navigation';

export async function engagementScoreJourney(page:Page) {
  const edge=await providerEdge();
  try {
    const site=await installation(edge,eventSigner());
    try {
      const cookie=await site.open(), email='scoring-reader@example.test', openOnly='open-only@example.test';
      await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:sender}),200);
      await site.control('/_golive/sender-evidence');
      const signup=await json(await site.call('/subscribe/info'),200);
      const submitted=await site.call('/subscribe',{method:'POST',headers:{'CF-Connecting-IP':'192.0.2.18'},
        body:{email,displayName:'Scoring reader',consent:true,disclosure:signup.disclosure}});
      expect(submitted.status).toBe(200);
      const delivery=edge.sends.find(send=>send.to===email&&send.body.subject==='Confirm your Mango Garden subscription');
      expect(delivery).toBeDefined();
      const confirmation=delivery!.body.content.find((part:any)=>part.type==='text/plain').value.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0];
      expect((await fetch(site.local(confirmation),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'})).status).toBe(200);

      const {now}=await site.control('/_golive/clock',{hold:true});
      const day=86_400_000, decayDays=7, clickPoints=2, formPoints=3, minimum=2*clickPoints+formPoints;
      const older=now-(decayDays-1)*day, newer=now-day;
      const iso=(at:number)=>new Date(at).toISOString();
      const archive=await accountExport('path',(name,data)=>{
        if(name.startsWith('audiences/'))return Buffer.from(name.endsWith('/subscribed.csv')
          ?`Email Address,OPTIN_TIME,CONFIRM_TIME\n${email},${iso(now-30*day)},${iso(now-30*day)}\n${openOnly},${iso(now-30*day)},${iso(now-30*day)}\n`
          :'Email Address\n');
        if(name.includes('granular_activity'))return Buffer.from([
          'campaign_id,email,action,timestamp',
          `c0spring1,${email},click,${iso(older)}`,
          `c0winter2,${email},click,${iso(newer)}`,
          `c0spring1,${email},open,${iso(newer)}`,
          `c0winter2,${openOnly},open,${iso(newer)}`,
          '',
        ].join('\n'));
        return data;
      });
      expect((await importArchive(site,cookie,archive)).archive.summary.engagement).toMatchObject({imported:4,dropped:0});
      const people=await site.rows("SELECT id,email FROM contacts WHERE email IN ('scoring-reader@example.test','open-only@example.test')");
      const contact=people.find(person=>person.email===email)!, control=people.find(person=>person.email===openOnly)!;

      await page.context().addCookies([{name:cookie.split('=')[0],value:cookie.split('=')[1],url:site.runtime.url}]);
      await page.setViewportSize({width:390,height:844});
      await openPage(page,`${site.runtime.url}/app/audience`);
      const segments=page.getByRole('region',{name:'Saved segments'}), name='Engaged readers';
      await segments.getByRole('button',{name:'Create segment'}).click();
      await segments.getByLabel('Segment name').fill(name);
      await segments.getByRole('combobox',{name:'Include 1 field',exact:true}).selectOption({label:'Engagement score'});
      await segments.getByLabel('Include 1 minimum score').fill(String(minimum));
      await segments.getByLabel('Include 1 decay window (days)').fill(String(decayDays));
      await segments.getByLabel('Include 1 link click points').fill(String(clickPoints));
      await segments.getByLabel('Include 1 form submission points').fill(String(formPoints));
      await expect(segments.getByLabel('Live audience estimate')).toContainText('1 candidate');
      await segments.getByRole('button',{name:'Save segment'}).click();
      await expect(segments.getByRole('row',{name:new RegExp(name)})).toContainText(`Engagement score is at least ${minimum}`);
      const saved=(await json(await site.call('/api/audience/segments',{cookie}),200)).segments.find((segment:any)=>segment.name===name);
      const scores=async(id:string)=>(await json(await site.call(`/api/contacts/${id}`,{cookie}),200)).profile;
      const count=async()=>json(await site.call('/api/campaign-authoring/audience',{method:'POST',cookie,body:{...saved,channels:['email']}}),200);
      expect(await count()).toMatchObject({candidateCount:1,eligibleCount:1});
      const initial=await scores(contact.id);
      expect(initial.segments).toEqual([{id:saved.id,name,state:'member'}]);
      expect(initial.engagementScores[0]).toMatchObject({total:minimum,events:[
        {kind:'form',points:formPoints},
        {kind:'click',occurredAt:newer,points:clickPoints},
        {kind:'click',occurredAt:older,points:clickPoints},
      ]});
      expect((await scores(control.id)).engagementScores).toMatchObject([{total:0,events:[]}]);

      await openPage(page,`${site.runtime.url}/app/audience/${contact.id}`);
      const history=page.getByRole('region',{name:'Engagement scores'});
      await history.getByText(`${name} · ${minimum} points`,{exact:true}).click();
      await expect(history.getByText('Hosted signup form',{exact:false})).toBeVisible();
      await expect(history.locator(`time[datetime="${iso(older)}"]`)).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

      await site.control('/_golive/clock',{advanceMs:day,hold:true});
      expect(await count()).toMatchObject({candidateCount:0,eligibleCount:0});
      const decayed=await scores(contact.id);
      expect(decayed.segments).toEqual([]);
      expect(decayed.engagementScores[0]).toMatchObject({total:minimum-clickPoints,events:[
        {kind:'form',points:formPoints},
        {kind:'click',occurredAt:newer,points:clickPoints},
        {kind:'click',occurredAt:older,points:0},
      ]});
      await reloadPage(page);
      await history.getByText(`${name} · ${minimum-clickPoints} points`,{exact:true}).click();
      await expect(history.getByText(/0 points \(expired\)/)).toBeVisible();
    } finally {await site.runtime.close();}
  } finally {await edge.close();}
}
