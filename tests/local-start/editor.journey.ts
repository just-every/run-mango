import {expect, test} from '@playwright/test';
import {createServer} from 'node:http';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {authorityRuntime, signIn} from './authority-runtime.mjs';
import {openGate} from './dev-gate.mjs';

test('[MGMT-002] native owner editor mounts at 1440, refuses visitors and loses its grant on sign-out',async ({browser}) => {
  test.setTimeout(600000);
  let runtime: Awaited<ReturnType<typeof authorityRuntime>> | undefined;
  let appOrigin: string;
  const server=createServer((req,res)=>{
    const url=new URL(req.url!,'http://fixture');
    if(url.pathname!=='/editor'||url.searchParams.get('parentOrigin')!==appOrigin){res.writeHead(403);res.end();return;}
    res.setHeader('Content-Type','text/html');res.setHeader('Content-Security-Policy',`frame-ancestors ${appOrigin}`);
    res.end(`<!doctype html><html><body><main style="position:fixed;right:10px;bottom:80px;width:300px;background:white;padding:12px">Editing Mango<script>
      const origin=${JSON.stringify(appOrigin)},installationId='mango-editor-test';let sessionId;
      const send=(type,data={})=>parent.postMessage({protocol:'rer-editor',version:1,installationId,type,...(sessionId?{sessionId}:{}),...data},origin);
      addEventListener('message',e=>{if(e.origin!==origin||e.source!==parent)return;const d=e.data;
        if(d.type==='protocol-offer'){sessionId=d.sessionId;send('protocol-accept');}
        if(d.type==='protocol-connected'||d.type==='editor-visibility')send('interactive-regions',{viewport:{width:innerWidth,height:innerHeight},regions:[{x:Math.max(0,innerWidth-330),y:Math.max(0,innerHeight-180),width:320,height:100}]});
      });send('ready');
    </script></main></body></html>`);
  });
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
  try {
    // Reserve management before choosing the app port, so it cannot take that released socket.
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    runtime=await authorityRuntime();
    appOrigin=runtime.url;
    const management=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    await runtime.setup(false);await runtime.variables();
    const file=join(runtime.checkout,'.dev.vars');
    await writeFile(file,await readFile(file,'utf8')+`RER_MANAGEMENT_ORIGIN=${management}\nRER_INSTALLATION_ID=mango-editor-test\n`,{mode:0o600});
    await runtime.start();
    expect((await page.request.get(runtime.url+'/api/editor/config')).status()).toBe(401);
    expect((await (await page.request.get(runtime.url+'/auth/environment')).json()).editorEligible).toBe(false);
    await openGate(context,runtime.url);await page.goto(runtime.url+'/docs');
    await page.waitForFunction(() => document.documentElement.dataset.mangoHydrated === 'true');await expect(page.locator('[data-rer-editor]')).toHaveCount(0);
    // The same native installation admits its owner before JavaScript as well
    // as mounting the editor after hydration.
    const noJs=await browser.newContext({javaScriptEnabled:false,viewport:{width:1440,height:900}});
    try {
      const plain=await noJs.newPage();await openGate(noJs,runtime.url);
      await plain.goto(runtime.url+'/signin?returnTo=%2Fsetup');
      await plain.getByRole('link',{name:'Sign in as Owner'}).click();
      await expect(plain).toHaveURL(runtime.url+'/setup');
      await expect(plain.getByLabel('Business display name',{exact:true})).toBeVisible();
      expect((await plain.request.get(runtime.url+'/__dev/outbox')).status()).toBe(404);
    } finally {await noJs.close();}
    await signIn(page,runtime.url);
    expect((await (await page.request.get(runtime.url+'/auth/environment')).json()).editorEligible).toBe(true);
    for(const width of [1440]) {
      await page.setViewportSize({width,height:900});
      await page.goto(runtime.url+'/docs');
      const host=page.locator('[data-rer-editor]');await expect(host).toHaveCount(1);
      await page.getByRole('button',{name:'Open Run Edit Run',exact:true}).click();
      await expect(host).toHaveAttribute('data-connection','connected');
      const frame=host.locator('iframe');await expect(frame).toBeVisible();
      await expect.poll(()=>frame.evaluate(node=>node.style.clipPath!=='inset(100%)')).toBe(true);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await test.info().attach(`editor-${width}`,{body:await page.screenshot(),contentType:'image/png'});
      await page.getByRole('button',{name:'Close Run Edit Run',exact:true}).click();
    }
    await page.goto(runtime.url+'/app');
    await page.waitForFunction(() => document.documentElement.dataset.mangoHydrated === 'true');
    if(await page.getByRole('button',{name:/Menu ·/}).isVisible())await page.getByRole('button',{name:/Menu ·/}).click();
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await expect(page.locator('[data-rer-editor]')).toHaveCount(0);
    expect((await page.request.get(runtime.url+'/api/editor/config')).status()).toBe(401);
    expect((await (await page.request.get(runtime.url+'/auth/environment')).json()).editorEligible).toBe(false);
  } finally {await context.close();await runtime?.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('company setup opens the subscriber list and keeps the installation brand in the owner workspace', async ({browser}) => {
  test.setTimeout(600000);
  const name = 'Ashgrove Dispatch & News Studio';
  let runtime: Awaited<ReturnType<typeof authorityRuntime>> | undefined;
  const context = await browser.newContext({viewport: {width: 1440, height: 900}}), page = await context.newPage();
  try {
    runtime = await authorityRuntime();
    const answers = join(runtime.directory, 'company.json');
    const listName = 'Ashgrove Weekly Dispatch';
    await writeFile(answers, JSON.stringify({company:{
      name, listName, senderName: 'Ashgrove Dispatch', replyToEmail: 'letters@ashgrove.example',
      email: 'hello@ashgrove.example', address: '12 Press Lane, Portland OR 97201', timeZone: 'America/Los_Angeles',
    }}), {mode:0o600});
    await runtime.setup(false, ['--answers', answers, '--non-interactive']); await runtime.variables();
    await runtime.start();
    await signIn(page, runtime.url);
    const sender = await page.request.get(runtime.url + '/api/settings/sender');
    expect(sender.ok()).toBe(true);
    expect((await sender.json()).identity).toMatchObject({
      displayName: 'Ashgrove Dispatch', replyToEmail:'letters@ashgrove.example', fromEmail:'owner@example.test',
    });
    // The company's own time zone, not the one the source starts with.
    const zone = await page.request.get(runtime.url + '/api/settings/newsletter-time-zone');
    expect(await zone.json()).toMatchObject({timeZone:'America/Los_Angeles', chosen:true});
    await page.setExtraHTTPHeaders({'CF-Connecting-IP':'192.0.2.70'});
    await page.goto(runtime.url + '/subscribe');
    await expect(page.getByRole('heading',{name:listName})).toBeVisible();
    await expect(page.getByRole('checkbox',{name:/newsletters from Ashgrove Dispatch/})).toBeVisible();
    await page.getByLabel('Email address').fill('reader@ashgrove.example');
    await page.getByRole('checkbox',{name:/newsletters from Ashgrove Dispatch/}).check();
    await page.getByRole('button',{name:'Request confirmation'}).click();
    await expect(page.getByRole('status')).toContainText('Request received');
    await page.goto(runtime.url + '/app');
    await page.waitForFunction(() => document.documentElement.dataset.mangoHydrated === 'true');
    const brandText = (await page.locator('.app-brand__name[data-rer-name]').innerText()).trim();
    const brandLabel = await page.locator('.operator-header__brand').getAttribute('aria-label');
    const title = await page.title();
    expect(brandText).toContain(name);
    expect(brandText).not.toContain('Mango');
    expect(brandLabel).toBe(name);
    expect(title).toContain(name);
    expect(title).not.toContain('Mango');
    const agents = await page.request.get(runtime.url + '/agents');
    expect(agents.status()).toBe(200);
    const agentsHtml = await agents.text();
    expect(agentsHtml).toContain(`<a href="/app">${name.replaceAll('&', '&amp;')}</a>`);
    expect(agentsHtml).not.toContain('>Mango<');
    if (process.env.MANGO_BRAND_SHOTS) await page.screenshot({path: join(process.env.MANGO_BRAND_SHOTS, 'mango-1440.png')});
    await page.setViewportSize({width: 390, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (process.env.MANGO_BRAND_SHOTS) await page.screenshot({path: join(process.env.MANGO_BRAND_SHOTS, 'mango-390.png')});
  } finally {await context.close(); await runtime?.close();}
});
