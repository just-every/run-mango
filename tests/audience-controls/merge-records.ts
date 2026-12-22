import {createHmac} from 'node:crypto';
import {expect} from '@playwright/test';
import {importContacts,type runtime} from './runtime';

/** A paying reader, their referral credit, hand-set tags and a recorded erasure request
 * survive a merge, and Stripe's later events still reach the same person. */
export async function mergeRecordsJourney(h:Awaited<ReturnType<typeof runtime>>) {
  const {db}=h.f,[kept,payer]=await importContacts(h,['subscribed','subscribed'],'merge-paid');
  const secret='whsec_SyntheticSigning',subscription={id:'sub_merge',customer:'cus_merge',status:'active',metadata:{mango_paid_tier:'1'}};
  const customer={id:'cus_merge',email:payer.email as string|null};
  const network=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{
    const target=new URL(url instanceof Request?url.url:String(url));
    if(target.hostname!=='api.stripe.com')return network(url,init);
    return Response.json(target.pathname.startsWith('/v1/subscriptions/')?subscription:target.pathname==='/v1/customers/cus_merge'?customer
      :target.pathname.startsWith('/v1/prices/')?{id:'price_merge',type:'recurring',active:true,unit_amount:1000,currency:'usd',recurring:{interval:'month',interval_count:1}}:{data:[]});
  };
  const deliver=async(id:string,type:string)=>{
    const at=Math.floor(Date.now()/1000),event={id,type,created:at,livemode:false,data:{object:type.startsWith('invoice.')
      ?{id:`in_${id}`,customer:'cus_merge',subscription:'sub_merge',currency:'usd'}:subscription}};
    const signature=createHmac('sha256',secret).update(`${at}.${JSON.stringify(event)}`).digest('hex');
    return (await h.call('/webhooks/commerce/stripe',event,'POST',false,{'Stripe-Signature':`t=${at},v1=${signature}`})).status;
  };
  const plan=()=>db.prepare("SELECT contact_id,state,stripe_status FROM paid_subscriptions WHERE subscription_id='sub_merge'").first();
  const readers=async()=>(await h.json('/api/settings/stripe')).paidReaders;
  try {
    await h.json('/api/settings/stripe',{key:['rk','test','SyntheticStripe1234'].join('_'),signingSecret:secret},'PUT');
    await h.json('/api/settings/stripe/paid-tier',{paidTopic:'Members',freeTopic:'offers',priceId:'price_merge',automaticTax:true},'PUT');
    expect(await deliver('evt_merge_started','customer.subscription.created')).toBe(204);
    expect(await plan()).toEqual({contact_id:payer.id,state:'active',stripe_status:'active'});
    expect(await readers()).toMatchObject({paidTopic:1});
    // From here Stripe holds no address for the customer, so only Mango's own record names the reader.
    customer.email=null;

    const [friend]=await importContacts(h,['subscribed'],'merge-friend'),evidence=await db.prepare('SELECT id FROM consent_evidence WHERE contact_id=?').bind(friend.id).first<{id:string}>();
    const now=Date.now();
    await db.batch([
      db.prepare("INSERT INTO subscriber_referral_links(contact_id,code,created_at) VALUES(?,'payer-code',?)").bind(payer.id,now),
      db.prepare('INSERT INTO subscriber_referrals(evidence_id,referrer_id,referred_id,confirmed_at) VALUES(?,?,?,?)').bind(evidence!.id,payer.id,friend.id,now),
      db.prepare("INSERT INTO subscriber_referral_milestones(id,threshold,title,kind,reward,created_by,created_at) VALUES('merge-milestone',1,'Merge gift','manual','Thanks','owner',?)").bind(now),
      db.prepare("INSERT INTO subscriber_referral_awards(id,milestone_id,referrer_id,state,awarded_at) VALUES('merge-award','merge-milestone',?,'sent',?)").bind(payer.id,now),
      db.prepare("INSERT INTO contact_tag_overrides(contact_id,tag,present) VALUES(?1,'founding-member',1),(?1,'shared',0),(?2,'shared',1)").bind(payer.id,kept.id),
      db.prepare("INSERT INTO operator_privacy_requests(id,contact_id,kind,actor_id,created_at) VALUES('merge-request',?,'erasure','owner',?)").bind(payer.id,now),
    ]);
    await h.json('/api/contacts/merge',{survivorContactId:kept.id,mergedContactId:payer.id});

    expect(await plan()).toEqual({contact_id:kept.id,state:'active',stripe_status:'active'});
    expect(await readers()).toMatchObject({paidTopic:1,consentMissing:0});
    expect(await deliver('evt_merge_renewed','invoice.paid')).toBe(204);
    expect(await plan()).toEqual({contact_id:kept.id,state:'active',stripe_status:'active'});
    subscription.status='canceled';
    expect(await deliver('evt_merge_canceled','customer.subscription.deleted')).toBe(204);
    expect(await plan()).toEqual({contact_id:kept.id,state:'canceled',stripe_status:'canceled'});

    expect((await db.prepare('SELECT code FROM subscriber_referral_links WHERE contact_id=?').bind(kept.id).first())).toEqual({code:'payer-code'});
    expect((await db.prepare('SELECT referred_id FROM subscriber_referrals WHERE referrer_id=?').bind(kept.id).all()).results).toEqual([{referred_id:friend.id}]);
    expect((await db.prepare('SELECT state FROM subscriber_referral_awards WHERE referrer_id=?').bind(kept.id).all()).results).toEqual([{state:'sent'}]);
    expect((await db.prepare('SELECT tag,present FROM contact_tag_overrides WHERE contact_id=? ORDER BY tag').bind(kept.id).all()).results)
      .toEqual([{tag:'founding-member',present:1},{tag:'shared',present:1}]);
    expect((await h.json(`/api/contacts/${kept.id}/privacy-requests`)).requests).toHaveLength(1);
  } finally {globalThis.fetch=network;}
}
