# Install and deploy

There are two ways to run Mango. Run it on your computer to look around and write drafts. Deploy it to your own Cloudflare account to send real mail. Nothing here installs or deploys on your behalf: every command runs from a checkout of the Mango repository, with your credentials.

## Run it on your computer

One line installs `rer`, clones Mango and starts it:

```bash
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-mango
```

Git is required; rer brings Node and pnpm. Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-mango` does the same. If the installer prints a line that puts `rer` on your PATH, run that line too. To start it again later, run the same line from the same folder, or `cd run-mango && rer dev`. To choose the owner yourself, work from the checkout. The one line installs `rer` once per computer. The launcher uses this checkout's pinned rer, Node and pnpm and installs the locked dependencies. Run from the project root and supply your own owner email. `rer dev` alone also works in a fresh clone: it installs, sets up a local owner and picks a free port for you.

```bash
rer install
rer setup --owner-email you@example.com
rer dev
```

`install` installs Mango's dependencies. `setup` builds Mango, applies the database migrations to a local database, creates you as the first owner with no sample contacts or campaigns, and writes fresh local secrets to `.dev.vars` with private permissions. It then exits with no server running. Running it again keeps your existing owner and private settings, but rer repeats the build and migrations, starts a temporary application and completes local owner setup without requesting a sign-in email. Authentication records, SQLite runtime files, generated build outputs and redacted logs can change. Production builds use a separate generated Worker configuration from local dev, preview and migrations. Unchanged configuration and private settings are preserved when building or repeating a deploy dry-run, while build outputs and logs may be regenerated. Setup is not a read-only check. Opening dev’s automatic sign-in creates real authentication records. Local development uses native identity admission, sends no sign-in email and exposes no captured-mail inbox or outbox page. Dev picks a free loopback port; use the address in its printed `RER_OPEN` link. Pass `--port PORT` or `--host HOST` to select a loopback origin explicitly. Never commit or share `.dev.vars`.

`dev` starts Mango in the background and prints `RER_READY`, `RER_SIGNED_IN` and a private `RER_OPEN` link. Open that link on this computer to enter as the owner. The checkout's dev key stays in its fragment; keep the link private. Sign-in is one click and authentication mail is silently suppressed, with no outbox or injected bar. The nav and title read Mango Dev. On first use, save your business details in **Set up your sender identity** to enter the app; edit them later in Settings. Stop with `rer dev --stop`. To try sample contacts, drafts and sent history in isolated state, use `rer demo`; it shows Mango Demo, allows real public reads and mocks third-party effects. `rer demo --stop` deletes that sample workspace.


Node may print `ExperimentalWarning: SQLite is an experimental feature and might change at any time` when rer loads Node’s built-in SQLite API for local tooling. This warning alone is not a command failure; check the command result and, for dev, wait for `RER_READY`.

To run Mango's own checks, install the headless browser its tests use with `pnpm exec playwright install chromium`, stop the server, then run `rer verify`. `rer describe` lists every command and its flags.

## Deploy to your Cloudflare account

**Or let Run Edit Run host it.** [Run Edit Run](https://app.runeditrun.com/?product=mango&plan=assisted) can set Mango up on your own Cloudflare account and keep it updated; sign-ups are by request for now.

To deploy it yourself, you need a Cloudflare account, its account ID, an API token scoped for the work, and an account with SendGrid or Resend.

First, set `organizationName` and `landingSummary` in `src/ext/config.ts`. The newsletter's time zone needs no edit here: Mango asks the owner for it at first set-up, and it can be changed later in Settings. If you use [declared mail loop inspection](#declared-mail-loop-inspection) with Resend, stage that edit too. Commit the configuration locally before deploying. No push is needed.

```sh
git add src/ext/config.ts
pnpm run source:lock
pnpm run source:check
git add sources.lock.json
git commit -m "Configure Mango installation"
```

Deploy refuses uncommitted tracked changes. Keep private inputs out of Git.

Create `.rer/hosted.env` once from the repository root. This refuses to overwrite an existing file and gives it private permissions:

```sh
node --input-type=module <<'NODE'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
mkdirSync('.rer', { recursive: true, mode: 0o700 });
const values = { MANGO_DEPLOY_ENV: 'production', ...Object.fromEntries(['SESSION_SECRET', 'SETUP_TOKEN', 'CONTACT_HASH_SALT'].map(name => [name, randomBytes(32).toString('hex')])) };
const deployment = JSON.parse(readFileSync('deploy.json', 'utf8'));
for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'MAIL_PROVIDER', ...deployment.secrets.map(input => input.environment)]) values[name] ??= '';
writeFileSync('.rer/hosted.env', Object.entries(values).map(([name, value]) => `${name}='${value}'`).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
NODE
```

Keep this owned file at mode 0600. Fill in the Cloudflare account ID and scoped API token, `OWNER_EMAIL` and the business postal address (`MAIL_PHYSICAL_ADDRESS`, unless supplied at setup). Choose `MANGO_DEPLOY_ENV` and one mail connection below. Link hosts default to your app’s own host; change them later in Mango Settings, or optionally initialize them with `MANGO_ALLOWED_LINK_HOSTS`. Keep the independent generated session, setup and contact keys with your backups. Generate them for a new installation only: with another `CONTACT_HASH_SALT`, Mango no longer recognises the people who unsubscribed. Mango never reads Wrangler credential files.

### Choose one mail connection

**Direct mail (Free or Assisted).** In `.rer/hosted.env`, set the verified sender in `MAIL_AUTH_FROM` and the provider key in `MAIL_PROVIDER_API_KEY`. Configure’s `MAIL_FROM` and `MAIL_API_KEY` are alternatives and take precedence if filled. Use one pair for sign-in, signup confirmations and newsletters. Leave **all** `MARKETING_MAIL_*` inputs empty or startup fails.

- **Resend** requires `MAIL_PROVIDER=resend`, `MAIL_WEBHOOK_SECRET` (the Svix signing secret) and `MAIL_WEBHOOK_ID` (the same webhook’s ID) for `/webhooks/mail/resend`. The provider key must let Mango send mail and read the domain list and details. Skip Connect in Settings. This route needs no webhook management or extra permissions for optional message lookup.
- **SendGrid** uses `MAIL_PROVIDER=sendgrid`. Leave both webhook fields empty unless you want [signed delivery reports](#add-a-sendgrid-event-webhook). Without them, sends show **Accepted**.

On first deploy, the private `MAIL_PROVIDER` overrides the checkout’s SendGrid default. Leave `deploy.json` and Wrangler vars alone. A plain redeploy keeps existing secrets. Use `--set-secret` with the private file for deliberate changes.

**Managed relay.** Run Edit Run supplies `MAIL_PROVIDER=rer`, `MAIL_FROM`, `MAIL_RELAY_URL` and private `MAIL_API_KEY` for sign-in and confirmations. With a Business tool’s mail key and `MAIL_SUBSCRIBE_SITE_KEY`, newsletters can use the relay too. People who confirmed through Run Edit Run qualify directly. For others the owner turns on **Mail to customers and prospects** in Business → Settings → Domain.

Only `MAIL_PROVIDER=rer` supports a separate `MARKETING_MAIL_*` connection for newsletters. Keep the relay inputs and add `MARKETING_MAIL_PROVIDER=sendgrid` or `resend` and private `MARKETING_MAIL_API_KEY`. SendGrid’s `MARKETING_MAIL_WEBHOOK_SECRET` is optional. Resend needs both `MARKETING_MAIL_WEBHOOK_SECRET` (Svix signing secret) and `MARKETING_MAIL_WEBHOOK_ID`. Otherwise leave the whole group empty. Without either route, newsletter approval stays blocked. Your saved sender, reply-to and unsubscribe requirements still apply.

#### Declared mail loop inspection

Base checks the `transactional-mail` loop in `OPERATIONS.json` separately from deployment. A provider mismatch fails inspection. SendGrid is already declared. For direct Resend inspection, set that loop’s `provider` to `resend` in your copy and rename `SENDGRID_API_KEY` to `RESEND_API_KEY` under `environmentSources`. Stage `OPERATIONS.json` before the [lock and commit steps](#deploy-to-your-cloudflare-account) above. Give the inspector the matching `MAIL_PROVIDER` and supply the same `MAIL_PROVIDER_API_KEY` privately as `RESEND_API_KEY` for Resend or `SENDGRID_API_KEY` for SendGrid. Neither alias is needed for deployment. Never put credentials in the descriptor.

### Check, then deploy

From the committed checkout, pass the private file directly in a shell without exported Cloudflare credentials. Do not source it first. Set the environment name to match `MANGO_DEPLOY_ENV` in the file.

```bash
MANGO_DEPLOY_ENV=production
rer deploy --environment "$MANGO_DEPLOY_ENV" --env-file .rer/hosted.env --dry-run
rer deploy --environment "$MANGO_DEPLOY_ENV" --env-file .rer/hosted.env --owner-name "Your name"
```

- `--dry-run` validates the local declaration and build without a provider request. It does not prove account permissions, hosted provisioning, owner claim, token retirement or mail delivery.
- `deploy` finds or creates the Worker, D1 database, R2 bucket and Queue for the selected environment, applies remote migrations, uploads the Worker and its assets, then verifies bindings and health after a real database ping. A scheduled job that runs every minute is part of the Worker. Cloudflare can take a while to start a new Worker's first scheduled run, so Mango also queues each approved letter for its exact send time (up to 12 hours ahead); it leaves on time either way.
- `deploy` automatically claims the first owner through native bootstrap, then removes the one-time setup token from the Worker. Repeat deployment keeps the existing owner. No separate claim command is required.

`deploy` records owned resources and the canonical HTTPS origin in `.rer/deploy/<environment>.json`. Back that file up with the matching private inputs: later deployment needs it, and same-named unowned resources are refused. No manually guessed origin is needed. Open the deployed site, request an email sign-in link as `OWNER_EMAIL`, confirm it and save your business sender details in **Set up your sender identity**.

### Update the same installation

Back up first, then follow [Update](https://github.com/just-every/run-mango/blob/main/OPERATIONS.md#update), which has the steps in order, the checks and the way back. Keep your private inputs and deployment receipt, and set `MANGO_DEPLOY_ENV` to the original environment as above. In short, with `vX.Y.Z` as the new release:

```bash
git fetch https://github.com/just-every/run-mango.git refs/tags/vX.Y.Z
git merge FETCH_HEAD
rer install
rer build
rer deploy --environment "$MANGO_DEPLOY_ENV" --env-file .rer/hosted.env --owner-name "Your name"
```

`git pull --ff-only` refuses once setup has saved your company's answers as a commit. Use the merge.

After upgrading from 0.1.0, run `rer build` before making a fresh export. Add each website that embeds your signup form under Audience → Allowed embed origins: migration 0057 blocks existing iframes until allowed.

Use the same environment as the first deployment. rer installs updated locked dependencies and preserves the existing owner. Check health and email sign-in afterwards.

### Remove a deployment

To delete a deployment and everything rer created for it (the Worker, D1 database, R2 bucket and Queue), set `MANGO_DEPLOY_ENV` to the original environment and use the same private file.

```bash
rer deploy --environment "$MANGO_DEPLOY_ENV" --env-file .rer/hosted.env --remove --yes
```

rer reads back that each resource is gone and touches nothing else in your account. Export your data first if you want to keep it; removal deletes it.

### If sign-in email does not arrive

Check the deployment’s mail connection in the private file or Managed Configure. For Managed hosting, sign-in uses the RER transactional relay; your separate newsletter provider does not replace it. For Free and Assisted hosting, check the configured provider credential, verified sign-in sender and provider errors. Correct the connection, deploy the changes if needed, then request a fresh email from `/signin`. Local access uses `rer dev` and its private `RER_OPEN` development entry without email.

### Verify your sender

Approval needs evidence that your sender works. After you sign in and save your sender identity, open **Settings**:

1. **Provider domain** and **DNS records** must pass: finish domain authentication with your mail provider (SPF and DKIM records) and publish a DMARC record for the From domain, for example `_dmarc` TXT `v=DMARC1; p=none`.
2. Press **Send the check to** *your sign-in address*. Mango sends one email from your From address through the provider to the address you sign in with.
3. Open that email. If it is in your inbox (not spam), follow its link and press **Yes, it reached my inbox**.

A successful deployment, a sign-in email, provider/DNS checks and even a signed **Delivered** event cannot prove inbox placement. Confirm the sender check itself. This evidence lasts at most 30 days and can expire sooner if the connection or DNS changes. Mango checks the provider and DNS again at approval and send time. The usual check needs no extra test addresses, connector or command-line step.

#### Optional: a trusted receipt connector

**Use Settings for direct Resend on this checkout.** The optional runner loads `deploy.json` vars over the shell, so it sees `sendgrid` even when you export `MAIL_PROVIDER=resend`. The blank `MAIL_FROM` also overrides the shell. Run it only when the effective provider, sender and credentials match the Worker.

A trusted connector can supply the receiving mailbox’s SPF, DKIM and DMARC results for sender verification. These results alone do not show which folder received the message. If you configure the trusted receiver, supply both `MAILBOX_RECEIPT_URL` and `MAILBOX_RECEIPT_RECIPIENT` privately in `.rer/hosted.env`, and include that recipient in `MANGO_TEST_EMAIL_ALLOWLIST`. The URL must use the trusted connector's public DNS host in the form `https://<public-receiver-host>/receipts?token=<private capability>`, with no other query parameters, port, fragment or user information. URL-encode the nonempty capability and keep the entire URL private. The connector must implement the Cloudflare Email Routing receipt semantics described in the repository's `OPERATIONS.md`; a generic mailbox API is insufficient. After completing sender setup, load the private file for this runner.

```bash
node --env-file=.rer/hosted.env scripts/sender-verification.mjs inspect
```

The runner reads the validated origin and owned D1 target from the selected deployment receipt. Missing inputs name themselves before any remote requests. A conflicting shell origin is refused. `inspect` checks authority without sending mail. With the same command, replace `inspect` with `prepare` to approve the diagnostic body in `scripts/sender-verification-entry.ts`, then use its returned ID with `send <id>` and `observe <id>`. Inspect again before approving a campaign. Provider/DNS checks alone do not grant sender authority.

### Optional: email design with 12ui

**Design with 12ui** in the email editor uses your own [12ui](https://12ui.com) account. It stays off, and Mango never contacts 12ui, until you give Mango two settings together: your 12ui API key and the address of 12ui's service. Supplying only one stops Mango from starting, with a message naming the other.

- On your computer, add both lines to `.dev.vars`, stop with `rer dev --stop`, then start `rer dev` again:

  ```bash
  DESIGN_PROVIDER_API_KEY=<your 12ui API key>
  DESIGN_PROVIDER_ORIGIN=https://12ui.com
  ```

- On a deployment, set both in the environment of the deploy; `deploy.json` declares them as optional secrets, so the deploy uploads them only when they are set, and later deploys keep them. Type the key at a hidden prompt rather than on the command line, so it stays out of your shell history:

  ```bash
  read -rs -p '12ui API key: ' DESIGN_PROVIDER_API_KEY && export DESIGN_PROVIDER_API_KEY
  DESIGN_PROVIDER_ORIGIN=https://12ui.com rer deploy --environment production
  ```

  Storing them with `npx wrangler secret put DESIGN_PROVIDER_API_KEY --name mango-production`, which also asks for the value at a prompt (and the origin the same way), works too.

Operators with draft-editing access can then spend from your 12ui account; Mango shows an estimate before each paid step and records each request with the campaign's costs. See [Write your first newsletter](./first-newsletter.md#design-with-12ui) for how it works and what is sent to 12ui.

## Before you send

Local checks and a deploy do not prove that mail works. Continue with [Team and settings](./team-and-settings.md) and [Approval and sending](./approval-and-sending.md).

> **Tip:** Want to look around with sample contacts and campaigns first? Try the demo at [demo.run-mango.com](https://demo.run-mango.com): a private copy that sends nothing.

## Add a SendGrid event webhook

Delivery status reads **Accepted** until SendGrid's signed Event Webhook reports back. To add one:

1. In SendGrid, open **Settings → Mail Settings → Event Webhooks**, create a webhook with the URL `https://<your-deployment>/webhooks/mail/sendgrid`, select the delivery, bounce, dropped, deferred, spam report and unsubscribe events, and turn on **Signed Event Webhook**.
2. Copy its **verification key** (the public key) into `MAIL_WEBHOOK_SECRET` in `.rer/hosted.env`, or `MARKETING_MAIL_WEBHOOK_SECRET` for the separate Managed newsletter connection.
3. Pass the private file and set the secret on the running Worker without a rebuild.

```bash
rer deploy --environment "$MANGO_DEPLOY_ENV" --env-file .rer/hosted.env --set-secret MAIL_WEBHOOK_SECRET
```

For the separate Managed marketing connection, set `MARKETING_MAIL_WEBHOOK_SECRET` in that command instead. New sends then show **Delivered**, bounced and complained separately. A SendGrid account has a limited number of webhooks; if they are all in use, see the next section to reuse one.

## Use an existing signed event receiver

For SendGrid delivery reports, use the provider's signed Event Webhook directly at `/webhooks/mail/sendgrid`, or have an existing signed receiver forward the whole request there. Transparent forwarding can reuse an existing hook without another webhook slot. First establish that the receiver permits forwarding, receives the required event types and has an appropriate account scope; Mango cannot discover these permissions for you.

Configure `MAIL_WEBHOOK_SECRET` (or `MARKETING_MAIL_WEBHOOK_SECRET` for the separate Managed marketing connection) with that Event Webhook’s real public verification key. The path and `MAIL_WEBHOOK_ID` do not authenticate SendGrid events. Forward the original body bytes and both `X-Twilio-Email-Event-Webhook-Signature` and `X-Twilio-Email-Event-Webhook-Timestamp` headers unchanged. Do not parse and re-encode JSON, split or filter batches, replace timestamps, or sign with a relay key. Mango verifies the exact bytes before decoding the event JSON. The original timestamp must still be within five minutes; delayed forwarding does not relax that check. A `204` acknowledges completed ingestion in Mango; reliable forwarding and acknowledgement handling remain the receiver's responsibility.

A whole batch may include other applications' addresses. Mango retains unmatched facts and applies valid address-level complaints, suppressions and hard bounces even without a matching Mango send. Choose a trusted event/account scope deliberately. Filtering the batch at the relay invalidates its signature. An unsigned or OAuth-only existing hook does not satisfy this verifier. See [SendGrid Event Webhook security](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features) and [Delivery reports](./delivery-reports.md).

Signed Inbound Parse authenticates received email, not outgoing delivery events. Mango has no Inbound Parse intake or reply inbox. Do not forward multipart Parse messages to the outgoing event URL or turn them into fabricated delivery facts. A separate receipt/reply integration would need its own public key, unchanged multipart body and boundary, replay handling and receiver trust design. See [SendGrid Parse security](https://www.twilio.com/docs/sendgrid/for-developers/parsing-email/securing-your-parse-webhooks).

This forwarding design is locally signature-tested. Existing receiver access, live signed event ingestion and normal cron delivery remain unproven. The reviewed hosted installation required adjustments and manual Queue dispatch, and its account had both Event Webhook slots occupied. No live account configuration is changed by these instructions.

## SendGrid from Settings

An Owner can review a SendGrid key in Settings → Sending. Mango reads the key permissions first, then names the provider account, its own event webhook URL, event list and signing before Connect authorizes any provider change. The connection key is encrypted installation authority; exports and restored archives carry no active sending connection. A broader key is labelled with the restricted permission list.

Mango creates its webhook disabled, enables signing and reads its verification key before enabling event delivery. If signing or key read-back fails, it deletes the webhook it created. It changes only its saved webhook id, preserves other webhooks and reuses its own on reconnect. A provider account with every enabled-webhook slot occupied is refused before a create call. Use the existing signed forwarding route in this guide when no slot is free; Mango never disables another webhook to make room.

For a connection made in Settings, campaign approval and flow activation remain blocked by `delivery-events-missing` until the Owner sender check has a verified signed delivered event. A provider test event, unrelated signed delivery or replay does not establish that proof. Disconnecting does not resume deployment-input sending.
