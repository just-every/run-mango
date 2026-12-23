import {expect} from '@playwright/test';
import type {invitationRuntime} from '../../operations/fixtures/invitation-runtime.mjs';

type Site=Awaited<ReturnType<typeof invitationRuntime>>;

/** A session without fresh email proof cannot invite; a confirmation link bound to that session, submitted affirmatively, permits the retry. */
export async function operatorProofJourney(site:Site,stale:string,owner:string) {
  const email='proof@example.test',invite=(cookie:string)=>site.call('/api/operators',{method:'POST',cookie,body:{email}});
  const listed=async()=>(await (await site.call('/api/operators',{cookie:owner})).json()).operators.map((row:any)=>row.email);
  const refused=await invite(stale);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({error:'step_up_required'});
  expect(await listed()).not.toContain(email);
  expect((await site.call('/auth/step-up',{method:'POST',body:{action:'owner:transfer',returnTo:'/app/settings'}})).status).toBe(401);
  expect((await site.call('/auth/step-up',{method:'POST',cookie:stale,body:{action:'owner:transfer',returnTo:'/app/settings'}})).status).toBe(202);
  const token=await site.token();
  // The first owner key needs no proof. A second one does, also from a session that the first key opened.
  const ownerKey=(session?:string)=>site.call('/auth/owner-key',{method:'POST',cookie:session,body:{}});
  const enter=(key:string)=>site.call('/auth/owner-key/signin',{method:'POST',body:{key}});
  expect((await ownerKey()).status).toBe(403);
  const first=await ownerKey(stale);
  expect(first.status).toBe(201);
  const firstKey=(await first.json()).key,entered=await enter(firstKey);
  expect(entered.status).toBe(303);
  const byKey=entered.headers.get('set-cookie')!.split(';')[0];
  expect((await (await site.call('/api/operator',{cookie:byKey})).json()).operator.role).toBe('owner');
  for(const session of [stale,byKey]) {
    const again=await ownerKey(session);
    expect(again.status).toBe(403);
    expect(await again.json()).toEqual({error:'step_up_required'});
  }
  for(const method of ['GET','HEAD']) {
    const preview=await site.call(`/auth/confirm?token=${token}`,{method});
    expect(preview.status).toBe(200);
    expect(preview.headers.has('set-cookie')).toBe(false);
    expect((await invite(stale)).status).toBe(403);
  }
  // The link completes only in the session that asked for it.
  const elsewhere=await site.call('/auth/confirm',{method:'POST',cookie:owner,body:{token}});
  expect(elsewhere.status).toBe(400);
  expect((await site.call('/auth/confirm',{method:'POST',body:{token}})).status).toBe(400);
  expect((await invite(stale)).status).toBe(403);
  const confirmed=await site.call('/auth/confirm',{method:'POST',cookie:stale,body:{token}});
  expect(confirmed.status).toBe(303);
  expect(confirmed.headers.has('set-cookie')).toBe(false);
  const retried=await invite(stale);
  expect(retried.status).toBe(201);
  expect(await listed()).toContain(email);
  expect((await site.call('/auth/confirm',{method:'POST',cookie:stale,body:{token}})).status).toBe(400);
  expect((await site.call(`/api/operators/${(await retried.json()).operator.id}`,{method:'DELETE',cookie:owner})).status).toBe(204);
  // With the proof a new key takes over at once.
  const second=await ownerKey(stale);
  expect(second.status).toBe(201);
  expect((await enter(firstKey)).status).toBe(400);
  expect((await enter((await second.json()).key)).status).toBe(303);
}
