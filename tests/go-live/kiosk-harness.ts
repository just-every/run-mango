import {expect,type Page} from '@playwright/test';
import {setTimeout as delay} from 'node:timers/promises';
import {authoringRuntime} from '../campaign-authoring/browser-runtime.mjs';
import {localSessionCookieName} from '../support/local-session';

export async function kioskInstallation(challenge=true, signupHost?: string) {
  const runtime=await authoringRuntime({suite:'kiosk',fixtureWorker:'tests/go-live/kiosk-worker.ts',startupTimeout:180000,vars:url=>({
    KIOSK_TEST_CHALLENGE:challenge?'1':'0',
    ...(signupHost?{KIOSK_TEST_SIGNUP_ORIGIN:url.replace('127.0.0.1',signupHost)}:{}),
  })});
  const control=async(path:string,body:unknown={})=>{
    const response=await fetch(runtime.url+path,{method:'POST',headers:{'X-Test-Token':runtime.token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    expect(response.status).toBe(200);return response.json();
  };
  const session=await control('/_kiosk/open');
  const cookie=`${localSessionCookieName(runtime.url)}=${session.token}`;
  const call=(path:string,body?:unknown,headers:Record<string,string>={})=>fetch(runtime.url+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
  const settings=async(value:unknown)=>fetch(runtime.url+'/api/audience/signup',{method:'PUT',headers:{Cookie:cookie,Origin:runtime.url,'Content-Type':'application/json'},body:JSON.stringify(value)});
  return {runtime,cookie,call,settings,control,rows:(sql:string)=>control('/_kiosk/rows',{sql}) as Promise<Array<Record<string,any>>>};
}
export async function signupCounterWindow(site:{rows:(sql:string)=>Promise<Array<Record<string,any>>>},key:string) {
  const read=async()=>(await site.rows(`SELECT CAST(strftime('%s','now') AS INTEGER)/3600 AS hour,
    3600-CAST(strftime('%s','now') AS INTEGER)%3600 AS remaining,
    COALESCE((SELECT count FROM oa_limits WHERE key='${key}'),0) AS n,
    (SELECT window FROM oa_limits WHERE key='${key}') AS counterHour`))[0];
  let window=await read();
  // Reserve three minutes for a counter burst on the real D1 clock. When too
  // close to rollover, wait exactly to the next hour: at most 180 seconds of
  // the existing 900-second journey timeout, without changing any limit.
  if(window.remaining<=180){await delay(window.remaining*1000);window=await read();}
  expect(window.remaining).toBeGreaterThan(180);
  // Only the baseline may belong to an expired bucket. Every later count must
  // retain both the reservation hour and the counter's actual stored hour.
  expect(window.counterHour??window.hour).toBeLessThanOrEqual(window.hour);
  return {
    before:window.counterHour===window.hour?window.n:0,
    async count(){
      const current=await read();
      expect(current.hour).toBe(window.hour);
      expect(current.counterHour).toBe(window.hour);
      return current.n;
    },
  };
}
export async function kioskChallenge(page:Page) {
  await page.route('https://challenges.cloudflare.com/**',route=>route.fulfill({contentType:'application/javascript',body:`window.turnstile={render(element,options){
    if(options.sitekey!=='kiosk-test-site'||options.action!=='newsletter-signup')throw Error('Unexpected kiosk challenge');
    const button=document.createElement('button');button.type='button';button.textContent='Complete verification';
    button.onclick=()=>{options.callback('kiosk-token-'+crypto.randomUUID());button.disabled=true;};element.append(button);return crypto.randomUUID();
  },remove(){}};`}));
}
