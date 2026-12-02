import { expect, test, type APIRequestContext } from '@playwright/test';
import { appendFile, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { authorityRuntime } from './authority-runtime.mjs';
import { nativeDatabase } from './authority-data.mjs';
import { enterOwner, rememberKey } from './dev-gate.mjs';
import { runCommand } from '../../scripts/installer/run-command.mjs';

test.describe.configure({ mode: 'parallel' });

const company = {
  name: 'Harbor Lantern Books',
  email: 'hello@harbor.example.test',
  address: '41 Harbor Lane, Portland, ME 04101',
  about: 'Independent books about the coast & small-press fiction.',
  offers: [{ name: 'Coastal writing workshop' }],
};

async function setupCompany(runtime: Awaited<ReturnType<typeof authorityRuntime>>, details = company) {
  const answers = join(runtime.directory, 'company.json');
  await writeFile(answers, JSON.stringify({ OWNER_EMAIL: 'owner@example.test', company: details }), { mode: 0o600 });
  await runtime.setup(false, ['--answers', answers]);
}

async function withPreview(
  runtime: Awaited<ReturnType<typeof authorityRuntime>>, request: APIRequestContext, check: () => Promise<void>,
) {
  // Use the actual built local Worker. The preview CLI's owner-link probe is
  // unrelated to asking a maintenance Worker for its public status.
  const cancellation = new AbortController();
  const { hostname, port } = new URL(runtime.url);
  const devKey = await rememberKey(runtime.url, runtime.checkout);
  const vars = await runtime.variables();
  let failure: unknown;
  let output = '';
  const worker = runCommand(process.execPath, ['scripts/installer/preview-runtime.mjs'], {
    cwd: runtime.checkout, signal: cancellation.signal,
    write: text => { output += text; }, secrets: [devKey, vars.SESSION_SIGNING_KEY, vars.AUTH_SETUP_TOKEN, vars.CONTACT_HASH_SALT],
    env: { ...process.env, RER_DEV_ORIGIN: runtime.url, RER_RUNTIME_HOST: hostname, RER_RUNTIME_PORT: port,
      RER_DEV_KEY: devKey, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false' },
  }).catch(error => { if (error !== cancellation.signal.reason) failure = error; });
  try {
    await expect.poll(async () => {
      if (failure) throw failure;
      try { return (await request.get(runtime.url + '/health', { timeout: 2_000 })).status(); }
      catch { return 0; }
    }, { timeout: 120_000 }).not.toBe(0);
    await check();
  } finally {
    cancellation.abort();
    await worker;
    await writeFile(join(runtime.directory, 'preview.log'), output, { mode: 0o600 });
    if (failure) throw failure;
  }
}

test('[HOME-001][FORM-001][CAMP-002][DATA-001] company signup and welcome draft survive native export and restore', async ({ page, request }) => {
  test.setTimeout(600_000);
  const runtime = await authorityRuntime();
  try {
    await setupCompany(runtime);
    await runtime.start();

    const root = await request.get(runtime.url + '/', { maxRedirects: 0 });
    expect(root.status()).toBe(303);
    expect(root.headers().location).toBe('/subscribe');
    const signup = await request.get(runtime.url + '/subscribe');
    expect(signup.status()).toBe(200);
    expect(signup.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    await page.goto(runtime.url + '/');
    await expect(page.getByText(company.about, { exact: true })).toBeVisible();
    await expect(page.locator('a[href="/signin"]')).toBeVisible();
    expect((await request.get(runtime.url + '/api/campaigns')).status()).toBe(401);

    const { disclosure } = await (await request.get(runtime.url + '/subscribe/info')).json();
    const subscriber = 'reader@example.test';
    const submission = await request.post(runtime.url + '/subscribe', { data: { email: subscriber, consent: true, disclosure } });
    expect(submission.status()).toBe(202);

    await enterOwner(page, runtime.url);
    expect(new URL(page.url()).pathname).toBe('/app');
    const ownerRoot = await page.request.get(runtime.url + '/', { maxRedirects: 0 });
    expect(ownerRoot.headers().location).toBe('/app');
    const revisedIntro = 'New recommendations, chosen by our booksellers.';
    const settings = await page.request.get(runtime.url + '/api/audience/signup');
    const { frequencyDisclosure, embedOrigins, kioskEnabled, kioskDeviceLabel, challengeEnabled } = await settings.json();
    const changed = await page.request.put(runtime.url + '/api/audience/signup', {
      headers: { Origin: runtime.url },
      data: { newsletterIntro: revisedIntro, frequencyDisclosure, embedOrigins, kioskEnabled, kioskDeviceLabel, challengeEnabled },
    });
    expect(changed.status()).toBe(200);

    await runtime.stop();
    const varsPath = join(runtime.checkout, '.dev.vars');
    const databaseState = async () => {
      const db = await nativeDatabase(runtime.checkout);
      try {
        return {
          contact: { ...db.prepare('SELECT email_status FROM contacts WHERE email=?').get(subscriber) },
          campaigns: db.prepare(`SELECT c.id,c.state,r.name,r.email_body,r.reply_to_email,r.physical_address,
            (SELECT count(*) FROM campaign_steps WHERE revision_id=r.id) AS steps
            FROM campaigns c JOIN campaign_revisions r ON r.id=c.active_revision_id`).all().map(row => ({ ...row })),
          actions: db.prepare("SELECT action,actor_type FROM lifecycle_audit_entries WHERE action IN ('signup.introduction.initialized','campaign.draft.initialized') ORDER BY action").all().map(row => ({ ...row })),
          signup: { ...db.prepare("SELECT newsletter_intro FROM signup_settings WHERE id='newsletter'").get() },
        };
      } finally { db.close(); }
    };
    const before = await databaseState();
    expect(before.contact).toEqual({ email_status: 'pending' });
    expect(before.campaigns).toEqual([expect.objectContaining({
      state: 'draft', name: `Welcome to ${company.name}`, email_body: expect.stringContaining(company.offers[0].name),
      reply_to_email: company.email, physical_address: company.address, steps: 0,
    })]);
    expect(before.actions).toEqual([
      { action: 'campaign.draft.initialized', actor_type: 'system' },
      { action: 'signup.introduction.initialized', actor_type: 'system' },
    ]);
    expect(before.signup).toEqual({ newsletter_intro: revisedIntro });
    await setupCompany(runtime, { ...company, about: 'Replacement company introduction.' });
    expect(await databaseState()).toEqual(before);

    await runtime.command(['export', '--output', 'exports/company.jsonl']);
    const retainedSettings = join(runtime.directory, 'retained-settings.env');
    await rename(varsPath, retainedSettings);
    try { await runtime.command(['reset', '--yes']); }
    finally { await rename(retainedSettings, varsPath); }
    await runtime.command(['import', '--input', 'exports/company.jsonl', '--yes']);
    expect(await databaseState()).toEqual(before);
  } finally { await runtime.close(); }
});

test('[BASE-SECRET-001] public assets keep company contact details and draft topics private', async ({ request }) => {
  test.setTimeout(600_000);
  const runtime = await authorityRuntime();
  try {
    await setupCompany(runtime);
    const client = join(runtime.checkout, 'dist/client');
    const files = (await readdir(client, { recursive: true })).filter(file => file.endsWith('.js'));
    expect(files.length).toBeGreaterThan(0);
    const exposed: string[] = [];
    for (const file of files) {
      const bytes = await readFile(join(client, file), 'utf8');
      if ([company.email, company.address, company.offers[0].name].some(value => bytes.includes(value))) exposed.push(file);
    }
    expect(exposed).toEqual([]);
    await runtime.start();
    for (const file of ['branding.json', 'first-run.json']) {
      const raw = await request.get(`${runtime.url}/src/${file}`);
      expect(raw.ok(), file).toBe(false);
      const module = await request.get(`${runtime.url}/src/${file}?import`);
      const contents = await module.text();
      expect([company.email, company.address, company.offers[0].name].some(value => contents.includes(value)), file).toBe(false);
    }
  } finally { await runtime.close(); }
});

test('[OPER-001] a company mailbox requiring correction leaves sender setup reachable', async ({ page }) => {
  test.setTimeout(600_000);
  const runtime = await authorityRuntime();
  try {
    await setupCompany(runtime, { ...company, email: 'hello..news@harbor.example.test' });
    await runtime.start();
    await enterOwner(page, runtime.url);
    expect(new URL(page.url()).pathname).toBe('/setup');
  } finally { await runtime.close(); }
});

test('[FORM-001] a company description pasted with a page break still opens the signup', async ({ request }) => {
  test.setTimeout(600_000);
  const runtime = await authorityRuntime();
  try {
    await setupCompany(runtime, { ...company, about: 'Coastal books.\fSmall-press fiction.' });
    await runtime.start();
    const signup = await request.get(runtime.url + '/subscribe/info');
    expect(signup.status()).toBe(200);
    expect((await signup.json()).newsletterIntro).toMatch(/Coastal books\.\s+Small-press fiction\./);
  } finally { await runtime.close(); }
});

for (const mode of ['restore maintenance', 'pending erasure']) {
  test(`[DATA-001][CONT-030] first content waits during ${mode}`, async ({ request }) => {
    test.setTimeout(600_000);
    const runtime = await authorityRuntime();
    try {
      await runtime.setup(false);
      const manifestPath = join(runtime.checkout, 'src/first-run.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      await writeFile(manifestPath, JSON.stringify({ ...manifest, content: company }));
      if (mode === 'restore maintenance') {
        await appendFile(join(runtime.checkout, '.dev.vars'), '\nMANGO_RESTORE_MODE=1\n');
      } else {
        const db = await nativeDatabase(runtime.checkout);
        try {
          db.prepare("INSERT INTO audience_erasures(reference,state,scope_json,requested_at) VALUES('prior-erasure','pending','{}',1)").run();
        } finally { db.close(); }
      }
      await withPreview(runtime, request, async () => {
        expect((await request.get(runtime.url + '/health')).status()).toBe(200);
      });
      const db = await nativeDatabase(runtime.checkout);
      try {
        expect(db.prepare('SELECT id FROM campaigns').all()).toEqual([]);
        expect(db.prepare('SELECT id FROM signup_settings').all()).toEqual([]);
      } finally { db.close(); }
    } finally { await runtime.close(); }
  });
}

test('[HOME-001] a demo keeps its own public entry and signup', async ({ request }) => {
  test.setTimeout(600_000);
  const runtime = await authorityRuntime();
  try {
    await runtime.setup(false);
    const manifestPath = join(runtime.checkout, 'src/first-run.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, content: company }));
    await appendFile(join(runtime.checkout, '.dev.vars'), '\nRER_DEMO=1\n');
    await withPreview(runtime, request, async () => {
      const root = await request.get(runtime.url + '/', { maxRedirects: 0 });
      expect(root.status()).toBe(200);
      const signup = await request.get(runtime.url + '/subscribe/info');
      expect(signup.status()).toBe(200);
      expect(await signup.json()).toMatchObject({ staffSignIn: false });
    });
  } finally { await runtime.close(); }
});
