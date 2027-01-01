# Mango operations

The checkout pins rer, Node and pnpm in `package.json`. Application lifecycle commands use the installed `@runeditrun/rer` package, and package scripts invoke the same command. Start with [Run it locally](RUN-LOCALLY.md#install-from-a-checkout) for pinned tools and the registry fallback. `describe --json` reports verbs/flags, `check --profile first-party` validates structure without configuration, and `doctor` diagnoses tools and missing inputs without provider requests or private values.

The newsletter profile needs email only. Commerce, SMS, AI and design generation are optional: leave each disabled group absent; partial enabled groups fail with missing names. `verify` runs contract/source checks, operations tests, typecheck, production build and local browser journeys. Run affected tests while editing; CI is the complete wall. Local success does not prove hosted operation or delivery.

## Keep Mango running

Three jobs, each in order. Most installations need nothing else from this page. The "isolated return" sections further down are only for a maintainer who goes back past one release.

"Local" means a copy on a computer (`rer dev`). "Hosted" means the Worker in the company's own Cloudflare account. `production` is the name of the deployment: use yours. For commands without `--env-file`, load the private deployment file first (`set -a; . ./.rer/hosted.env; set +a`).

### Back up and restore

A backup is two things kept together: the archive and the private settings. Without the matching settings the archive cannot be restored, and nobody can make them again.

**Restore only the latest backup by itself.** Make a fresh backup after every erasure. Confirm that the latest backup includes all erasures and opt-outs before importing it. If it is missing, damaged, contains bad data or you cannot confirm this, keep the recovery copy isolated with sending off and ask the installation maintainer for help.

Never use an older backup, even with `--journal` and even if Mango accepts it. In public rer 0.2.282, the shared Base restore code can bring back erased people. See [Erasure and older archives](docs/backup-and-export.md#erasure-and-older-archives).

**Back up a local copy**

1. Stop it: `rer dev --stop`.
2. `rer export --output exports/2026-12-23.rer`
3. `git bundle create exports/source.bundle HEAD` keeps the source with the company's own commits, which the public repository does not have.
4. Copy both files and `.dev.vars` to a private place off this computer.

**Prove the copy.** Use the latest backup alone in a new folder. Replace `2026-12-23.rer` below with its actual filename. Leave the running copy alone.

1. `git clone source.bundle NEWFOLDER` (or check out a newer Mango release) and run `rer install` in it.
2. Copy the saved `.dev.vars` into it first. Make `exports/` there and copy the archive into it. Both files need mode 0600.
3. `rer import --input exports/2026-12-23.rer --yes`. The folder must hold no data yet, so run this before `rer setup`.
4. Export again: `rer export --output exports/check.rer`. The last line of both files carries a `contentHash`. The same hash means that every record and every file came back. This holds only on the same version, before `rer setup` and `rer dev`, and without `--journal`.
5. To look at it, run `rer setup --port 8899` (the saved settings name the port of the running copy), then `rer dev`. The first `rer dev` may download a browser. Where that is blocked, set `PLAYWRIGHT_BROWSERS_PATH` to a folder that has one.
6. Stop it again with `rer dev --stop`. It holds the same waiting letters and the same private data, so never give a test copy a mail key.

**Restore a local copy.** If the current installation is sound, stop it and back it up first. Follow steps 1 to 4 under **Prove the copy** with the latest backup alone. Check the time printed by the import with the owner. Before starting Mango, confirm no later deletions, unsubscribes or blocks are missing and no waiting letter has already gone out. If any check fails, keep the copy isolated and get help. Otherwise run `rer setup` and `rer dev`.

**Not in the archive.** After a restore the owner invites the team again, connects the sending account, Stripe, WooCommerce and reviews again, gives agents access again, allows link hosts again and repeats the sender check. Letters that were waiting when the backup was made wait again.

**Back up a hosted installation.** One command for the whole installation does not exist yet. Save all four:

1. `npx wrangler d1 export mango-production-db --remote --output exports/hosted.sql`
2. The bookmark that `npx wrangler d1 time-travel info mango-production-db` prints. Cloudflare can take the database back to it for a limited time, at most 30 days.
3. The files in the bucket `mango-production-assets-bucket`. The export does not hold them.
4. `.rer/hosted.env`, `.rer/deploy/production.json` and, if it exists, `.rer/deploy/production.secrets.env`.

Make this backup at a quiet hour. Mango does not answer at all while its database is copied in step 1: about five seconds with a small store, longer with a larger one. A health check in that time fails and needs no repair.

`rer import` does not read the `.sql` file. Taking a hosted database back has not been tried by Mango's maintainers. It brings back deleted people and lost unsubscribes, and a letter that went out after that moment waits again and would go out twice until its send-by time has passed. Keep the database intact and contact the deployment maintainer for help. Never rewind it to undo an update.

### Update

1. **Read** `agentUpdateInstructions` in `RELEASE.json` and [Recovery for v0.5.62](#recovery-for-v0562). Before a hosted upgrade follow [Hosted Worker recovery](#hosted-worker-recovery).
2. **Settle** what waits for the owner at `/agents`. If the owner cannot be asked, leave it unanswered. You may have to ask again after the update. For the forward update, scheduled letters can stay scheduled. With the owner record the revision, audience size, scheduled times, send-by times, extensions, pauses and handoffs. Identify requests for more time separately from new schedules. Never run old and new schedulers or consumers together.
3. **Back up** as above. Write down the version you leave. Local: with `rer dev` stopped, also copy the whole folder (`cp -a mango mango-before-update`). Keep that copy offline.
4. **Merge** the release into your checkout and install its tools:

   ```sh
   git fetch https://github.com/just-every/run-mango.git refs/tags/vX.Y.Z
   git merge FETCH_HEAD
   rer install
   rer build
   ```

   Use the merge, not `git pull --ff-only`: setup saved the company's answers as a commit of your own, so the pull refuses.

5. **Switch.** Local: `rer setup`, then `rer dev`. Hosted: `rer deploy --environment production`. Both apply the new migrations, each once. Never apply or skip one by hand.
6. **Check** three things. `/health` answers `ok` with the new `version` (a local copy says `null`: read `package.json`). After some minutes its `schedule` says `observed` and `completed` (on a new Worker Cloudflare can take up to two hours to start it). Compare the schedules with your notes, including any approved extensions. Recheck each pending request against the current rows before deciding. [Check delayed copies](#check-delayed-copies) and make a fresh private backup after any erasures finish.

Before a hosted retry, repeat [Hosted Worker recovery](#hosted-worker-recovery) checks. Only retry the same command from the same commit when those checks pass.

**The way back.** Prefer a repaired forward update. A rollback changes the code on the same current stores. Never start the pre-update folder or import a backup to undo an update. Before any switch back, follow [Return to v0.5.61](#return-to-v0561) with the current data and settings. If you cannot preserve them, stay isolated and get help.

Hosted: `rer deploy --environment production --put-back VERSION_ID`, with the ID of the Worker version that the deployment replaced. It puts the earlier Worker over the same database and undoes no migration. Use it only for the release directly before, and read [Hosted Worker recovery](#hosted-worker-recovery) and [Recovery for v0.5.62](#recovery-for-v0562) first. Never deploy an old checkout.

### It stopped working

Look before you change anything. These four answers name nearly every cause:

1. **`/health`**. Read `status`, `version` and `schedule`.
2. **The log**: `npx wrangler tail mango-production` for two minutes. Local: the log file that `rer dev` names.
3. **Open migrations**: `npx wrangler d1 migrations list mango-production-db --remote`
4. **Mail**: `mango.setup.status` through the agent door, or Settings.

| What you see | Cause | Mend |
| --- | --- | --- |
| `/health` says `misconfigured` and names a setting. Or every page answers error 1101 and the log says `… is required` | The setting is gone, after a deployment or a change in Cloudflare | Put the **saved** value back: `rer deploy --environment production --env-file FILE --set-secret NAME` |
| The log says `no such table` or `no such column` | An update stopped before its migrations were done | Run the same `rer deploy` again from the same commit |
| `/health` and the log look fine, no letter goes out, and `mail.missing` holds `provider_key` | The mail provider's key expired or was deleted | The owner makes a new key. Set it as `MAIL_PROVIDER_API_KEY` with `--set-secret`. Keep it with the saved settings in place of the old one. A new key ends the sender check. Mango may have sent the owner a new check already ("Confirm … can send newsletters"), otherwise the owner sends one in Settings → Sender identity. Letters wait until the owner presses the button in that email, but not past their send-by time: tell the owner that time. Mango tries again about every five minutes |
| `schedule` is `overdue`, or still `not-observed` two hours after the first deployment | Cloudflare does not start the minute job | First settle the letters that are due (below). Then run `rer deploy` again from the same commit. It attaches the schedule |
| `schedule` is observed with outcome `failed` | The minute job starts and fails | The log names the reason |

**Never make a new `CONTACT_HASH_SALT`, `SESSION_SECRET` or `SESSION_SIGNING_KEY`** for an installation that has data. Mango recognises everyone who unsubscribed by the salt. With another one it would no longer know them. If the saved value is lost, stop and tell the owner. To prove a saved salt, take the address (in small letters) of somebody who unsubscribed. The count is 1 or more with the right salt and 0 with a wrong one:

```sh
printf '%s' "$CONTACT_HASH_SALT:reader@example.com" | openssl dgst -sha256 -r
npx wrangler d1 execute mango-production-db --remote --command "SELECT count(*) FROM surviving_opt_outs WHERE destination_hash='HASH'"
```

**See which letters wait.** This reads the queue even while the agent door is down. Group by step and each copy’s actual times. Queued counts can include copies that no longer qualify.

```sh
npx wrangler d1 execute mango-production-db --remote --command "SELECT s.revision_id, s.id step_id, datetime(COALESCE(p.scheduled_at,s.scheduled_at)/1000,'unixepoch') due_utc, datetime(p.send_by_at/1000,'unixepoch') send_by_utc, count(*) copies FROM recipient_steps p JOIN campaign_steps s ON s.id=p.step_id WHERE p.channel='email' AND p.transport_disposition='queued' GROUP BY s.revision_id,s.id,COALESCE(p.scheduled_at,s.scheduled_at),p.send_by_at ORDER BY 3,4"
```

**After the mend.** `/health` keeps the outcome of the last run until the next minute. Then compare `mango.newsletter.report` for each letter with the list above.

Pass `campaign_id`, match `issues[0].results.revision_id` to the approved revision and read `issues[0].still_open`.

- `rest_finished` means no email copies are queued (`copies_waiting`) or being handed off (`copies_leaving`) and no texts remain open. Outcomes can still be uncertain.
- `copies_unknown` counts email copies whose handoff is still unclear. A recorded unknown after a lost reply counts as a result, so `outcomes_complete` can be true. The unknown proves neither delivery nor refusal.
- `outcome_gaps` can be positive even when `copies_unknown` is zero. It counts email copies whose attempt count differs from the number of retained provider handoff results. Two missing results on one copy count as one gap. `outcomes_complete` requires zero gaps and the approved copy count at every email step.
- Read again at `look_again_at`. If it’s `null`, stop polling. Unknowns and gaps can remain. Use `unknown_can_change` to decide when to reread the issue. Late provider evidence can change the answer.

Review unknowns and incomplete records with the owner. A copy may have arrived. Leave missing results unknown and never resend to find out. See [Check a scheduled issue](docs/agents.md#check-a-scheduled-issue).

**Letters while it was broken.** Check due letters with the owner before restarting work. If you cannot reach the owner, repair the installation within the existing approvals. A queued step can run even while Cron is down. Cancel unwanted mail. On recovery Mango rechecks permission and each deadline. Check `expired_unsent` for missed windows and the other skip reasons for withdrawals, merges and address problems. A step can have both expired and open copies. Never replay mail by hand. Follow [A lost newsletter or welcome response](#a-lost-newsletter-or-welcome-response) for uncertain outcomes.

**Readers while it was broken.** An unsubscribe click or a sign-up that met an error was not recorded. Mail providers and readers may not try again. Tell the owner from when until when that was.

## Source provenance

`edition.json`, `base-copies.json` and `sources.lock.json` identify maintained Base source and the selected immutable revision. `pnpm run source:check` verifies integrity; `pnpm run source:lock` refreshes it after intentional source changes. Mango owns its adapter and contact-authority recovery. The CLI package pin and copied runtime source revision are separate: upgrading the installed CLI does not replace the retained Base auth/mail source under `src/vendor/base`. Only `/auth/setup-complete` imports operator-auth from the installed package for its local completion handshake; ordinary email access continues through the retained runtime source. The installed package supplies both the CLI and deploy kit; neither is vendored in Mango. The shared rer deploy kit is the only deployment implementation. Selected unchanged runtime copies remain byte-exact; the portability journal, import and staged check are Mango adaptations with immutable Base origin mappings. Local guides and reduced environment/diagnostic helpers are adaptations. Base owns its omitted standalone tests and fixtures.

## Authentication

Base operator-auth owns native sessions, one-use confirmed magic links, operator authority versions and last-active-operator protection. The owner assigns each operator a product role (Owner, Admin, Manager, Author, Analyst or Support); new operators start as Admin. Setup declares optional `oidc-provider@1` with cardinality 1 through `IDENTITY_PROVIDER`, registering `/auth/oidc/auth/callback` and `/auth/oidc/auth/logout`; leaving it empty retains email-link sign-in. `/auth/setup-complete` delegates only the local completion handshake to the pinned Base package, which requires the local CLI proof and an active owner; production cannot use it. Migration 0043 adds Base authentication settings without rewriting existing operator/session tables. Local setup claims one first owner and stops its temporary application without requesting a sign-in email. Repeat setup keeps the saved private settings and existing owner, but rer runs the build, migrations and temporary application again without requesting a sign-in email. It is not read-only: authentication records and SQLite runtime files can change, as do build outputs, command receipts and redacted diagnostic logs. Omitting --port reuses the saved origin. Configuration generators and resolved deployment declarations write only when their contents change. Production builds use wrangler.production.toml; local dev, preview and migrations use wrangler.toml. Building or repeating a deploy dry-run with unchanged inputs preserves both configuration files and private settings; build outputs, receipts and diagnostic logs may be regenerated. Dev’s automatic sign-in creates real authentication records. After readiness checks, open the printed private `RER_OPEN` entry in a browser as the selected local persona. It carries the checkout’s dev key in its fragment, distinct from an emailed one-use sign-in link. Keep it private. Local development and preview expose no captured-mail inbox/outbox page and send no sign-in email. `rer preview` serves a fixed local build (`.seed/preview`) over the same local state; it runs no schedules and cannot serve private build-server files. `build` leaves local `wrangler.toml` in place so dev works afterwards.

`/signin` accepts an HTML POST before hydration. Link GET/HEAD renders a confirmation form without consuming it; the affirmative POST creates the native cookie. Private documents, APIs and Start server functions validate the session independently. Native local development admission sends no email and requires no mail provider. Confirmation, invitation and other emailed proofs require a hosted installation with configured mail. Messages and token-bearing links must never appear in command logs. Use browser admission for local access and the normal receiving mailbox for email proofs.

Apply migrations in filename order. Preserve attribution profiles, invitation cancellation records, Base triggers, bootstrap admission and operator-version history. Cancelling an invitation invalidates its links and leaves durable inactive admission state; reactivation cannot revive it. Settings distinguishes pending and active operators and reloads after removal conflicts.

Hosted configuration uses canonical `OWNER_EMAIL`, `SESSION_SECRET`, `SETUP_TOKEN` and HTTPS origin. A separately selected compatibility binding profile uses `INITIAL_OPERATOR_EMAILS`, `SESSION_SIGNING_KEY` and `AUTH_SETUP_TOKEN`; conflicting authorities are refused. Keep independent random keys and exact private backups. Owner admission is an explicit authenticated operation, never inferred from a push or command name.

## Mail and sender authority

Managed hosting includes transactional mail without a provider account or an owner-supplied provider API key. Run Edit Run provisions `MAIL_PROVIDER=rer`, the sender in `MAIL_FROM`, the HTTPS relay endpoint in `MAIL_RELAY_URL` and a private relay credential in `MAIL_API_KEY`. Keep that credential server-side; it is supplied by Run Edit Run, not copied from a SendGrid or Resend account.

### Where mail settings go

Choose one connection in an owned mode-0600 file passed to `rer deploy --env-file FILE`. On first deploy, `MAIL_PROVIDER` overrides the `sendgrid` default. Leave `deploy.json` and Wrangler vars alone. A repeat deploy keeps existing secrets. Use `--set-secret` with the changed names and the private file for deliberate replacements.

**Direct mail (Free or Assisted).** Use the same provider for sign-in, subscription confirmations and newsletters. Set the verified sender in `MAIL_AUTH_FROM` and its provider key in `MAIL_PROVIDER_API_KEY`. Configure’s `MAIL_FROM` and `MAIL_API_KEY` are alternatives and take precedence if filled. Use one pair. Leave every `MARKETING_MAIL_*` field empty. Even a complete separate group stops startup on a direct connection.

- **Resend** requires `MAIL_PROVIDER=resend`, `MAIL_WEBHOOK_SECRET` (the Svix signing secret) and `MAIL_WEBHOOK_ID` (the same webhook’s ID) for `/webhooks/mail/resend`. The provider key must let Mango send mail and read the domain list and details. Skip Connect in Settings. This route needs no webhook management or extra permissions for optional message lookup.
- **SendGrid** uses `MAIL_PROVIDER=sendgrid`. Both webhook fields are optional. For signed events, `MAIL_WEBHOOK_SECRET` is the Event Webhook’s base64 SPKI ECDSA public verification key. Without it, sends stay **Accepted**, never **Delivered**, and `/webhooks/mail/sendgrid` rejects requests.

**Run Edit Run relay.** A plain `rer deploy` from a connected computer asks the Business for this tool's sender. An agent that called `rer business call mail.sender` writes the returned `MAIL_PROVIDER`, `MAIL_FROM`, `MAIL_RELAY_URL`, `TEXT_RELAY_URL`, `MAIL_API_KEY` and, when given, `MAIL_SUBSCRIBE_SITE_KEY` exactly as given, one per line in a temporary owned mode-0600 file, runs `rer deploy --environment production --env-file FILE`, then deletes that temporary file.

**Only `MAIL_PROVIDER=rer` supports a separate `MARKETING_MAIL_*` connection for newsletters.** Keep the relay for sign-in and confirmations. For [Business relay newsletters](#newsletters-through-run-edit-run) leave the whole marketing group empty. To use your own provider instead, add `MARKETING_MAIL_PROVIDER=sendgrid` or `resend` and `MARKETING_MAIL_API_KEY`. SendGrid’s `MARKETING_MAIL_WEBHOOK_SECRET` is optional. Resend requires both `MARKETING_MAIL_WEBHOOK_SECRET` (Svix signing secret) and `MARKETING_MAIL_WEBHOOK_ID`. A partial group fails.

A Business tool's relay key (mail.sender's answer) sends no confirmation mail through `MAIL_RELAY_URL`. With its `MAIL_SUBSCRIBE_SITE_KEY` Mango confirms visitors through the relay's subscriber route instead: the signup form shows the relay's Turnstile widget (action `subscribe`), Mango hands every visitor's token unverified to `POST /api/managed-mail/subscribers/check` before it reads its list, answers the visitor, and only then asks `/api/managed-mail/subscribers/confirm` with the pass from that check where a confirmation is due. The relay mails its own confirmation with its own Confirm link, and the minute Cron reads `/api/managed-mail/subscribers/status` back and marks the subscriber confirmed. The relay answers this only once the owner has proved the Business's domain by DNS or Cloudflare. Give `MAIL_SUBSCRIBE_SITE_KEY` in the deploy's `--env-file` with the other mail.sender settings: a plain connected `rer deploy` keeps the mail settings a Worker already holds, so an existing Worker without this key confirms no visitor until it gets it: put the answer's `MAIL_SUBSCRIBE_SITE_KEY` in an env file and run `rer deploy --environment production --env-file FILE --set-secret MAIL_SUBSCRIBE_SITE_KEY` (a Worker that already holds a relay key keeps it). Asking mail.sender again replaces the relay key at once; after that, set `MAIL_PROVIDER,MAIL_FROM,MAIL_RELAY_URL,MAIL_API_KEY,MAIL_SUBSCRIBE_SITE_KEY` together with `--set-secret`, or every relay call is refused as a revoked key. Mango cannot verify the relay widget's token itself, so these signups use the unchallenged signup capacity. A refused check has one answer for everybody: 400 for a failed or missing visitor token, 429 with `Retry-After` for the relay's sign-up limits, and 503 for the rest (domain not proved, a revoked key, no answer, or a relay without the check call: such a relay takes no signups until it has it). A confirmation the relay refuses after the answer (an address the relay already lists as confirmed, an operator-entered or imported contact, a pass that is too old) ends at once, so the visitor's next signup is a fresh request; the contact history says that no confirmation was sent, and Settings counts `delivery-failed`. Refused checks count as `mail-service-busy` or `mail-service-unavailable`. The Worker logs `mango.relay_mail_refused` with the route, status, the relay's code and the cause, never the address or the pass. Signup work that failed after the answer logs `mango.signup_unfinished`. Without `MAIL_SUBSCRIBE_SITE_KEY` a Managed installation key keeps confirming through `MAIL_RELAY_URL`.

### Newsletters through Run Edit Run

With a Business tool's mail key and `MAIL_SUBSCRIBE_SITE_KEY`, Mango sends newsletters and campaigns through the company's relay. Mail comes from `notifications@` the company's own domain, under the company's name. Replies go to the saved reply-to address when it is the company's own: on its domain, the owner's verified email or the support email saved in Run Edit Run. With any other address, mail to people outside the company waits and the campaign says so, and subscriber mail goes out without it.

**Coming from v0.5.44 or older with a Business mail key.** Look for opt-outs recorded by mistake BEFORE the update, because what Mango hands over cannot be taken back. An installation that already holds its key and `MAIL_SUBSCRIBE_SITE_KEY` then needs no new call and no redeploy. The update itself starts handing over its readers' own opt-outs within about a minute, up to 1,000 addresses a minute, and Run Edit Run keeps them for good. The installation can also write to readers who confirmed through Run Edit Run, without the switch below. Only a Business tool without `MAIL_SUBSCRIBE_SITE_KEY` has a step to do: set that value alone from the earlier `mail.sender` answer, or, if that answer is gone, call `mail.sender` again and redeploy at once with all five mail settings, because the call ends the old key. If a send later reports `company-mail-key`, the key itself is refused, and the same call and redeploy mend it. With the company's own SendGrid or Resend connected nothing is handed over. This was read in the code, not run against Run Edit Run's live mail.

- **The owner's one step.** Mail to customers and prospects is off until the owner turns it on in Business > Settings > Domain, "Mail to customers and prospects". It then stays on. No agent can turn it on. While it is off, a campaign that includes anyone else than the subscribers below is refused at approval with that reason and stays a draft. A customer flow can be turned on, but its messages wait and end unsent when they are too late. The first agent draft, review or flow preview that meets the switch carries `owner_request.ask_now: true`; later ones carry the date instead.
- **Two routes.** People who confirmed through the relay, or were carried in, get the relay's subscriber mail and need no switch. Everyone else gets outside mail. Mango asks the relay which one applies to each person.
- **Once each.** Every email step of a campaign has one `messageKey`, and each person's email is handed over once. When no clear answer comes back, that email stays unclear, the campaign lists it for review and Mango never sends it again, not even under the same key. It counts as received for the time between two emails. This is the same rule as with SendGrid and Resend. After two such emails in a row Mango waits five minutes before the next one, then fifteen, then half an hour after each, until one is answered. So a fault at the relay costs a few readers their letter and not the whole list. Everybody who runs Mango gets one email about it, at most one a day.
- **Accepted is not delivered.** The relay's `202` shows as **Accepted**. If the relay later reports that it refused the message, that person shows as failed and is not sent it again. The relay reports no delivery, open or bounce.
- **Opt-outs go both ways.** From the first minute after the connection works, also while the switch is off, Mango gives the relay every contact who said stop themselves and has not confirmed since: their own unsubscribe, a complaint their mailbox reported, an opt-out your team or an agent recorded for them, an unsubscribe in an imported list, and a stop another tool of the company passed on through `mango.stops.take`. Each goes with the time the person said it, so one that arrives late ends nothing they agreed to since. New ones follow within a minute. A topic turned off, a pause or a slower pace stays in Mango: leaving one newsletter is not a stop for the company. A bounce, an owner block, a block another system posted, and any block whose reason Mango cannot tell stay in Mango and still stop its mail. People who never gave permission are not given either. An opt-out recorded for an address that is no contact in Mango stays in Mango too. The relay ends all of the company's marketing mail to an address it is given, for good, and takes no address back. The relay's own opt-outs are recorded as unsubscribes in Mango, end list and outside mail alike, and only a subscription the person confirms afterwards opens the list again. That holds when they stopped in another of the company's tools and then sign up on Mango's form.
- **Limits.** Outside mail is limited to 3 a day for one person, 200 an hour and 1,000 a day for the company. Subscriber mail is limited to 1,000 an hour and 5,000 a day. Mango keeps the rest queued, says so on the campaign and carries on until the send-by time, when whoever still waits ends unsent as `send-window-expired`. Give a large list a send-by time long enough. Approval stops when it is too short and names one that is long enough. It counts Mango's own pace too, which is 10 a minute unless `MANGO_EMAIL_HANDOFFS_PER_MINUTE` says otherwise. Mango asks about ten people a minute whether they are subscribers. Until it knows, approval counts them as outside mail, so for a list just imported a later check can allow a shorter time. The count assumes that nothing else is sent meanwhile, and does not see what your other tools send. The time it names leaves half an hour to an hour and a half to spare. If the minute job stands still for longer, some people can still miss the letter.
- **Footer.** The relay adds the footer, postal address and one-click unsubscribe, so Mango leaves its own out on this route only, with its link to choose topics or fewer emails. On outside mail Mango names the reader's own one-click link in `listUnsubscribe`, so the relay treats the letter as a newsletter and not as a sign-in or receipt. A test copy, which you send to an address you choose, does not carry it. Each part of an email is limited to 64 KB and the subject to 200 characters.

An installation's own Managed mail key, without `MAIL_SUBSCRIBE_SITE_KEY`, still sends only sign-in and confirmations.

Keep `MAIL_PROVIDER=rer` and the relay credential for transactional mail when adding your own marketing connection. The saved business sender, reply-to, postal footer, unsubscribe headers and provider/DNS sender evidence authorize newsletters sent through that connection. Without one, an installation that has no Business tool key cannot approve a newsletter. Provider event verification, reconciliation and credential fencing use the marketing connection; no uncertain handoff is resent with another provider or credential.

This selected provider is the Managed mail exception to BASE-DATA-005 in CONTRACT.md. RER receives only the recipient, subject, text and optional HTML, with the private credential authenticating the request. Mail depends on active Managed access and a valid credential; revocation or service failure is an owner-visible delivery problem. Free and Assisted hosting retain their independent own-provider connections.

### Direct provider events and sender checks

Transactional sign-in uses Base mail directly. SendGrid newsletter submission also uses Base mail. Its delivery correlation metadata provides no deduplication. To add signed events later, supply the verification key in the private file and run `rer deploy --environment NAME --env-file FILE --set-secret MAIL_WEBHOOK_SECRET`.

For a separately authorized installation, configure SendGrid's signed event webhook at `https://<deployment>/webhooks/mail/sendgrid`. Incoming original bytes are verified by Base before normalization; supported facts persist through Mango's existing inbox, destination suppression and conflict/replay safeguards before success. Submissions, processed events and delivered events remain distinct. SendGrid uses the approved single-attempt policy; uncertain handoffs require operator review and never automatically retry. Configure the account-level webhook setting separately and verify live events before relying on delivery evidence. Sender lease, consent, saved revision and approval checks are unchanged. Resend marketing mail follows the same single-attempt rule and needs no duplicate-protection setting. Its signed events settle unclear copies, and message lookup is optional; it does not inherit claims from Base transactional mail.

In Settings, check that the provider domain and DNS records pass, then send the sender check to your sign-in address. Confirm from its one-time link only if that message reaches your inbox outside spam or junk. Sign-in, a successful deploy, provider/DNS checks and signed delivery events alone cannot prove inbox placement. Confirmation lasts at most 30 days and depends on current provider and DNS evidence.

An optional [trusted connector](#sender-verification) can verify the original message’s authentication. This alone cannot show which folder received it. Configure both `MAILBOX_RECEIPT_URL` and `MAILBOX_RECEIPT_RECIPIENT` (the deploy kit stores both as Worker secrets) to select the authenticated production receiver connector and its diagnostic recipient. One-sided configuration rejects deployment before the build and also rejects Worker startup. Leave both unset to keep the receiver off. Only add the connector’s diagnostic recipient and explicitly approved extra test destinations to `MANGO_TEST_EMAIL_ALLOWLIST`. The normal inbox check needs neither a connector nor extra test addresses.

Owners and Admins can also type up to five email recipients in campaign review. Test attempts share the UTC-day allowance in `seed.json`, and unsubscribe or suppression restrictions still refuse a destination. Every active operator’s sign-in address is eligible for configured test sends, even without this list; this permits them to receive unapproved draft content.

## Deployment

### Hosted Worker recovery

This supersedes earlier Mango rollback instructions, including those in signed releases. Redeploying v0.5.13 from an old checkout can reinstate stale secrets. Never redeploy an old checkout, switch versions manually or detach queue consumers by hand.

- Before upgrading and before every hosted mutation, retry or restore, verify that the first `rer` on the actual job’s PATH is a released launcher qualified to check secret inheritance. A checkout pin alone is insufficient.
- Use only a supported recovery path after a completed deployment. Match the receipt to this environment’s serving Worker and the recorded predecessor to the intended signed source and exact prior Worker version ID. Require the upload acknowledgement to prove all secrets were inherited without replacement across that exact pair. On every attempt, confirm the versions are adjacent in provider history, settings and bindings are unchanged, resources and queue consumers still match, and the prior Worker supports the current D1 schema.
- Never restore a previous Worker using a pre-fix receipt with unreadable secrets, even if you believe nothing changed. Installing a newer launcher cannot supply missing proof. If any check fails or is uncertain, including on a partial retry, stop. Preserve the serving Worker, settings, D1, R2, queued jobs, receipt, journal and private backups. Refer privately to the deployment maintainer.

Discarded campaigns stay cancelled. A Worker return must never rewind campaign history or replay sends. Local restore drills in an empty checkout are separate.

#### Delegated signup pages across Worker versions

Apply 0126 once after 0125 for v0.5.35. Preserve the private revisions and
lookup indexes on return to v0.5.34. Keep the existing landing pages,
assets, captures, consent, audit, review and retry records through recovery.
The earlier Worker serves ordinary landing
pages but cannot enforce Business holds on a delegated page.

Before a return, close admission, withdraw the form delegation, reconcile
all approvals and reviews, drain in-flight writes and **unpublish every
delegated page including held pages**. Use the exact publication’s review
undo at `/agents` or the owner’s
**Audience → Signup landing pages → Unpublish**. Pause alone is insufficient.
Check each public URL and its `/info` for HTTP 404. Repeat after each
switch before reopening traffic. Images at `/media/` are shared and remain
public after removal. The following query must return zero before the
earlier Worker can serve traffic.

```sql
SELECT count(*) FROM signup_landing_pages
WHERE id GLOB 'form_*' AND unpublished_at IS NULL;
```

Keep the current Worker if any check fails. Follow the hosted recovery rules
above. Avoid mixed serving versions. Keep already issued confirmations,
charges and withdrawals intact. On return to the newer Worker, rediscover
tools with current grants, read back the retained review and form counts,
and verify removed pages remain closed. Never replay publication or mail to
reconstruct history. Use a fresh slug and review for a replacement.

#### Managed signup reports across Worker versions

With `MAIL_PROVIDER=rer`, the minute job posts `site.confirmed_signup` to the
relay's `events` route. Each contact has one opaque key across lists and
reconfirmations. For new reports, `source_day` is the UTC calendar date
(`YYYY-MM-DD`) of the first completed email confirmation in Mango, including
a successful relay read-back. Midnight UTC begins a new day. Neither capture
time nor a later retry determines that day. Business keeps its receipt time.
The report contains only the type, key and optional day. CSV confirmation
times, pending requests and signups without a confirmation do not qualify.

Stop writes and scheduled work and let in-flight jobs finish before switching
writers. Preserve the installation, private backup and existing cursor.
Apply additive migration 0122 before starting the new Worker. It leaves
`signup_report_days` empty. Only a new first confirmation adds a day, in the
same transaction. Old consent records cannot tell whether the relay accepted
an attempt whose acknowledgement was lost. All such contacts keep the original
undated body, even on another list. Never backfill days or rewind the cursor.

Before a downgrade, follow [Hosted Worker recovery](#hosted-worker-recovery).
An older job would omit the day on a dated retry and conflict with a recorded
key. Keep a single writer and choose one of these recovery paths.

- **Drain** by quiescing new confirmations, including relay read-backs, and
  letting the date-aware job finish the backlog. Allow the one-minute settling
  delay and up to ten records per tick. Stop the job, wait for in-flight work
  and verify the cursor row exists. Record the UTC time with `date -u` and
  confirm the pending count below stays zero before switching.
- **Hold** if the relay is paused, an acknowledgement is uncertain or the
  count cannot reach zero. Keep the scheduled writer stopped and preserve D1
  including both report tables and consent history. Resume with the date-aware
  Worker on the same installation. Keep older reporting stopped even after a
  drain if a dated contact can reconfirm or join another list. If reporting
  cannot be isolated safely, defer the downgrade.

```sql
SELECT count(*) AS pending
FROM consent_evidence e JOIN consent_confirmations c ON c.consent_evidence_id=e.id
JOIN signup_report_cursor r ON r.id=1
WHERE e.channel='email' AND e.confirmation_required=1 AND c.channel='email'
  AND c.confirmed_at IS NOT NULL
  AND (e.confirmed_at, e.id) > (r.confirmed_at, r.consent_evidence_id);
```

Only a 201 record or a 200 duplicate advances the cursor. After a refusal or
lost response, retry the identical key and body. Never change a date, strip it
or issue a replacement key to resolve a conflict. An older writer's own new
confirmations remain undated when the date-aware Worker returns.

#### Signup cohorts across Worker versions

New drafts use a dedicated `signupCohort` contact field. Workers that predate it
reject that condition and report unavailable counts. Leave those drafts alone
until a supporting Worker serves them again. Never replace an unavailable rule
with the newsletter list.

The original cohort writer (`ffc30f4d`) stored `signupCohort` on a `topic`
condition. A pre-cohort Worker can silently count that entire topic. Upgrading
does not rewrite stored revisions. Before a pre-cohort Worker can serve any
requests or jobs, including during a mixed rollout, take these steps on the
cohort-aware installation.

1. Stop other draft writers, approvals and scheduling. Keep older readers out
   and drain in-flight changes. Follow the recovery checks above and preserve
   a private backup. Do not mix the original writer with pre-cohort readers.
2. As the owner, call `GET /api/campaigns` without filters. For every returned
   campaign ID call `GET /api/campaigns/{id}/review`. Inspect the revision's
   `draftAudienceId` for a `signup:` prefix and parse both `inclusionRuleJson`
   and `exclusionRulesJson` for `signupCohort` anywhere, including nested groups.
   Check both even when no ID is recorded. The paged newsletter report omits
   raw audience rules. Stop on unreadable rules, mismatches, or affected scheduled,
   paused or in-flight work. Keep historical and discarded revisions closed.
3. For each affected legacy draft, obtain owner authorization, then call
   `mango.issues.review` with `campaign_id`. Verify the exact revision and
   selection. Call `mango.issues.discard` with its current `campaign_id`,
   `revision_id`, `saved_at` and a fresh `idempotency_key`. Stop on conflict,
   sponsorship or refusal. Verify campaign state `cancelled`, revision state
   `discarded` and absence from `GET /api/campaigns?state=draft`.
4. Repeat discovery before any supported recovery. Keep cohort authoring and
   reuse of old revisions, templates and segments suspended on unsupported
   Workers. Resume only after all readers support the rules and fresh review
   confirms the scope. Never rewind storage to reopen discarded work.

### Deploy Mango

`rer deploy --environment production --dry-run` validates/builds locally without provider requests. The pinned rer deploy command provisions the Worker, automatically claims the first owner through native bootstrap, then removes the one-time setup token from the Worker. Mango forwards the managed-owner contract to rer, so rer owns the first claim and token retirement. Repeat deployment keeps the existing owner. These are the deploy command responsibilities; local dry-run evidence does not certify hosted provisioning, owner claim, token retirement or provider delivery. The following recipe supplies the actual deploy inputs for Free and Assisted hosting with your own provider; Managed hosting supplies its relay mail configuration through Run Edit Run. No separate owner claim command is required.

1. Create a private deployment input file once, from the repository root:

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

2. Edit `.rer/hosted.env` privately. Choose `MANGO_DEPLOY_ENV` for this installation (the generated value is `production`). Fill the account ID, scoped API token, owner email, [one direct mail connection](#where-mail-settings-go) including `MAIL_PROVIDER`, and, optionally, initial allowed link hostnames (`MANGO_ALLOWED_LINK_HOSTS`). Leaving hosts empty uses the app’s assigned host; change them later in Mango Settings. Keep the generated authority values. Use one `NAME=VALUE` per line with a single pair of quotes around the value. Never print this file or commit it. Add the business postal address that every newsletter prints in its footer as `MAIL_PHYSICAL_ADDRESS`: ask the owner once; deploy stops before it builds without it unless the Worker already holds it (or give it once with `rer setup --answers`). The hosted sender identity starts from it, the company name and the owner email; change any of them later in Settings.

   For the usual inbox check, use Settings after sign-in. Before choosing the optional connector, check [whether the receiver runner matches your deployment](#sender-verification). Leave its two lines empty to keep it off, or fill **both** `MAILBOX_RECEIPT_URL` and `MAILBOX_RECEIPT_RECIPIENT` (its diagnostic mailbox). The URL must have the form `https://<public-receiver-host>/receipts?token=<private capability>`, using the trusted connector's public DNS hostname, the exact `/receipts` path and exactly one query parameter named `token`. Replace both placeholders with the connector's actual settings; this template is not a usable endpoint. Use its nonempty private capability (at most 4096 decoded characters), URL-encoding the value so reserved characters cannot introduce extra parameters. Do not include a custom port, URL user information, a fragment or whitespace. IP addresses and local/private hostnames are unsupported. The connector must implement the supported Cloudflare Email Routing receipt semantics; a generic mailbox API URL is not sufficient. Keep the entire token-bearing URL private in this file; the deploy kit stores both receiver settings as Worker secrets. Never paste the URL into logs, screenshots, client configuration or shared reports.

   `MANGO_TEST_EMAIL_ALLOWLIST` is optional: tests can go to every active operator’s sign-in address, including other operators, as well as the explicit extra destinations. Fill it with extra comma-separated test addresses, and with the receiver's address when a connector is configured. This allowlist may also be configured without a receiver; it never grants sign-in access. The receiver alone cannot verify provider/DNS authority, and without receiver evidence the owner's inbox confirmation in Settings is the sender evidence. Optional design generation uses the pair described below.

3. Set `organizationName` and `landingSummary` in `src/ext/config.ts`. The owner chooses the newsletter time zone in the app. For [Resend loop inspection](#declared-mail-loop), stage your `OPERATIONS.json` edit too. Deploy requires committed changes. Keep private inputs untracked. No push is needed.

```sh
git add src/ext/config.ts
pnpm run source:lock
pnpm run source:check
git add sources.lock.json
git commit -m "Configure Mango installation"
```

4. From that committed checkout, use a shell without exported Cloudflare credentials. Pass the file directly, without sourcing it first. Replace `production` with the environment you chose.

```sh
rer deploy --environment production --env-file .rer/hosted.env --owner-name "Your name"
```

After a successful health check, deploy claims the first owner without printing credentials and removes the one-time setup token from the Worker. A repeat keeps the existing owner. If claiming fails, deploy reports that the application is deployed but owner admission failed; repeat the same deploy after resolving the reported cause. Open the deployed origin, request an email sign-in link for `OWNER_EMAIL`, confirm it, and complete sender setup. Preserve matching private session and contact authority backups.

Mango resolves the deployment declaration using the private inputs. Receiver and QA inputs are optional secrets. The kit keeps existing Worker secrets when later uploads omit them. Never change `CONTACT_HASH_SALT` on an installation that has data. Keep the successful deployment receipt and matching private inputs together. App version, timing and rate limits still come from `deploy.json` vars. Only the [optional receiver runner](#sender-verification) gives those vars precedence over the private mail selection.

If hosted sign-in email fails, check the private deployment inputs or Managed Configure. Correct the connection before requesting a fresh email. Managed sign-in uses its RER transactional relay independently of the marketing provider. The pinned rer’s `rer signin` prints a one-use owner grant rather than opening the browser privately; do not use it under the owner’s no-printed-sign-in-link rule. That CLI recovery path awaits a Base change. Its existing grants remain single-use, owner-version-bound, audited and limited to fifteen minutes, but those protections do not remove the printing limitation.

To remove a deployment and everything rer created for it (Worker, D1, R2, Queue), run `rer deploy --environment "$MANGO_DEPLOY_ENV" --remove --yes`; rer reads back that each is gone and touches nothing else. Export data first if you want to keep it.

For a forward update, follow [Update](#update).

For 0.2.0, stop local writers and apply migrations in filename order through 0059; keep the existing migration bytes and numbering gaps. Run `rer build` before making the fresh post-upgrade export, including when the production configuration is generated on demand. Migration 0044 retires legacy transfer journals and advances erasure floors. After 0057, add every site that embeds your signup form under Audience → Allowed embed origins; existing iframes remain blocked until allowed. Direct hosted signup stays available.

Choose the same `--environment` as the first deployment. Verify existing and fresh email sign-in and the Worker health after deployment. rer installs updated locked dependencies and keeps the owner automatically. Mango never reads Wrangler credential files.

Names derive from project and environment: `mango-production`, `mango-production-db`, `mango-production-assets-bucket` and `mango-production-mango-jobs`. The kit derives the workers.dev origin from the authenticated account, owns resources and migrations, uploads Worker/assets and verifies bindings plus source/version health after a real D1 ping.

Restore mode on a deployment: set `"MANGO_RESTORE_MODE": "1"` in `deploy.json` `vars` and deploy; product routes and the queue consumer pause (product requests answer 503 `restore_in_progress`). Cron records each actual tick as blocked by restore; sign-in, `/health` and the authenticated transfer routes stay open. Set it back to `"0"` and deploy again after the restore. A hosted restore itself is not yet proven.

Back up `.rer/deploy/<environment>.json`; repeat deployment requires matching ownership state. Same-named unowned resources are refused. Resolve uncertain resource ownership with the Base deploy-kit recovery guide (`modules/deploy-kit/README.md` in the installed `@runeditrun/rer` package), preserving source and data. CI verifies application changes. The Run site workflow automatically publishes marketing pages and documentation; application deployment remains explicit.

## Scheduler readiness

The schedule and results page reads durable actual Worker scheduled entries. A fresh installation reports no tick observed and explains that Cloudflare is starting the schedule. Approval also queues each step due within 12 hours as a Queue message delayed to its exact time, so a first letter leaves on time before the first tick; the step is fenced, so the later Cron dispatch adds nothing. The every-minute schedule is observed only after its Worker handler runs; deploy, approval, health checks and page reads do not establish it. A tick older than three minutes is overdue. Its latest completion, failure or restore/erasure block is separate from that observation. Expired send windows remain closed regardless of scheduler readiness. The actual entry time is separate from Cloudflare’s nominal scheduled slot: a delayed callback records when it really entered Mango. A late completion cannot replace a newer entry’s outcome, including across Worker restarts. A completed tick confirms scheduling checks, never provider acceptance or delivery.

## Email eligibility at dispatch

As owner, open the campaign’s schedule and results page. For a specific approved
revision, use the signed-in owner session to read
`GET /api/campaigns/{campaignId}/results?eligibilityRevisionId={revisionId}`.
The revision must belong to that campaign and have an email step. This view
returns counts only.

- `atApproval` is the saved eligible email count from the approval transaction.
  Each step starts with that same group. Never add steps to count readers.
- Each recipient’s first recorded decision per step is either a passed check at
  the guarded handoff or an audience exclusion. Permission includes channel
  consent, suppression and recipient preferences. Membership covers a failed
  inclusion or a matched exclusion rule. Only the first blocking check counts.
  Other checks include frequency and dormancy. Later retries still check live
  authority and eligibility.
- `atDispatch` is null until the whole group has evidence. `observed` covers
  only recorded decisions. Older sends, cancellation or a closed send window
  can leave gaps permanently. A verified zero means nobody qualified.
  `recordedAcceptances` counts provider acceptance timestamps separately.
  A passing check can still lead to a refusal or an uncertain outcome.
  Provider evidence can arrive later.

### A lost newsletter or welcome response

1. Check the original issue revision or welcome run and the provider used
   for that attempt. A passed dispatch check or a started request can
   coexist with zero recorded acceptances and zero deliveries. A lost
   response can mean the provider took the message. Never retry it, change
   providers or make a replacement send to find out.
2. Check signed events and the original connection's supported lookup.
   Preserve receipts, request identities, clocks, consent and suppression
   records. A matching acceptance can arrive after delivery. Either can
   arrive after cancellation or retirement. Leave missing times unknown.
   Escalate gaps to the owner and keep unresolved work isolated. Never
   manufacture a timestamp, clear a fence or edit a recipient row.
3. For the same retained contact, newsletter review and both dispatch
   paths count an unresolved email as possibly received when its handoff
   started. This includes an expired lookup marked `outcome-unconfirmed`.
   It holds the ordinary window and any longer reader interval, then stops
   holding later issues. The unclear copy itself is never sent again. A
   definite refusal without submission leaves no such reservation. A
   recorded handoff, provider acceptance or delivery supplies the real
   occurrence in that order of preference and replaces the start. A 202
   without a message ID can record acceptance while tracking remains
   uncertain. Only separate delivery evidence confirms delivery. The
   campaign page lists each affected reader until the outcome is known.
4. Recheck the original counts. For an issue frozen at two, one frequency
   exit and one eligible reader give `atDispatch: 1` and one `other`
   exclusion. The welcome report counts a frequency exit under
   `frequency_exits`. Neither proves an acceptance. Late facts update the
   original step only. Never expand a frozen audience or reopen an exit.
   A new review still needs current permission and all existing approvals.

Protection uses retained email steps under the same contact ID. It cannot
recover missing attempts, link erased identities or see sends outside Mango.
After a merge it sees nonqueued steps moved to the survivor. It cannot
associate rows still under another ID by comparing destinations. Counts
alone cannot identify the affected readers. Do not combine private
reports to reconstruct them.

Before any Worker change follow [hosted recovery](#hosted-worker-recovery)
and [isolated undo](#exact-policy-input-and-isolated-undo). Earlier builds
including the signed .37 Worker can miss an unknown send. Never mix writers.
Keep ingress, agent reads, Cron, dispatch and all queue consumers isolated
through undo and return. If uncertainty remains, stop on the serving build.
Keep the matching rer and restore bridge. Preserve current storage
through 0146, including 0093’s unsubscribe field, original receipts and all
authority and erasure history. Keep signup evidence private and withdraw
confirmation access before undo. Stop alone cannot isolate an older build.
Recheck the ledger and retirements and complete the [withdrawal and epoch
checks](#recovery-for-v0562) on the matched return build before reopening. Never replay, expand scope or rewind storage.

### Recovery for v0.5.62

From .61 keep rer 0.2.282, both migration ledgers through 0146 and the
current D1 and R2 stores. There is no migration.
Read each intervening [release](CHANGELOG.md) when starting earlier.
Before a hosted change follow [Hosted Worker recovery](#hosted-worker-recovery)
and verify the qualified released launcher on the actual job PATH.

1. Let a running import finish, or press **Stop**. One that started on
   .61 keeps the rows and permission it was started with.
2. Follow steps 1 and 2 of [Recovery for v0.5.60](#recovery-for-v0560).
   They preserve open work, pause writers and agents, settle leases and
   handoffs, take the private backup and switch one matched version.
3. Reload the Import page. A list previewed on .61 that used a
   confirmation answers 409 `import_conflict` and imports nobody.
   Preview it again and compare the evidence counts before starting.
4. Every live **Look and work** key on a standalone Mango can now prepare
   an import. Nobody is imported until the owner has reviewed that plan
   at the link the agent gives. Stop keys you no longer use.
5. [Check lists imported earlier](docs/importing-contacts.md#check-a-list-imported-before-0562)
   before the next newsletter. The update changes none of those contacts.
6. Compare the counts of subscribed, unsubscribed and suppressed contacts
   with your notes. The switch alone must not move any of them.

### Return to v0.5.61

Only for isolated read-only inspection, use the adjacent signed .61.
Verify tag object `3232b75484271c1014afc2e7ddc7f55e220b4536` and commit
`1621390dbf4271861856adbce4d591d4c6d9f66f`.

1. Pause writers, preserve each unsaved copy and close tabs as above.
   Keep agents and sending off. Stop new schedules and extensions.
   Settle imports, decisions, leases, original attempts and handoffs. If
   anything is uncertain, stay isolated on .62 and repair forward.
2. Follow [Undo and return](#undo-and-return) for external isolation,
   a current private backup, withdrawals and full drains. Switch the
   Worker, assets, Base copies, restore bridge, manifest, deployment spec,
   guide and source lock together. Keep the same current stores and
   private settings, including consent evidence, owner statements,
   suppressions, erasures, grants, revocations, holds, approvals,
   schedules, delivery records, audit and ledgers. Never rewind,
   reconnect or replay.
3. On .61 read only. People an owner attested to on .62 stay subscribed
   and would get newsletters there. Their page says “From your previous
   provider” without the original method. .61 again accepts one column as
   both opt-in and confirmation and ignores opt-out columns such as
   `opt_out_date`, so start, undo or preview no import there. A standalone
   agent’s plan waits, because its key cannot import on .61.
4. Drain again and return the complete .62 build. Repeat the
   [withdrawal and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539).
   Verify refusals, policy, authority and schedules. Compare the consent
   evidence of one attested contact and every opt-out. All stay as they
   were. Keep unresolved work isolated.

### Recovery for v0.5.61

From .60 keep rer 0.2.282, both migration ledgers through 0146 and the
current D1 and R2 stores. There is no migration or new permission.
Read each intervening [release](CHANGELOG.md) when starting earlier.
Before a hosted change follow [Hosted Worker recovery](#hosted-worker-recovery)
and verify the qualified released launcher on the actual job PATH.

1. Follow steps 1 and 2 of [Recovery for v0.5.60](#recovery-for-v0560).
   They preserve open work, pause writers and agents, settle leases and
   handoffs, take the private backup and switch one matched version.
   Questions waiting for the owner can stay open. Mail approved on .60
   keeps its text and its schedule. Never approve it again to change lines.
2. Reload all editors. Compare one approved email with its earlier copy:
   the words, line breaks, approval and send time must be the same.
   Check that each unclear handoff still has one attempt.
3. Save a test draft with loose text before a paragraph. Its two parts
   must show the same lines in both previews. Opening an older draft
   changes nothing. Its next full save or block insert writes the new
   lines. On 409 `separate_plain_text` [compare both texts](docs/first-newsletter.md#preview-and-save).
4. Flow emails with an empty **Plain text** field keep the old joined
   lines, so their approval and any paused run still match. To change
   them, fill in the field in a new flow draft and approve that revision.
   Keep the [.60 draft and audience checks](#recovery-for-v0560).

### Return to v0.5.60

Only for isolated read-only inspection, use the adjacent signed .60.
Verify tag object `368d675518655f212b84285fa4a901d7994773ee` and commit
`0f243c38308ae615116b0170d71c376bf314c2cb`.

1. Pause writers, preserve each unsaved copy and close tabs as above.
   Keep agents and sending off. Stop new schedules and extensions.
   Settle decisions, leases, original attempts and handoffs. If anything
   is uncertain, stay isolated on .61 and repair forward.
2. Follow [Undo and return](#undo-and-return) for external isolation,
   a current private backup, withdrawals and full drains. Switch the
   Worker, assets, Base copies, restore bridge, manifest, deployment spec,
   guide and source lock together. Keep the same current stores and
   private settings, including drafts, linked placements, suppressions,
   erasures, grants, revocations, holds, approvals, schedules, delivery
   records, audit and ledgers. Never rewind, reconnect or replay.
3. On .60 read only. A draft corrected on .61 gets 409
   `separate_plain_text` on a full save or insert, though only its line
   breaks differ. New saves join lines again. Company mail written on .61
   can lose words that share a line with its own footer. Do not save,
   insert, approve or send.
4. Drain again and return the complete .61 build. Repeat the
   [withdrawal and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539).
   Verify refusals, policy, authority and schedules. Compare the stored
   text of approved mail and of one corrected draft. Both stay as they
   were. Keep unresolved work isolated.

### Recovery for v0.5.60

From .59 keep rer 0.2.282, both migration ledgers through 0146 and the
current D1 and R2 stores. There is no migration or new permission.
Read each intervening [release](CHANGELOG.md) when starting earlier.
Before a hosted change follow [Hosted Worker recovery](#hosted-worker-recovery)
and verify the qualified released launcher on the actual job PATH.

1. Pause writers and agents. Preserve the saved draft, the working draft
   and **each earlier copy** separately in private storage. Include both
   greetings, separate plain text, HTML, subject, links, tagging, audience
   rules, proposed steps, revision ID and save time. Record linked blocks
   and their order. Check the audience separately if the comparison says
   “other draft settings”. Close every tab only after preserving the work.
2. Keep sending off. Record holds, schedules, deadlines and original
   attempts. Settle decisions with the owner and let active leases finish.
   Read the original issue again at `still_open.look_again_at` when given.
   A missing time ends timed checks only. Reconcile unclear handoffs
   without resending. Follow [Update](#update) for the private backup after
   erasures, switch, health, minute job and schedule checks. Run one
   matched version at a time.
3. Reload all editors. Update [placement clients](#authored-newsletter-draft-api)
   before resuming writes. A campaign body now requires the original
   `savedAt`. Older tabs can get a refusal and older partial edits without
   a stamp can still overwrite fields. After 409 or a lost answer,
   [compare the saved draft](docs/first-newsletter.md#if-a-draft-reply-goes-missing).
   Check the saved words, linked count and order before another insert.
   A block insert leaves earlier copies in the tab. Each stays until
   dismissed, a confirmed full save or departure. Check every copy first.
4. Compare the saved email and plain text. Refresh the audience and
   checks after inserting a block. An untimed newsletter can have eligible
   readers with zero messages planned. If totals are missing, check the
   source and choose **Recheck sources**. Approval still needs current
   evidence and a schedule. Keep the [.59 sizing and Activity checks](#recovery-for-v0559).
   Acceptance alone cannot confirm delivery.
5. Reload [Keys](docs/agents.md#let-the-agent-on-your-own-computer-in).
   After creation, choose **I have saved it** to refresh the list. The key
   can already work. Never run an inline key command. Run the whole Claude
   Code block in interactive Bash or zsh and paste **Key** separately only
   at **Paste key (hidden)**. Stop exposed keys immediately. Each new key
   creates a distinct agent. Check its rules and retire prior access.

### Return to v0.5.59

Only for isolated read-only inspection, use the adjacent signed .59.
Verify tag object `cfc1ae6ae5b2d1ed80637153a62e55561e1ef574` and commit
`77aef6846cbbea0dcc6666014b714addd758baea`.

1. Pause writers, preserve each unsaved copy separately and close tabs as
   above. Keep agents and sending off. Stop new schedules and extensions.
   Settle decisions, leases, original attempts and handoffs. If anything
   is uncertain, stay isolated on .60 and repair forward.
2. Follow [Undo and return](#undo-and-return) for external isolation,
   a current private backup, withdrawals and full drains. Switch the
   Worker, assets, Base copies, restore bridge, manifest, deployment spec,
   guide and source lock together. Keep the same current stores and
   private settings, including drafts, linked placements, suppressions,
   erasures, grants, revocations, holds, approvals, schedules, delivery
   records, audit and ledgers. Never rewind, reconnect or replay.
3. On .59 read only. A stale insert can overwrite wording again and a
   repeat comparison can lose a correction. Linked order and untimed
   counts can be misleading. Compare the stored words and stops. An
   older build cannot restore lost edits. Do not save, insert, approve,
   make keys or send.
4. Drain again and return the complete .60 build. Repeat the
   [withdrawal and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539).
   Verify refusals, policy, authority and schedules. Reopen the draft,
   check the linked order and both previews, then check sources before
   relying on any count. Keep unresolved work isolated.

### Recovery for v0.5.59

From .58 keep rer 0.2.282, both migration ledgers through 0146 and the
current stores. No migration, setup change or new permission is required.
Read each intervening [release](CHANGELOG.md) if starting earlier. Before
any hosted change follow [Hosted Worker recovery](#hosted-worker-recovery)
and check the qualified released launcher on the actual job PATH.

1. Pause writers, including agents. Preserve saved drafts and any unsaved
   edits privately before closing every tab. Include HTML, separate plain
   text, greetings with and without names, links, tagging, audience rules,
   revision IDs, save times and proposed steps. The [.58 limits on partial
   edits](#recovery-for-v0558) still apply. For a comparison that says
   “other draft settings”, inspect the saved audience in a separate view.
2. Keep sending off during the switch. Record schedules, holds, decisions,
   deadlines and original attempts. A live lease still has work in progress.
   Let leases settle. Read the original issue at `still_open.look_again_at`
   when given. A missing time ends timed checks only. Never replay unclear
   mail. Follow [Update](#update) for the private backup after erasures,
   switch, health, minute job and schedule checks. Never run two schedulers.
3. Reopen Mango, including Settings. In [Activity](docs/team-and-settings.md#activity-log)
   filter by `send-by-notice`. Compare the same revision, time and operator
   against the CSV Detail or `GET /api/activity?action=send-by-notice`.
   `pending` is waiting. `rejected` is a refusal. `accepted` confirms only
   that the service took the notice. Treat `handoff-unknown`, `uncertain`
   and missing evidence as unknown. Check newsletter copies separately.
4. Recheck the saved draft after any change to contacts or source data.
   **Recheck sources** or **Refresh audience and checks** updates the
   audience estimate and size meter. Without trustworthy source data,
   Mango allows for names across the list. A longer name can take either
   part over 102,400 bytes. An oversize refusal keeps the saved copy.
   Shorten the draft, compare both parts and save again. A fit gives no
   permission to send. Approval still requires current source evidence.
   If a save reply is missing, [compare before editing again](docs/first-newsletter.md#if-a-draft-reply-goes-missing).
5. Follow [Your own agent](docs/agents.md#let-the-agent-on-your-own-computer-in).
   Stop exposed keys now, including any used in an inline command. Keep
   agents paused while checking the rules for each new agent ID. A new
   key neither retires an old one nor inherits its agent-specific rules.
   Stop the prior key in Mango and remove only its verified client entry
   separately. Protect the creation response, clipboard, plaintext client
   settings and backups. Never paste a key at a shell prompt.

**For maintainers.** The Claude Code block comes from
[Base 48c3e06b](https://github.com/runeditrun/base/tree/48c3e06b3fc3ba5992758112be25fda97fd38ad4/modules/agent-door).
Keep `own-key-connection.ts`, the ID handoff in `own-keys.ts` and the
instructions and suggested names in `own-keys-page.ts` together. The
directory retains its 0.2.282 comparison baseline in `base-copies.json`.
No key renewal or policy change is included.

### Return to v0.5.58

Only the adjacent signed .58 is a return target from .59. Verify tag
object `71b045f2ae6b5a934b9de55352cc616a7b6dcc01` and peeled commit
`a89ffcdb4fd7d10f2706e01f9c96cec01ab1517b`.

1. Pause writers, preserve both copies of each draft and close tabs as
   above. Stop exposed keys and keep agents and sending off. Settle
   decisions, original attempts, all leases and handoffs. Stop new
   schedules and extensions. If anything remains uncertain, stay isolated
   on .59 and repair forward.
2. Complete [Undo and return](#undo-and-return), including external
   isolation, withdrawals, a current private backup and full drains.
   Change code only on the same current D1 and R2. Switch the Worker,
   assets, Base copies, restore bridge, manifest, deployment spec, guide
   and source lock as one matched version. Preserve drafts, suppressions,
   erasures, grants, revocations, approvals, schedules, delivery records,
   audit, ledgers and private settings. Never rewind, reconnect or replay.
3. Allow only isolated read-only inspection on .58. Compare saved work
   and stops. Check the CSV or API because “Told staff” can be wrong.
   Store-based sizing and saving can fail again. **Do not create keys or
   run the old Claude command.** Switching code cannot revoke a key or
   remove a client entry. Keep current client settings private.
4. Drain again before returning the complete .59 build. Repeat the
   [withdrawal and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539),
   verify refusals, schedules, policy, drafts and authority before any
   reopening, and reload all tabs. Leave unresolved work isolated.

### Recovery for v0.5.58

From .57, keep rer 0.2.282 and both migration ledgers through 0146.
There is no migration or settings change. Keep each version’s Worker,
assets, Base, restore bridge, manifest, deployment spec, guide and source
lock together. For earlier starting versions read the intervening
[release notes](CHANGELOG.md) too. Before any hosted change follow
[Hosted Worker recovery](#hosted-worker-recovery), including the check
for the qualified released launcher on the actual job PATH.

**Before switching**, pause other writers. Privately copy the saved version
of each draft and any edits held only in open tabs. Include the HTML, the
separate plain text and both greetings, with and without a name. Note the
revision IDs, save times, links and tagging choices. Record holds and
uncertain handoffs with the original issue. Follow [Update](#update) for
the backup, switch, health, minute job and schedule checks. Then reopen
every Mango tab, including Settings.

**Campaign tagging.** Match the full revision ID before saving, because two
drafts can share a name. [A tagging change](docs/first-newsletter.md#change-campaign-tagging)
keeps the saved wording, both greetings and the link rows. It is refused if
the draft changed after Settings loaded, or if an old draft first needs a
footer or link repair that would replace separate wording. Without separate
wording that repair is saved with the change. A save also moves the save
time, so an editor opened earlier must compare before saving again. If Settings cannot
confirm the change, reopen it and read the saved choice before choosing
again. Never repeat a change blindly. A confirmation is a snapshot, and
someone else can save a moment later.

**What can still change words.** A client that sends no save time can
overwrite any field it supplies. When it repairs a missing footer or link
it can regenerate plain text. **Replace plain text and save**, linked
reusable blocks, sponsor bookings and agent edits can change wording too.
Keep both versions privately and use one editor at a time.

**Interrupted drafts and outages.** The [.57 advice](#recovery-for-v0557)
still applies. After an interrupted start check **Campaigns → List → Draft →
All channels** before retrying. A copy with a live handoff lease is not
settled. Read the same issue again at `still_open.look_again_at` when given.
Never replay uncertain mail.

### Return to v0.5.57

The only return target from .58 is public .57, commit
`c07db89228e7e9d51e4cc2213e3c6e489c39e467`, annotated tag object
`d68ec9518e8ab01b8f63648587cd6c88c737f34e`. Verify both before use.

1. Pause writers and preserve the words as above. Turn sending off, stop
   new schedules and extensions and settle decisions with the owner.
   Reconcile every original handoff. If any attempt or evidence gap remains
   unresolved, stay isolated on .58 with sending off and repair forward.
   Never replay mail, reconnect an account or rewind data.
2. Follow [Undo and return](#undo-and-return) for external isolation, a
   private backup, withdrawals and full drains. Verify no pending work or
   live leases remain. Change **code only on the same current stores**.
   Retain the settings, both ledgers and all history. Run only one version
   at a time. Hosted, use only the verified adjacent Worker as described in
   [Hosted Worker recovery](#hosted-worker-recovery).
3. Still isolated and with sending off, open the drafts read-only. Compare
   both bodies, links, tagging, save times, IDs and planned steps. Repeat the
   drains and checks on returning to the matched .58 build, including the
   [withdrawal and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539)
   before reopening.

On .57, **Campaign tagging** can again save over a newer tagging choice and
replace a separate greeting without asking. Leave it alone there. Switching
code cannot recover lost words.

### Recovery for v0.5.57

The update and return steps here concern the .57 to .56 pair only. The
advice on interrupted drafts and outages also applies on .58.

From .56, keep rer 0.2.282 and both migration ledgers through 0146.
There is no migration or settings change. Keep each version’s Worker,
assets, Base, restore bridge, manifest, deployment spec, guide and source
lock together. For earlier starting versions read the intervening
[release notes](CHANGELOG.md) too. Before any hosted change follow
[Hosted Worker recovery](#hosted-worker-recovery), including the check
for the qualified released launcher on the actual job PATH.

**Before switching**, pause other writers. Privately copy both the saved
version and any edits held only in open tabs. Include the HTML and the
separate plain text, especially the greetings for readers without a name.
Note the draft IDs, save times and every proposed step. Record any holds
and uncertain handoffs with the original issue. Follow [Update](#update)
for the backup, switch, health, minute job and schedule checks. Reopen
editors on .57 and compare the [draft dates](docs/approval-and-sending.md#find-draft-dates-in-campaigns).

**Interrupted draft.** Keep the editing tab open. [Compare saved and local
wording](docs/first-newsletter.md#if-a-draft-reply-goes-missing) before
trying another start or save. For an interrupted start check **Campaigns →
List → Draft → All channels** first. A late reply can still arrive.
Another editor may have corrected the same
revision since you looked. Agree on the wording, load the newest saved
copy and reapply just the wanted changes. Check the greeting without a
display name. A full editor save makes the plain part from the body. Choose **Keep
editing** to put the wording you want in the body first. Choose **Replace
plain text and save** only to accept the displayed replacement. To keep
two different greetings, leave the full draft unsaved.

Tabs in one browser can signal an overlapping save without sharing words.
Other browsers can still show an older copy. The [draft API](#authored-newsletter-draft-api)
checks the save time on each editor write. A stale Enter gets HTTP 409.
Old editor tabs that omit the time on `?review=true` also get 409. **Legacy
unstamped partial PATCH** requests, including **Campaign tagging** in
.57 and in Settings tabs opened before .58, can still overwrite fields or
regenerate plain text without asking. Pause these writers and compare both
versions before any retry.

**Outage notice.** Read the count as a snapshot for the affected channel
from one day before the first failure through the check. A copy with a live
handoff lease can still return to the queue, even during a subscription
check. The notice excludes it. A copy still marked `handoff-unknown` with
no live lease counts as unclear. Check the campaign page for the current
breakdown per issue. A raw `handoff_unknown` count of three can mean two
unclear and one in progress. Never add those numbers together or resend
an unclear copy. [Read the same issue](docs/agents.md#leave-a-handover)
at `still_open.look_again_at` when given. Null ends timed checks only.
Keep the uncertainty on record and check again if evidence arrives.
[Reconcile the original handoffs](#a-lost-newsletter-or-welcome-response).
Acceptance alone does not establish delivery.

### Return to v0.5.56

The only return target from .57 is public .56, commit
`a77e841c0c35fd2b828dc1afe23e6be2c9874dc1`, annotated tag object
`ed754336177bb03437b5554c8e9d755efb8d7e79`. Verify both before use.

1. Pause writers and preserve the words and dates as above. Turn sending
   off, stop new schedules and extensions and settle decisions with the
   owner. Reconcile every original handoff. If any attempt or evidence gap
   remains unresolved, stay isolated on .57 with sending off and repair
   forward. Never replay mail, reconnect an account or rewind data.
2. Follow [Undo and return](#undo-and-return) for external isolation, a
   private backup, withdrawals and full drains. Verify no pending work or
   live leases remain. Change **code only on the same current stores**.
   Retain the settings, both ledgers and all history. Run only one version
   at a time. Hosted, use only the verified adjacent Worker as described in
   [Hosted Worker recovery](#hosted-worker-recovery).
3. Still isolated, open the drafts read-only. Compare both bodies, save
   times, IDs, planned steps and [calendar](docs/approval-and-sending.md#find-draft-dates-in-campaigns).
   Repeat the drains and checks on returning to the matched .57 build,
   including the [withdrawal and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539)
   before reopening.

The .56 editor can overwrite a newer correction or regenerate separate
plain text without asking. Its outage notice can include a copy still in
progress. Switching code cannot undo a save, recover a closed tab or
correct an earlier notice. Keep sending off. To reverse a correction,
restore the desired wording in the guarded editor and compare both previews.

### Recovery for v0.5.56

The following notes concern the .56 to .55 pair only.

The only return target from .56 is v0.5.55, commit
`131cde6a226cc558f43bdd0583d42cd64a8aca38`, annotated tag object
`8a95fb180aebe79a3cc34630033a73734d0be1f1`. Verify both identities before use.
Both releases pin rer 0.2.282. Keep the matching Base, restore bridge,
manifest, deployment spec, guide and source lock with each version.
No new migration or configuration change. Keep both migration ledgers
unchanged through 0146, including 0093 before 0127. Keep 0128 and 0129 reserved.
Leave gaps at 0135 and 0137 through 0139.
Read [Hosted Worker recovery](#hosted-worker-recovery) before upgrading
and before every hosted change, retry or restore. Check the qualified
released launcher first on the job PATH even when the checkout pin matches.

This version changes where **Campaigns** shows the dates of unsent drafts.
Stored drafts, schedules, counts and sending rules stay as they were.

**Check draft dates.** Choose **All states** and **All channels** in **List**,
then compare **Week** and **Month** with your notes. Each dated draft appears
once, at its earliest proposed step in the newsletter time zone. Several saves
can keep one revision ID, and the calendar keeps no history of moves. Compare
earlier notes and the save time before relying on a date. See
[Find draft dates in Campaigns](docs/approval-and-sending.md#find-draft-dates-in-campaigns).

**Lost answers and separate plain text.** Both precautions from .55 still
apply. Check **Campaigns** before repeating a new draft or a save that Mango
did not confirm. Before any save, copy separate plain text you want to keep
into the body. See [Preview and save](docs/first-newsletter.md#preview-and-save).

After the update also [check delayed copies](#check-delayed-copies) and
[check each scheduled issue](docs/agents.md#check-a-scheduled-issue).
From .54 or earlier read [the .55 notes](#recovery-for-v0555) too.
Older return pairs below apply only to their own releases.

### Return to v0.5.55

**Write down the draft dates first.** .55 reads the same stores and keeps every
draft and its proposed steps, but **Campaigns** does not show draft dates
there. A week full of plans can look empty.

1. While still on .56, save or copy out open edits. Copy separate plain text
   you want to keep before any save. For each draft note the name, revision
   ID, save time and every proposed step with its offset. List the drafts
   without a date too.
2. Turn sending off. Stop new schedules and extension requests. Settle
   outstanding decisions with the owner. Let wanted issues finish or have
   the owner [cancel remaining sends](docs/approval-and-sending.md#cancel-queued-sends).
   Verify no pending approvals, open schedules or queued copies remain.
   Reconcile every handoff with the original provider.
3. If any attempt or evidence gap is unresolved, stop here. Keep .56
   isolated with sending off and repair forward on its current data.
   Never replay mail, reconnect an account or rewind data to clear a gap.
4. Follow [Undo and return](#undo-and-return), including external isolation,
   drains, withdrawals and a private backup. Change **code only on the same
   current stores** and keep all history. Hosted, use only the verified
   adjacent Worker via [Hosted Worker recovery](#hosted-worker-recovery) and
   the put-back command in [Update](#update). Never redeploy an old checkout
   or run both versions, schedulers or consumers together.
5. On .55, still isolated with sending off, open each draft and compare its
   steps, subject, body and plain text with your notes. Then compare
   schedules, cancellations, stops, erasures, attempts, receipts and both
   ledgers. An empty calendar there does not mean a draft or its date is
   lost. Do not create it again. Going back to .56 needs the same drains and
   checks, and shows the dates again.

### Recovery for v0.5.55

The following notes concern the .55 to .54 pair only.

The only return target from .55 is v0.5.54, commit
`6ab61af19384aea55246123dc3f0f19f536d7315`, annotated tag object
`e57c6a60149b1066e51b09d5d758e72062ff5216`. Verify both identities before use.
Both releases pin rer 0.2.282. Keep the matching Base, restore bridge,
manifest, deployment spec, guide and source lock with each version.
No new migration or configuration change. Keep both migration ledgers
unchanged through 0146, including 0093 before 0127. Keep 0128 and 0129 reserved.
Leave gaps at 0135 and 0137 through 0139.
Read [Hosted Worker recovery](#hosted-worker-recovery) before upgrading
and before every hosted change, retry or restore. Check the qualified
released launcher first on the job PATH even when the checkout pin matches.

This version changes what the review page of a draft shows. Stored drafts,
counts and sending rules stay as they were, and the update rewrites no draft.

**Separate plain text.** An older draft can hold plain text that differs from
its body. The review page now says so and shows both. Any save, even of the
subject alone, regenerates the plain text from the body, as .54 also did.
Before anyone saves such a draft, copy the words to keep from **Saved
plain-text source** into the body. See
[Preview and save](docs/first-newsletter.md#preview-and-save).

**A lost answer.** When the connection drops during a new draft or a save,
the page can report a failure although Mango stored the change. Check
**Campaigns** or choose **Reload saved revision** before trying again.

After the update also [check delayed copies](#check-delayed-copies) and
[check each scheduled issue](docs/agents.md#check-a-scheduled-issue).
From .53 or earlier read [the .54 notes](#recovery-for-v0554) too.
Older return pairs below apply only to their own releases.

### Return to v0.5.54

**Write down the wording first.** .54 reads the same stores and keeps every
draft, but its preview fills in the sample name only. Greetings that differ
for readers without a name look alike there, and it does not warn before a
save replaces separate plain text.

1. While still on .55, save or copy out open edits. Unsaved edits live only
   in the browser and are lost. For each draft with separate plain text
   note the body, **Saved plain-text source** and any pending wording. Put
   the words to keep in the body and save, or leave the draft unsaved
   until you are back on .55.
2. Turn sending off. Stop new schedules and extension requests. Settle
   outstanding decisions with the owner. Let wanted issues finish or have
   the owner [cancel remaining sends](docs/approval-and-sending.md#cancel-queued-sends).
   Verify no pending approvals, open schedules or queued copies remain.
   Reconcile attempts with the original provider.
3. If any attempt or evidence gap is unresolved, stop here. Keep .55
   isolated with sending off and repair forward on its current data.
   Never replay mail, reconnect an account or rewind data to clear a gap.
4. Follow [Undo and return](#undo-and-return), including external isolation,
   drains, withdrawals and a private backup. Change **code only on the same
   current stores**. Hosted, use only the verified adjacent Worker via
   [Hosted Worker recovery](#hosted-worker-recovery) and the put-back command
   in [Update](#update). Never redeploy an old checkout or run both versions,
   schedulers or consumers together.
5. On .54 compare each draft's name, subject, body and stored plain text,
   then schedules, cancellations, stops, erasures, attempts, receipts and
   both ledgers with your notes. Avoid saving a draft with separate plain
   text there. Going back to .55 needs the same drains and checks, and shows
   both greetings again for every draft that was not saved in between.

### Recovery for v0.5.54

The following notes concern the .54 to .53 pair only.

The only return target from .54 is v0.5.53, commit
`2c81eca1f7f1ab5dc95740889bd366d8e704bf5b`, annotated tag object
`8c314e7d44341245f157b0cca4ac4163d2f41f78`. Verify both identities before use.
Both releases pin rer 0.2.282. Keep the matching Base, restore bridge,
manifest, deployment spec, guide and source lock with each version.
No new migration or configuration change. Keep both migration ledgers
unchanged through 0146, including 0093 before 0127. Keep 0128 and 0129 reserved.
Leave gaps at 0135 and 0137 through 0139.
Read [Hosted Worker recovery](#hosted-worker-recovery) before upgrading
and before every hosted change, retry or restore. Check the qualified
released launcher first on the job PATH even when the checkout pin matches.

This version changes how reports, the campaign page and the guides explain
an interrupted newsletter. Stored data, counts and sending rules stay as
they were. After the update [check delayed copies](#check-delayed-copies),
then [check each scheduled issue](docs/agents.md#check-a-scheduled-issue).
Keep a `dispatching` issue open even with an empty queue. A null
`look_again_at` ends timed polling. It does not close the issue.

From .52 or earlier also read [the .53 notes](#recovery-for-v0553).
Older return pairs below apply only to their own releases.

### Return to v0.5.53

**Settle every newsletter first.** .53 reads the same stores and shows the
same counts, but it can call an issue finished while an answer is missing.

1. While still on .54, stop new schedules and extension requests. Settle
   outstanding decisions with the owner. Let wanted issues finish or have
   the owner [cancel remaining sends](docs/approval-and-sending.md#cancel-queued-sends).
   Verify no pending approvals, open schedules or queued copies remain.
   Reconcile attempts with the original provider. Cancellation cannot
   recall a handoff.
2. If any attempt or evidence gap is unresolved, stop here. Keep .54
   isolated with sending off and repair forward on its current data.
   Never replay mail, reconnect an account or rewind data to clear a gap.
3. Follow [Undo and return](#undo-and-return), including external isolation,
   drains, withdrawals and a private backup. Change **code only on the same
   current stores**. Hosted, use only the verified adjacent Worker via
   [Hosted Worker recovery](#hosted-worker-recovery) and the put-back command
   in [Update](#update). Never redeploy an old checkout or run both versions.
4. Compare schedules, cancellations, stops, erasures, attempts, receipts and
   both ledgers on .53. Going back to .54 later needs the same drains and checks.

### Recovery for v0.5.53

The following notes concern the .53 to .52 pair only.

The only return target from .53 is v0.5.52, commit
`75878078fcf17909283ba15d7c57ddfd853d3ffe`, annotated tag object
`33eccc9fbd3be0333cc607e8863a4e17de04dee1`. Verify both identities before use.
Both releases pin rer 0.2.282. Keep the matching Base, restore bridge,
manifest, deployment spec, guide and source lock with each version.
No new migration or configuration change. Keep both migration ledgers
unchanged through 0146, including 0093 before 0127. Keep 0128 and 0129 reserved.
Leave gaps at 0135 and 0137 through 0139.
Read [Hosted Worker recovery](#hosted-worker-recovery) before upgrading
and before every hosted change, retry or restore. Check the qualified
released launcher first on the job PATH even when the checkout pin matches.

From .51 or earlier also read the .52 release notes. From .50 or earlier check
[waiting letters](#check-the-time-of-waiting-letters-after-the-update),
from .49 or earlier [lasting yeses](#lasting-yeses-and-return-to-v0549)
and from .48 or earlier [the update to .49](#own-keys-shared-stops-and-isolated-return-to-v0548).
Older return pairs below apply only to their own releases.

#### Check delayed copies

Reload the schedule and results page for each open newsletter, including
paused and partially sent issues. Check the saved revision, list, start and
approved end. An extension can leave a later dispatch limit on the step
and different deadlines on individual copies. Under **Recipients by outcome**
check **Send by** for each visible reader. If refresh failed, reload before
acting. A hidden identity has no visible deadline or eligibility.
A copy marked eligible still has to pass all sending checks.

Wait for any pending erasure to finish before reading the recipient report.
An erased reader’s queued or uncertain row can become a skip. That cannot
recall mail or prove it never left. Never reconstruct an erased identity
or use a changed count as a reason to resend.

- A queued copy can still lose permission. A confirmed move can qualify
  while the original address still shows. Only an untried copy can follow,
  after checks at both addresses. A pending move leaves the original in force.
  A fresh signup after withdrawal never revives the old approval.
- A warning can include expired copies. The approval card shows what could
  change when asked. A second approver may be required. The old deadlines
  hold until approval runs. Only eligible copies still inside their own
  windows get the later time. If none remain, nothing changes. Check Activity
  against the individual deadlines. An old receipt keeps its old count.
- Compare skips and [uncertain handoffs](#a-lost-newsletter-or-welcome-response)
  separately. Even after a relay hold lifts or the rest finishes, a lost
  reply may mean the copy arrived. Never resend it. Check the next issue
  too, since a late handoff can exclude a reader under the frequency limit.

### Return to v0.5.52

**Do not let .52 resume a waiting newsletter.** It can read the same stores
and knows about extensions, but can count and extend withdrawn copies.
After a fresh signup it can send an old approval that .53 would skip.
It can also use the old address for the warning’s pacing estimate and
count a withdrawal or merge as a missed deadline. A matching step time,
a quiet queue or a pause alone cannot establish that a return is safe.

1. While still on .53, stop new schedules and extension requests. Settle
   outstanding decisions with the owner. Check every step, even for future,
   paused, held, recurring and partially sent work. Let wanted issues finish
   under .53 or have the owner [cancel remaining sends](docs/approval-and-sending.md#cancel-queued-sends).
   Verify no pending approvals, open schedules or queued copies remain.
   Reconcile attempts with the original provider. Cancellation cannot
   recall a handoff. With gaps or uncertainty, keep .53 isolated and get help.
2. Follow [Undo and return](#undo-and-return), including external isolation,
   drains, withdrawals and a private backup. Change **code only on the same
   current stores**. Locally stop Mango and switch to the matching prior
   source with company changes and current settings intact. Keep jobs and
   sending off. Hosted, use only the verified adjacent Worker via
   [Hosted Worker recovery](#hosted-worker-recovery) and the put-back command
   in [Update](#update). Never redeploy an old checkout or run both versions.
3. Limit .52 to isolated inspection. Do not approve, extend, resume or
   replay mail there. Compare schedules, cancellations, deadlines, stops,
   erasures, attempts, receipts and both ledgers before returning to .53.
   Repeat the drains and complete the checks below on the matched .53
   installation before any reopening. Keep cancelled work cancelled.

A restore is a separate operation. Public rer 0.2.282 can bring erased
readers back with an old archive and `--journal`. Use [the latest backup
alone](#back-up-and-restore) with matching private settings after all
erasures, never a journal. If it is missing, damaged or uncertain, stay
isolated with sending off and ask the maintainer for help.

### Recovery for v0.5.52

The following notes concern the historical .52 to .51 pair only.

Follow [hosted recovery](#hosted-worker-recovery) for every change. The
only undo target is adjacent released .51
(`173999ee6c324cf11493ab1fd47dcf62f533b502`, tag object
`ab0b0b011ee3475d3c5ea444cd78a92ba469993c`). Earlier version pairs
below describe past upgrades. Use rer 0.2.282 with both, as each
`package.json` pins it. Keep the restore
bridge, Base, manifest, deployment spec, guide and source lock matched to
each Worker. This version adds no migration. Numbers 0135 and 0137 to 0139
are free. Keep 0093 before 0127, reserve 0128 and 0129 and retain
unchanged 0130 to 0136 and 0140 to 0146 once each. Read
[return to v0.5.51](#return-to-v0551) before an undo. Coming from .50 or
older, read [waiting letters](#check-the-time-of-waiting-letters-after-the-update)
too, from .49 or older [lasting yeses](#lasting-yeses-and-return-to-v0549),
and from .48 or older also [the update to .49](#own-keys-shared-stops-and-isolated-return-to-v0548).

#### Check the time of waiting letters after the update

This belongs to the update from .50 to .51. Coming from .51 there is nothing to
check: from then on Mango refuses to schedule a letter whose send-by time is
too early for everybody on its list. It names a later one and never sets it by
itself. Coming from .50 or older do this with the owner:

1. **Scheduled letters keep their times**, also where the window is too short.
   Open each one after the update and compare the number of readers with the
   time left. With Run Edit Run's mail count 200 letters an hour and 1,000 a
   day for people who did not confirm there. Cancel a letter whose time is too
   short and schedule it again with a later one.
2. **A request that waits at `/agents`** is checked again when the owner says
   yes. If its window is too short nothing is scheduled. The agent saves the
   draft with the named send-by time and asks once more.
3. **Drafts of a recurring letter** that Mango prepared before the update keep
   their two-hour window. For a large list set a later send-by time before you
   approve one. New drafts get as long as the source letter has, so
   [choose a send-by time there](docs/approval-and-sending.md#prepare-recurring-drafts)
   that is long enough.
4. **Letters already sent.** Open **Recipients by outcome** on their pages and
   choose **never sent: the send-by time came first**. Readers whom an earlier
   version missed without a word are listed there.

### Undo and return

For .62 use these steps with [Return to v0.5.61](#return-to-v0561).
For .61 see [Return to v0.5.60](#return-to-v0560).
For .60 see [Return to v0.5.59](#return-to-v0559).
For .59 see [Return to v0.5.58](#return-to-v0558).
For .58 see [Return to v0.5.57](#return-to-v0557).
For .57 see [Return to v0.5.56](#return-to-v0556).
For .56 see [Return to v0.5.55](#return-to-v0555).
For the historical .55 update the return target was .54, for .54 it was .53,
for .53 it was .52, and for .52 it was .51.

1. Back up privately and verify external denial at every ingress and
   direct origin before each switch. Include authenticated and private
   requests, archive list, detail, report, comparison, raw ZIPs and exports,
   signup, MCP, retries and approved collection. Stop still allows native
   reads. Restore mode has exceptions. Neither provides isolation.
2. Freeze admission, producers, minute Cron, dispatch and consumers.
   Inventory actual bindings and consumers on each side. One transport
   is declared, `MANGO_JOBS` (batch 10, timeout 0, retries 5, no declared
   dead-letter binding). Resolve any discrepancy. Drain readers, writers,
   requests, leases, ready, delayed and in-flight jobs, retries and any
   dead letters without purging. Separately follow approval and review
   queues to exhaustion even through empty pages. Reconcile decisions
   and provider handoffs privately to zero active, queued or uncertain work.
3. Before undo, withdraw **all** selections with the owner PUT and null
   selection, withdraw affected Business delegations and retire access,
   pages and welcome work. Discard references, cursors and continuations.
   Require zero `welcome_readers`, no current run or limits, zero
   nonretired runs and zero queued or handoff-unknown welcome recipients.
   Withdraw every [segment handover](#segment-handover-and-isolated-return-to-v0540)
   in Settings and settle held Switch on records and loads. Let mail that
   goes through Run Edit Run finish, or cancel its campaign. From .53 this
   applies to every newsletter regardless of provider.
   Allow only reviewed private native inspection.
   Never split a selection into batches on undo.
4. Preserve D1, R2, settings, Stop, Pause, restrictions, erasures, original
   attempts, frozen assignments, decisions, usage, receipts, audit and
   ledgers through 0146. Protect retained ZIP chunks and backups as private
   recipient data. Import undo can leave raw bytes. Never recover withdrawn
   evidence from them. Preserve application IDs, both digests and separate
   UTC approval, application and observation times. See the
   [operator comparison](docs/moving-in.md#check-outside-email-copies-against-a-frozen-newsletter).
   Never mix schedulers, replay, rewind or backfill.
5. Drain again before returning the matched newer set. Restore only into a
   fresh isolated matching target. Compare immediate re-export before
   setup and check authority, erasure and restriction floors independently.
   After **every restore and every return**, even if isolated, repeat and
   verify withdrawal, retirement, zero counts and selector disposal.
   Complete the [cutoff and epoch checks](#isolate-delegated-confirmation-reads-and-return-to-v0539)
   before **any** ingress or collection. Verify signed settings before
   policy, current authority, old refusals, audit, foreign keys, migrations
   and drains. Keep stopped installations stopped. Require owner approval
   and fresh delegation before reopening. On uncertainty stay isolated.

### Return to v0.5.51

This describes only the .52 to .51 return. No stored format changed, so both versions read the same store. This pair was
run in turn on one store of the built Workers, forward, back and forward
again. A letter begun on one went on from the other, once to each reader, and
more time given to a letter on .52 held on .51. A hosted return was not tried.

One case does not go on: a letter with a subject test that got more time and has
not chosen its subject yet. .51 chooses only until the time that was approved
first, so the readers outside the test would get nothing. Let such a letter
choose its subject before you go back.

**What .51 does not say.** While it serves, nobody hears beforehand that a
scheduled letter will miss readers, for example after the minute job stood
still. Look at each letter while it goes out: compare the copies that wait with
the time left. An agent cannot ask there for more time, so
[the owner decides](docs/approval-and-sending.md#reach-everybody-before-the-deadline)
before the send-by time. Three more things are missing: who left Mango and is
subscribed in the old tool, the warning that an export's status column was not
read, and the longer window for drafts of a recurring letter. Compare each
import with the old tool's own counts, and set the send-by time of such drafts
yourself.

### Return to v0.5.50

This describes the update from .50 to .51. No stored format changed, so both
versions read the same store. A letter scheduled on one leaves from the other,
once to each reader, and a stop or a lasting yes taken back on one counts on
the other. That pair was run in turn on one store of the built Workers. A
hosted return was not tried.

**The faults are back on .50.** It schedules a letter whose send-by time is
too early without a word when Mango does not know yet who confirmed at Run Edit
Run, or with an own SendGrid or Resend account. The report does not say who was
missed. While .50 serves, set the send-by time yourself: the next day or later
for more than 200 imported readers, and one more day for each 1,000. Keep two
letters more than two days apart. Compare accepted with approved after each.
Letters scheduled on .51 keep the send-by time they have.

### Lasting yeses and return to v0.5.49

This describes the update from .49 to .50. No stored format changed, so both
versions read the same store. A yes, a take-back and a scheduled issue made on
one count on the other. This follows from the source. The pair was not run in
turn, and a hosted return was not tried.

**The fault is back on .49.** A lasting yes that was taken back can return there
when an earlier approval finishes late, and the pages promise again that the
next one asks. Before the switch take back the lasting yeses the owner can do
without and let running approvals finish. While .49 serves, answer with **Yes to
this one only**, look at `/agents` after each take-back, and return soon. Back
on .50 do the [check above](#check-lasting-yeses-after-the-update) once more.

#### Check lasting yeses after the update

Versions .46 to .49 could write a lasting yes again after the owner had taken
it back, when an earlier approval of the same kind finished later. From .50 on
Mango no longer does. It cannot tell a yes that came back from one the owner wanted,
so it changes none. Do this with the owner:

1. **Before the update** list the issues that agents scheduled and the flows
   that run, with their times. Settle requests that read **Approved. The action
   is running**: until the switch the old version can still bring a yes back as
   it finishes one.
2. **After the update** open `/agents`. Under **Goes out without asking you**
   take back every kind the owner does not want, also one they took back
   before. If nothing is listed, no lasting yes stands.
3. **Read the policy.** It decides before any lasting yes. **Ask first** and
   **Block** for **Sending outside the company** are stricter and keep holding.
   **Allow** sends without asking, whatever was taken back. So does a narrower
   rule that allows one agent or specialist, or sends up to a limit, also
   beside a general **Ask first**. **Allow, then review** does not ask either,
   but the mail waits for the reviewer's mark unless the owner allowed review
   afterwards.
4. **Ask first set only because of this fault** can stay: then every one asks.
   To be asked for the first of each kind again, remove the rule that names
   `external`. Do not set it to **Allow**. Removing it is a new policy, so read
   step 6 first.
5. **Look at what went out.** Compare the sends with what the owner approved. A
   request that reads **may have taken effect** has an uncertain outcome: do not
   approve, ask or send again. Find it in the campaign's results and at the mail
   provider first.
6. **Scheduled mail.** Neither this update nor a take-back stops an issue or a
   flow that is already scheduled. Cancel or pause what the owner does not want.
   A changed policy holds all mail agents scheduled, also wanted mail, and does
   not cancel it. Going back to the old rules does not release it. The send-by
   time of an issue and the end of a series do not move.
   [What a take-back and a new policy do](docs/agents.md#take-back-a-lasting-yes).

### Isolated return after enabling newsletter comparisons

The [comparison read](docs/agents.md#compare-competing-newsletters) adds
one optional reporting scope and no migration. From v0.5.41 one call
takes up to five pairs. For an undo use the adjacent .61 build in
[recovery](#recovery-for-v0562). It has the same limit. Rediscover it
after every switch.
Keep the rer version pinned in `package.json`, the corresponding restore bridge, Base copies and audit
implementation together. Preserve 0093 before 0127. Follow
[hosted recovery](#hosted-worker-recovery) for any hosted change.

1. Close public and private ingress and the direct origin. Stop admission,
   Cron, writers and all consumers. Drain requests, leases and retries.
   Settle held reads, withdraw comparison access and reconcile each
   outstanding handoff privately. Require no active, queued or unresolved
   work. If reconciliation is incomplete, keep the serving build isolated.
   Retain a protected backup and the decision snapshots and separate
   transport timelines for this copy. Stop alone cannot isolate a Worker.
2. Replace only the matched Worker and its configuration, declaration,
   guide and source lock. Permit the reviewed native owner inspection only.
   Leave MCP, signup, approvals and background work closed. Preserve
   current D1, assets, queues, receipts, usage, audit, settings, policy,
   Stop, consent, suppressions, erasures, withdrawals and provider facts.
   Never replay an operation or rewind data to undo a read.
3. Drain that Worker before returning the complete comparison build.
   Complete [withdrawal and epoch advance](#recovery-for-v0562).
   Verify one serving version, the signed settings and policy heads in
   that order, current native authority, holds, retirements, ledger and
   queue state. Compare the original revision and first attempts with
   the inventory. Reopen only with owner approval. Rediscover the read
   under fresh, separate authorization. Leave missing evidence unknown.

See the [local comparison drill](VERIFYING.md#newsletter-comparison-evidence)
for the distinct compatibility and isolation checks.

### Migration and Worker return

Back up the stopped installation and apply migrations in order through
`0123_dispatch_eligibility.sql` before starting this Worker. The nullable
column on `recipient_steps` adds no identities. Leave old decisions null.
On a disposable upgrade, check an older campaign and a new scheduled issue
before and after dispatch. For a return to the previous Worker, follow
[Hosted Worker recovery](#hosted-worker-recovery) where applicable. Keep the
expanded schema and current data, queues and handoff records together. The
pre-0123 Worker ignores the column. Work it handles can leave gaps when
this version returns. Never replay sends or reconstruct history from current
contacts to fill them.

### Own keys, shared stops and isolated return to v0.5.48

Released in v0.5.49 with four migrations.
`0143_business_open.sql` adds the table that ends a used Business Open,
`0144_outside_events.sql` three indexes for `mango.outside.list` and
`0145_portability_object_inventory.sql` the backup bookkeeping for long asset
lists. `0146_shopify_log_retention.sql` adds one empty column to
`commerce_channels` and replaces the trigger that watches the Shopify browsing
log. They change no existing row.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. Never drop them to
undo. Released .48 (`befe8356fc9faed6ce14ff53c10dda2c7f12acfc`) ignores the new
table, column and indexes. It has every agent tool except `mango.outside.list`,
`mango.stops.read` and `mango.stops.take`, and refuses every own key.

**After the update to .49**, in an installation paired with a Business, the owner
opens Mango from the Business once, or signs in by mail or an identity
provider, before they answer a request or make a key. An older session, the
installation claim, `rer signin` and the owner key let the owner read, Pause and
stop a key. To anything else they answer `person_proof_required`. The Business
must send the signed Open. Without one and without mail the owner cannot
answer. People, roles, waiting requests, lasting yeses and Business access stay
as they are. An installation without a Business has nothing to do.

With Shopify connected, the minute job then clears browsing events older than
30 days, up to 5,000 a minute for each shop. Audiences keep what Mango had read.

#### Orders filed under the wrong reader

Before .49 an order with a new address went to the contact who had its phone
number. This lists such orders and customer records. It only reads. An order
also appears when its reader has another address in Mango since, so look at each
one with the owner:

```sh
npx wrangler d1 execute mango-production-db --remote --command "SELECT s.id, s.source_type, s.contact_id, json_extract(s.payload, CASE WHEN json_type(s.payload,'$.customer')='object' THEN '$.customer.email' ELSE '$.email' END) address FROM source_records s WHERE s.source_type IN ('order','customer') AND s.contact_id IS NOT NULL AND address IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contact_email_addresses e WHERE e.contact_id=s.contact_id AND e.email=lower(trim(address)))"
```

After a backup and the owner's yes, release one with its `id`. Then press
**Sync now** for that source on the Store page. The sync files it with the
reader whose address it carries:

```sh
npx wrangler d1 execute mango-production-db --remote --command "UPDATE source_records SET contact_id=NULL WHERE id='ID'"
```

Both versions were run in turn on one synthetic store that .48 had filled.
At the update every contact, person and stop was unchanged. An issue approved
on .48 went out from .49, once to each reader and not to one who had left. A
request asked on .48 took its yes, and an answer given there could still be
collected with the same Business access.

Back on .48 contacts and stops were as .49 left them, stops said to another
tool included, and nothing was sent twice. An issue approved on .49 went out
there, and a request asked on .49 took its yes. Every own key was refused and
the Business agent went on. Coming forward again, a stop recorded on .48 held.

A key that was not stopped and has not ended works again on .49: stop the keys
on `/agents/keys` before the switch if they should not.

.48 does not have the improvements `CHANGELOG.md` lists for this version. It
has no call to take or hand on stops, so carry them by hand and return soon. It
keeps a stop said to another tool and sends that person nothing. But it does not
give the stop to the mail relay, names no way for it in
`mango.subscribers.left`, and does not let the person sign up again until .49
serves. Let running deletions finish before the switch. A hosted return was not
tried.

An audience made from Shopify browsing or carts that looks back more than 30
days does not work on .48 after .49 has run. .48 counts the cleared days as a
gap and says that the source has not synced. Another sync does not help there.
An approved letter to such an audience waits, and is never sent once its send-by
time passes. Send or cancel it before the switch, or make a new one with an
audience that looks back 30 days or less. On .49 the audience works again.

### Reader requests and isolated return to v0.5.45

Released in v0.5.46 with three migrations. `0140_reader_requests.sql` adds
`reader_stops` and `reader_address_changes`. `0141_standing_approvals.sql` adds
`agent_door_standing_approvals`, the owner's lasting yes to one kind of
customer send. `0142_agent_import_plans.sql` adds the tables of imports an
agent prepared. They only add and change no existing row.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. Never drop the
tables to undo. **Before the switch** do this:

1. Let every running erasure finish on .46. Erase people there, not on .45:
   .45 does not know `reader_address_changes`, so an address in a waiting move
   can stay behind. It does not know the files of a waiting agent import
   either. Somebody erased on .45 stays in them, and applying that import
   later on .46 adds them again as the file says.
2. Answer or decline the requests that wait at `/agents`, or leave them until
   .46 serves again. On .45 a yes to an issue, a sign-up confirmation or an
   import asked on .46 uses the request up and does nothing.
3. Finish the imports an agent prepared, or take them back with
   `mango.data.import_apply` and `undo`. An agent has no tool on .45 to go on
   with them. Taking back one that has not started deletes its files.
4. Have a policy rule that names `external` with review by the owner if the
   owner wants to be asked before a customer send. The first ask is not there
   on .45: under a policy that lets everything run an agent's issue goes out.
5. Plan the return to .46. The protections that `CHANGELOG.md` lists as safer
   in v0.5.46 are not there on .45.

Both built Workers were run in turn on synthetic stores, first with 0140 and
0141 and later with all three migrations. The later run repeated sign-in, the
audience pages, sending, stops, pauses, agent imports, a waiting request and
the lasting yes. At the update this was observed.

- Requests asked on .45 were still there. A yes to publish a sign-up page ran.
  A yes to schedule an issue answered `approval_evidence_changed` and nothing
  was scheduled, because the page now also shows the letter's text and its
  number of readers. From the code, not run: the same holds for a waiting
  welcome series or customer flow. So have these requests decided before the
  update, or ask again after it with a new key.

While .45 served this was observed.

- An issue scheduled on .46 went out at its time, once to each reader. A
  sign-up page published on .46 stayed open.
- A person who had said "never write to me again" got nothing, also after an
  import that listed them as subscribed. They could join again themselves.
- A topic turned off and a pause still counted. A finished address change
  held, and mail went to the new address only.
- The link of a waiting address change answered 404 and nothing moved. Mail
  kept going to the old address. The same link worked again on .46.
- The link of a sign-up confirmation an agent had asked for worked.
- People from a finished agent import stayed. Its report could not be read.
- With mail through Run Edit Run, the copies of a half sent issue that .46 had
  left waiting went out once each. Somebody who had meanwhile left through Run
  Edit Run got none. But .45 does not name the reader's one-click link on
  outside mail, so Run Edit Run does not know that mail as a newsletter. Let
  such issues finish before the switch and wait with new ones. Copies .45 had
  prepared and not sent went out from .46 with the link. A copy whose answer
  was lost on .45 stayed unknown and was not sent again.

After the return to .46 stops, pauses, topics, tags, waiting moves, waiting
imports and the lasting yes still counted. A request nobody had answered
meanwhile could be approved once. An issue whose readers had changed had to be
asked for again. A person who joined again on .45 was subscribed on .46 too.

If somebody was erased on .45 while an agent import waited, have the agent
take that import back on .46 before anyone applies it. This deletes its files
and nobody is written. Then import again from files without that person.
Erasing again on .46 does not help while they are no contact: the page answers
`not_found` and the files stay. If the import was already applied, erase the
person on .46. That worked and left nothing in the import's tables. Files of
an import nobody started are deleted after seven days.

These were run with `rer export` and `rer import` on local copies. .46 takes a
backup made on .45. .45 refuses one made on .46 with
`Mango transfer refused (migration_ledger:unknown:0140_reader_requests.sql)`
and writes no contact, so restore that only into the matched .46 set. A .46
backup restored into a fresh .46 copy brings back stops, address changes, tags
and the people of finished agent imports. The owner of the new copy is a new
sign-in, so two things in the backup do not count for them:

- Earlier agent imports are not listed and cannot be applied or taken back
  (`plan_not_found`). To go on with a waiting one the agent sends the same
  files again and the owner answers again.
- A lasting yes is not in force and not shown at `/agents`. The next customer
  send asks the owner again, unless company policy decides it.

### Company mail and isolated return to v0.5.44

Released in v0.5.45 with two migrations. `0134_company_mail.sql` adds the
`company_mail_*` tables and changes no existing row.
`0136_merged_paid_subscriptions.sql` returns a paid plan left behind by an
earlier merge to the contact that exists now. It adds one trigger that does
the same when a restore completes, and can run again without effect. A
v0.5.43 backup with paid readers was restored into .45 with `rer import`. Its
paid plans came back to the contacts that exist now.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. Never drop the
tables to undo. **Before the switch let every campaign that goes through
Run Edit Run finish, or cancel it.** Never connect SendGrid or Resend on .44
while one still waits: .44 does not know who left through Run Edit Run and
wrote to such a person in a local run. Run Edit Run adds the footer to its
mail, so a letter that .45 had already prepared for it goes out from .44 with
no unsubscribe link and no postal address in its text. Asking `mail.sender`
for the settings of .45 replaced the mail key, so a Worker version from
before that holds a key that no longer works. Before an undo to such a
version have the current mail settings ready for it, or sign-in mail and
confirmations stop too.

.44 runs on a store that has both migrations. In local runs of both built
Workers on synthetic stores this was observed.

- A request held on .44 kept its id over the update. A yes on .45 ran once,
  and .44 showed the same receipt after the return. A yes given on .44 to a
  request asked on .45 ran too, unless its page showed the new "Sender check:"
  line. .44 does not know that line, so the yes answered
  `approval_evidence_changed` and nothing ran. The agent has to ask again.
- With Run Edit Run as the only mail connection, waiting mail stayed queued
  as `provider-authority-unavailable` and .44 sent none of it. A new issue
  could be drafted. Its approval was refused, because .44 has no newsletter
  sender of its own.
- With the installation's own provider, .44 sent an issue scheduled before
  the update once to each reader. It did not send a sign-up confirmation that
  was still waiting. .45 sent that one after the return.
- .44 does not have `mango.subscribers.unsubscribe` or
  `mango.settings.time_zone`.

After the return to .45 the opt-outs made at Run Edit Run were known before
any mail. Waiting mail still inside its window went out once each and not to
the person who had left. The owner's time zone applied again.

.44 changed only how requests wait and one customer flow answer, so what was
seen on .43 with the same mail code also holds for it:

- Waiting mail ended as `send-window-expired` when its window closed. Nothing
  went out from a cancelled campaign. A copy with an unclear answer stayed
  `handoff-unknown` and was not sent again.
- Sign-ups through Run Edit Run went on. One confirmed just before the
  switch, one confirmed while it served and a new one were all recorded.
- It recorded its own opt-outs and gave Run Edit Run none of them.
- It erased contacts and left no address in the `company_mail_*` tables.
  Erasing someone in a waiting letter ended that letter for everyone.
- Merging a paying contact left the paid plan on the deleted contact.
  Migration 0136 is applied once, so that plan stays there until a later
  Stripe event names the reader's email. Do not merge paying contacts while
  the older version serves.

A request to schedule an issue or publish a sign-up page that was asked on .45
is refused on .44 with `approval_evidence_changed`, and nothing runs, because
its page shows words .44 does not write. Ask again there with a new key. The
other way round the yes counts. Both were run with the built Workers. On .44 a
sign-up page advises signing up again, a held page answers 404 and neither
`confirmation_mail` nor `held_signup_pages` is there. With your own SendGrid
or Resend, .44 leaves a confirmation the provider reported as undelivered in
place, so that reader can ask for a new one only 30 days after the sign-up.
.45 allows it an hour after the sign-up, but only when .45 itself received
the report: one that arrived while .44 served is not read again after the
return. An address that bounced for good stays blocked on both.

While .44 serves, new local times are read in `storeTimezone` from its
`src/ext/config.ts`, not in the zone the owner chose (from its code, not
run). Letters already timed keep their moment. A reader whose confirmation
never left .44 can sign up again on .45 an hour later and then gets it. Mango
asks for the end of an accepted copy for two days, so a refusal reported later
than that is not seen. Restore an archive made after 0134 only into the
matched .45 set.

### Waiting requests and isolated return to v0.5.43

From v0.5.44 a request held for a person waits as long as the company policy
says, not only as long as the credential that asked. No migration, setting or
binding changes, and the three approval triggers stay.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. In local runs of
both built Workers on one synthetic store this was observed.

- At the update a request already waiting kept its short deadline. Within it
  the yes still worked. After it the yes answered `approval_expired`.
- On .43 a yes to a request asked on .44, after the asking credential had
  ended, closed it as `approval_authority_lost`. Nothing ran.
- That request stayed closed after the return. One left unanswered on .43 ran
  once when answered on .44.
- .43 refused a credential that lasts 24 hours.

Have the owner leave waiting requests unanswered until .44 serves again.

### Customer messages and isolated return to v0.5.42

Released in v0.5.43 with additive migration `0133_customer_flows.sql`. It
adds `customer_reasons`, `customer_flow_runs`, `customer_flow_nodes` and
`customer_flow_usage`, three indexes on existing tables, one trigger that
keeps a recorded reason fixed and two that count attempts. It changes no
existing row. Queued customer messages are ordinary rows in
`recipient_steps`. The native owner session can also use `GET` and `POST
/api/settings/customer-reasons`, and `PUT
/api/settings/customer-reasons/{id}` with `{"action":"withdraw"}` or
`{"action":"confirm-connection"}`. Withdrawing a reason ends its flows for
good, so it is no part of a return to an earlier Worker.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. Never drop the
tables or triggers to undo. Before the switch let due customer messages
finish, then pause each flow with `mango.flows.pause`. A pause alone does
not keep a waiting message, because .42 does not read it.

Signed .42 runs on a store that has them. In local runs on synthetic stores,
with five customer messages waiting, live and paused, this was observed.

- .42 sent none of the five. Three were for people who do not subscribe to
  the newsletter. It ended those for good as `channel-not-subscribed`.
- The two for newsletter subscribers stayed queued with
  `approval-or-sender-authority-changed`.
- It opened Flows, reviewed and sent a new issue once to each reader, took a
  signup and erased a contact. No table kept the erased address.
- It marked a customer flow message as completed once nobody waited for it.
- It has no `mango.flows.options` and Switch on ignores customer flows. It
  does not redact an erased person from recorded reasons. HTML with two
  unpaired low surrogates in a row stops with an error.

After the return to .43 each flow has the state it had. A live one goes on
at the next minute, also where .42 had marked its message completed. A
paused one waits for `mango.flows.activate`. The two queued messages went
out once, when the 24-hour limit cleared inside their send window. A message
past its window is dropped. Someone whose message .42 ended gets nothing
more from that flow. Check each recorded reason for the name of anyone
erased meanwhile. Restore an archive made after 0133 only into the matched
.43 set.

### Switch on records and isolated return to v0.5.41

Released in v0.5.42 with additive migration `0132_switch_on.sql`. It adds
the `switchon_*` tables and `switchon_copy_erased`, a trigger that unlinks
an address when it is deleted. It alters no existing table. Nothing in them is read by approval, scheduling,
enrolment, consent or dispatch.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. Never drop the
tables or the trigger to undo. Signed .41 runs on a store that has them.
In a local run on one synthetic store it read the audience, segments and
a draft made on .42, sent that draft once, took a signup and erased a
contact. The trigger unlinked the erased person. These differences remain
while .41 serves.

- The Switch on page and its three tools are absent. Existing rows wait.
- A `clicks:read` connection gets 404 for clicks and no other access.
- A new write with an undeclared field runs without that field.
- Erasure does not redact the person's address from recorded words, notes,
  needs or loaded subjects. After the return to .42, remove any record or
  load that names someone erased meanwhile and record it again without them.

Restore an archive made after 0132 only into the matched .42 set.

### Segment handover and isolated return to v0.5.40

Released in v0.5.41. Keep rer 0.2.265. No migration after 0131.
Owner decisions use existing lifecycle audit entries separate from segment
versions. Review the [manager guide](docs/newsletter-segments.md#hand-one-segment-to-another-agent)
for withdrawal and reversal of one edit.

Follow [Recovery for v0.5.62](#recovery-for-v0562) first. Pause agents,
drain requests and reconcile approvals, reviews, private drafts and receipts.
Withdraw each handover in Settings and withdraw the delegated Business access.
Record segment IDs, current revisions and outstanding campaign commitments.
Keep the current database, operator and Business settings, revocations, audit,
copies, erasures, frozen assignments, queues and provider facts together.
Never roll back storage or replay deliveries to reverse this change.

Keep .40 isolated behind maintenance controls. It lacks the handover setting
and can ignore the new argument or use an unversioned audience. Block agent
traffic and writes. Allow only the authenticated native evidence read needed
to reconcile the saved segments. Return the handover Worker, discovery, guide
and lock together. Check the same segments and copies, recent decisions,
Pause, Stop and consent before resuming. A retained active handover can work
again if it was never withdrawn. Verify withdrawal before reopening access.

For a local drill, build the signed v0.5.40 source
`8e9bc3e16006624efac82b9a70f6a94d70429904` with the pinned tools and save its
complete dist outside the checkout. Build this candidate and run the following.

```sh
MANGO_HANDOVER_PREVIOUS_DIST=/absolute/path/to/v040/dist node --test operations/agent-segments.test.mjs
pnpm run test:campaign-results agent-segments.journeys.ts agent-segment-subject.journeys.ts agent-subject-draft.journeys.ts
node node_modules/@runeditrun/rer/cli/agent-door.mjs
node scripts/verification/test-budget.mjs
```

The drill creates the segment on .40, upgrades on the same synthetic storage,
then returns to .40 with only the owner’s segment read allowed. Back on the
candidate it checks the retained receipt, reversal and withdrawal. The subject
journey checks all four frozen assignments after a delegated edit.

### Welcome activation and return to v0.5.35

Apply 0127 once after 0126. Use rer 0.2.265 with the matching
portability code and locks. Existing native drafts remain inert on upgrade.
Keep affected reads, including review, audit, history and retries, private
at the origin and every ingress even under Stop and throughout recovery.
Stop alone does not isolate those reads. For older backups requiring schema
acknowledgement, inspect the schema and migration history first. Use only
the matched .36 restore path in a fresh, isolated destination. Preserve
the original archive and isolate any partial import. Never try an unsupported
archive on the .35 planner.
The [manager guide](docs/agents.md#manage-a-welcome-series) covers the
Business scopes, limits, approval and review holds. The owner uses **Flows →
Delegate welcome sending**. The native owner session can also read
`GET /api/settings/welcome` and submit `PUT /api/settings/welcome` with the
returned `id` as `expectedId` and a complete `limits` object. Its fields are
`maxContacts` (1–10,000), `dailyAttempts` (1–40,000), `usdCentsPerAttempt`
(0–10,000) and `allowClicks` (boolean). A stale setting returns 409.
Changing limits retires the current commitment. To withdraw, send
`limits: null` or use **Withdraw and retire**. Restoring the same choices
cannot reactivate a retired revision. Verify the flow and operator events
in Activity and the Business decision, review and operation at `/agents`.

For a reversal to signed .35 with rer 0.2.262 and its matching copies at
`28d6de4a146387dc022e370072a4455700b27ac3`, follow
[Hosted Worker recovery](#hosted-worker-recovery) first. Close admission, drain
in-flight changes and inventory the active revision, queued work, outstanding
approvals, reviews, accepted handoffs, unknown outcomes and both queues.
Settle pending decisions and use **Withdraw and retire** before switching
builds. Withdraw flow access at the Business. Pause alone is temporary.
Check that settings show no current run and no limits. Require zero for
both counts before switching, and again on return.

```sql
SELECT count(*) FROM welcome_runs WHERE state <> 'retired';
SELECT count(*) FROM recipient_steps r JOIN welcome_nodes n ON n.revision_id=r.revision_id
WHERE r.transport_disposition IN ('queued','handoff-unknown');
```

Keep the serving Worker if either check fails. Reconcile signed evidence
with the original provider and resolve uncertainties before replacement. Preserve the store, migrations
through 0127, native drafts, activity, decision ledger, limits history, recipient
steps and provider facts. Keep form retirements, consent, erasures, prior
withdrawals and frozen subject assignments. Return the Worker, source lock,
manifest and guide together without mixing versions. Never clear leases,
delete receipts or roll back the database to make a send appear pending again.

The older Worker reads the drafts but lacks the welcome tools and cannot
authorize these agent handoffs. It can still process delayed provider
facts. On return, compare the same revision, activation operation and step
counts against the inventory. Confirm retirement and inspect any late
facts before enabling fresh limits. A new series needs its own preview
and activation. The local negative rehearsal deliberately switches with
paused work to check containment. Do not do that during a real cutover.

### Isolate delegated confirmation reads and return to v0.5.39

For [one known form receipt](docs/agents.md#with-a-known-form-receipt),
withdraw `confirmations:trace` through Business and retire outstanding
access. Stop collecting held reads and reconcile decisions privately.
Discard case selectors. Existing confirmation pairs remain a separate
authority. Withdraw that access too before undo. A policy change alone
cannot recall a response already disclosed.

Follow [hosted recovery](#hosted-worker-recovery) before any change.
Close all ingress including direct origins, drain reads, writers, Cron
and all queue consumers and reconcile outstanding handoffs. Keep the
serving build isolated if any work is unresolved. Only allow the named
owner inspection on the isolated signed .39 Worker. Keep MCP, signup,
reference issuance and dispatch closed even under Stop. Never mix builds,
rewind D1, retry signup or resubmit mail.

Retain rer 0.2.265, its restore bridge, the exact policy and paired
authority files, current storage through 0136 including 0093 before 0127,
bindings, audit, usage, receipts, capture links, form views, recorded
form POSTs, the trace epoch, hourly form counts, restrictions, erasures
and retirements. Migration 0130 adds `signup_form_uses`,
`signup_trace_epoch`, a nullable `signup_form_views.trace_epoch` and
`signup_trace_restore`. Until the first advance the epoch is zero and the
counter table is empty. Signed .39 shares this schema. Both Workers can record
views in the same epoch. Never drop, rewind or backfill
these tables.

A Mango archive carries the views, captures, uses and epoch exactly. At
publication a second trigger records the greatest imported view ID in
`signup_trace_restore` on the destination alone. A delegated read can
only use a later view, even if the archive includes an approval and a
matching epoch. Before reopening, verify that `last_view_id` equals
`COALESCE(MAX(id),0)` from `signup_form_views` when 0130 is applied at import,
even for a pre-0130 archive. An older store upgraded after restore has
only NULL epochs on its old views. Keep ingress closed if either check fails.

Withdraw affected access again, verify withdrawal and discard selectors.
Advance the trace epoch on every return to this Worker and after any
restore, even if isolation held. Do it once, after only the matched current Worker (for this release, .54)
serves and before reopening any ingress, signup or held collection.
Never advance on a fresh target before import.

```sql
SELECT COALESCE((SELECT epoch FROM signup_trace_epoch WHERE id=1),0) AS epoch;
INSERT INTO signup_trace_epoch(id,epoch) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1;
SELECT epoch FROM signup_trace_epoch WHERE id=1;
```

The last value must be higher than the first. Every view shown before
then stays unknown, including approved reads not yet collected. Views
shown afterwards trace without any further step. Do not repair older
views. On return verify signed settings before policy, Stop and
withdrawals, ledger counts and foreign keys. Check fresh authority before
any approved reopening. A stopped installation must remain stopped. See the
[local return drill](VERIFYING.md#delegated-form-receipts).

### Isolated return from v0.5.38 to v0.5.37

Use only [supported hosted recovery](#hosted-worker-recovery) to adjacent
signed v0.5.37 with its matching rer 0.2.265, bridge, bindings and locks.
Older return instructions below describe earlier upgrades. Close affected
reads and writes at every ingress and direct origin, including during Stop,
undo and return. Authenticated owners can still see contacts, drafts and
Activity under Stop. Hold reporting. Keep confirmation references private,
withdraw the delegation and discard the pairs. No transport result grants
permission or proves delivery.

Pause admission and drain readers, reviews, both queues, leases, retries
and schedulers. Reconcile privately against original requests and signed
evidence. Withdraw and retire welcome work. Require zero active, queued
and unresolved work. Otherwise keep the serving Worker isolated. Never mix
schedulers. The older build can miss a lost response and round policy input.
Keep history, original bodies, keys, cursors, migration history through
0127 including 0093, bindings, restrictions, withdrawals, retirements and
all ledgers. Never replay, backfill or rewind. On the matched .38 return
verify current authority, signed settings before policy, Stop, exclusions,
retained facts, receipts and queues before any approved reopening.

### Exact policy input and isolated undo

Rebuild the Worker with the three [policy input files](src/vendor/base/agent-door/ADOPTING.md#preserve-exact-policy-limits)
together. No CLI, schema, accounting or unit change is needed. Reload all
open editors. Verify original text at every client and signer as described
in [Check a policy limit](docs/agents.md#check-a-policy-limit). An earlier
client may already have rounded a number or discarded a duplicate. A
valid signature cannot prove what the owner originally entered.

Hold affected approvals, actions and paid reads until the owner reconciles
the original limits, currency, usage, signed revision and adoption receipt.
Keep original evidence private. Never convert, round, reissue, widen
authority or replay work. For paired installations keep signed settings
before policy and the identity and sequence checks below.

Before undo, drain requests, schedulers, retries and consumers. Isolate
at every ingress and the origin outside the Worker. Pause and Stop alone
cannot protect policy intake on an older build. Keep a protected backup.
Return only the matched parent Worker, configuration, copy records and
source lock under isolation. Allow only reviewed native inspection.
Block editor and policy traffic, MCP, approvals and background work.
Retain current D1, assets, settings, Stop, heads, withdrawals, exclusions,
erasures, queues, history, usage and receipts. Never rewind storage.

Drain that build before restoring the fixed set together. Verify a single
serving version, pairing, native authority, withdrawals, Pause and Stop,
the same head and original receipts and charges. Repeat the [local
checks](VERIFYING.md#exact-policy-intake) on disposable data. Reload
clients and reopen only reconciled paths with owner approval. Follow
[Hosted Worker recovery](#hosted-worker-recovery) for any hosted action.

### Undo and return for private welcome timing

The [named reader handoff](docs/agents.md#delegate-known-readers-once)
requires additive migration `0131_welcome_readers.sql` after unchanged
0130. Leave 0128 and 0129 reserved. Drain earlier Workers before enabling
the new PUT. The migration starts empty and converts no pairs, approvals,
flow limits or Business scopes. Require matching signed settings before
policy, the paired native owner and explicit `welcome:read`. Each read
checks the same installation, Business, sponsor, agent, client, consent,
newsletter sender, destination, original consent and activation.
Missing activation provenance stays unknown. Retired series can retain
history. A retired credential cannot collect it.

To end a task, [withdraw the selection](docs/agents.md#replace-or-withdraw-the-selection)
and withdraw Business access. A replacement rotates the reference.
The local `welcome_readers` rows link positions to native records and
are excluded from portable archives. Erasure cascades through the
consent and address links. A `welcome.readers` setting event records
the owner, time, scoped manager digest and count (zero on withdrawal).
Keep this audit history. The unpublished welcome pair was retired for
all managers, including held collections and managers with no selection.
Discard any old pairs. No audit marker is needed to refuse them.
Stop clears selections. Neither a restart nor a policy approval reissues
a reference. Check the [lost-response procedure](#a-lost-newsletter-or-welcome-response)
even if the read has no matching history.

For an isolated undo use only the adjacent signed v0.5.39 Worker
`37149cccc8e576b3987c3b34546200a022b1d40c`. Retain both matched builds
and the current private backup. Apply the
[0.5.62 recovery checks](#recovery-for-v0562). Isolate every ingress
and origin, including MCP, native delegation, settings, approvals, retries
and background activity. Drain workers and reconcile pending activity.
Withdraw selections and affected Business consents, retire access and
discard references before switching. Verify zero rows in `welcome_readers`
and both [welcome drain counts](#welcome-activation-and-return-to-v0535)
at zero. Keep storage through 0131. Signed .39 retains the welcome read
and can still dispatch. Permit only reviewed native inspection while
isolated. Follow [Hosted Worker recovery](#hosted-worker-recovery) for
every hosted action.

Drain .39 before returning the matched candidate, manifest, deployment
spec, documentation and source lock together. After every restore or
return, repeat withdrawal and the [trace epoch procedure](#recovery-for-v0562)
before admitting traffic or held collections. Keep current data, erasures,
restrictions, retirements, receipts, queues, schedules, limits, audit and
Stop. Never rewind or replay. Verify a single serving version, foreign
keys, both drain counts, empty reader selections, signed settings before
policy, current authority, withdrawals and refused old collections.
Require a new deliberate delegation under fresh authority before resuming.

### Paired reads and isolated return to v0.5.36

Keep affected reads private at the origin and every ingress, even under
Pause or Stop and through return. Native contacts, history, drafts and
decisions can remain visible. Before switching Workers, isolate MCP, agent pages,
reference issuance, approval decisions, retries, relay pulls and scheduled
work. Drain old instances, active reads, approval executions, jobs and
queue consumers. Pause admission and inventory both queues. Reconcile
uncertain handoffs with signed evidence and settle outstanding reviews.
Withdraw and retire welcome work on the serving build. Require both
welcome counts above and active, queued and unresolved work to be zero.
If anything remains uncertain, keep the serving Worker isolated. Keep
a protected backup and the original 0.5.36 build, source and matching
configuration. Preserve current D1 through 0127, signup pages, welcome drafts and runs, assets,
binding identities, audit, usage, receipts, exclusions, consent, erasure
floors and suppressions. This change has no migration or backfill.

On a controlled path deliver signed settings to `/api/rer/business-settings`
before policy to `/api/rer/agent-policy`. Verify the issuer, canonical origin,
installation subject and Business agree. A mismatched first head returns
409. A retained mismatch closes Business access. Isolate and reconcile
with the owner. Only accept genuine matching deliveries under the existing
revision and sequence rules. Never edit claims, clear either head, remove
exclusions or mint a higher sequence to get past a refusal. Settings delivery
expiry does not expire the applied document. Policy expiry still applies.
Stop retains the document and mapping for signed controls. A resume does
not grant access, restore withdrawn approvals or imply subscriber consent.

For code undo use only supported recovery to the adjacent signed .36
Worker with its matching rer 0.2.265 and copy records. Preserve queue
history, original bodies, keys, cursors, enforcement, withdrawals and
retirements. Do not run an old restore on an unsupported archive.
Keep the old Worker **isolated**. It lacks the new checks
and could accept earlier reference pairs. Allow only an explicitly reviewed
native inspection behind maintenance controls. Keep agent and public
traffic, writers and background work closed. Do not rewind storage, replay
a mutation or delivery, widen scopes or reconstruct missing authority.
Return the matched Worker, guide, copy records, deployment spec and source
lock together, drain the isolated build and confirm only one version can
serve. Verify settings and policy, Pause, Stop, original and current
retirements, native visibility, existing pages and receipts before reopening
approved paths. Replace old reference pairs via the
[owner handoff](docs/agents.md#check-one-known-subscriber). The new reader
does not accept earlier pairs. Follow [Hosted Worker recovery](#hosted-worker-recovery)
for any hosted action.

### Subscriber preferences and return to v0.5.33

Version 0.5.34 adds one scoped sensitive read and the owner’s
[reference handoff](docs/agents.md#check-one-known-subscriber).
No schema or data conversion follows 0125. Existing grants keep their
limits. Grant `preferences:read` explicitly, check the sensitive policy
and inspect decisions under `/agents`. The read stores no subscriber
directory or result. Approval records bind a digest of the request. Review
and approval summaries omit both references. Treat the pair and any answer
as private. Use the matched rer 0.2.262 and door copies throughout.

For a return, stop reference issuance and new requests, settle reviews,
reject pending preference approvals, withdraw the grant, discard outstanding
pairs and pause agents. Quiesce writers, jobs and queues, finish pending
erasures and take a matching private backup. Follow
[Hosted Worker recovery](#hosted-worker-recovery) for any hosted action.
Return the Worker, door manifest, guide and lock together. Keep one writer,
current storage, settings, bindings, grants, withdrawals, audit, decisions,
usage, erasure floors, permissions, suppressions, queues, segment revisions
and frozen subject test assignments. Preserve migrations through 0125. Never rewind
data or replay delivery. The parent lacks both the tool and the reference
route. Refresh discovery. On a forward return verify Pause and withdrawals,
inspect outstanding decisions, then resume only with current authorization
and fresh references. A code change alone does not invalidate an unexpired
pair when the same installation and grant return.

### Agent receipts and return to v0.5.32

Upgrade the CLI, lockfile, Worker, access revocation handler and migration
inventory as a unit. Before changing versions, close admission **outside**
the Worker. Block MCP, approvals, review actions, subscriptions, embedded
callers and read retries on every origin. Drain old instances, jobs and
in-flight decisions. Quiesce queues and record late withdrawals and provider
evidence for reconciliation. Keep the signed source, exact version pair,
bindings, settings and a tested private backup.
Match outstanding operations against Activity, both decision queues, native
receipts, frozen recipients and handoff records. A missing response does
not establish that a write failed. Leave uncertain work closed.

On a disposable restore of .32, verify the migration ledger through 0123,
including installer grants (0117) and access revocations (0121). Confirm
the review table lacks `version`. Apply `0124_agent_review_version.sql`
(Base 0051) once, then `0125_agent_saved_authority.sql` (0052) once.
Existing marks start at version zero. Discard old snapshots. Check the
Stop, withdrawal, retirement, policy and terminal cleanup triggers before
opening the new Worker. The intervening Base 0050 belongs to Business
opens, which this edition does not adopt. Do not reapply fresh-schema SQL.
Existing unbound Business holds close as `approval_unbound` and interrupted
executions without results become uncertain. Never supply missing authority,
reset a claim, revive a hold, replay a write or reconstruct an earlier receipt.
A new grant cannot replace a retired original. Keep saved authority private,
including in backups. Preserve later denials through expiry across restore.
Reconcile revocations and erasures before reopening any path.

For a return follow [Hosted Worker recovery](#hosted-worker-recovery).
Drain again. Keep current storage, migrations, queues, policy, usage,
review versions, approvals, erasure history, restrictions, segment copies,
test assignments and receipts. Never rewind schema or restore stale data.
The retained .32 Worker neither advances review versions nor enforces these
bindings. Keep its door isolated externally **even under Stop**. A person
can still reach decisions independently of agent admission. Allow only
verified compatible native reads during the return, with jobs and writers
off. If isolation, version pairing, secret inheritance or compatibility is
unproven, preserve the serving installation and correct forward. Resume only
on a matched Worker after checking denial records, authority and native
outcomes. Never repeat a send to resolve uncertainty.

### Delegated segments and return to v0.5.31

The [manager guide](docs/newsletter-segments.md) covers reversal of one
segment. Use the current revision. Review Undo and `action: reverse` both
record a new version. Neither edits campaign copies, changes permission
nor restarts delivery. If staff took over, reconcile on the Audience desk.
Do not replay a write to investigate an uncertain outcome.

For a Worker return, follow [Hosted Worker recovery](#hosted-worker-recovery)
first. Pause new work, decline pending segment requests and settle open
reviews while the segment tools are still present. Reconcile campaign
commitments separately. Keep the serving data, grant and decision history,
opt-outs, erasure receipts and queues. No migration or downgrade SQL is
needed for this change. Never restore earlier data to reverse a rule edit.

The original 0.5.31 Worker reads active segments and the copied rules in
drafts. It lacks both segment tools and their review Undo. Retired segments
stay off the desk. Keep their IDs and receipts. After returning forward,
inspect the current rules, confirm the same Business and live authority,
then review every affected draft before any separate approval. A staff edit
or deletion while on the older Worker invalidates the previous agent
revision. Keep it with staff. The local drill covers the pinned parent only.
Hold segment-based draft changes on .31. It can ignore segment_revision
and copy different rules. Refresh discovery after each switch. Compare
saved subject tests, assignments, winner and handoff records. Keep the
original keys and never replay delivery to recover a missing reply.

### Subject test drafts and return to v0.5.30

Follow [Hosted Worker recovery](#hosted-worker-recovery) first. Quiesce
calls, decisions, writers, jobs and queues. Settle in-flight work, check
Activity and both decision queues, and back up matching state and settings.
Defer the switch while a test edit or its outcome is unresolved. Preserve
Pause, Stop, withdrawals, grants, consent, histories, ledgers, original
keys, receipts and current storage through migration 0123.

Return the Worker, guide and lock together. The older Worker reads saved
tests but can ignore `subject_test` on a content save. A candidate key
can conflict there. Hold test edits and their approvals until a supporting
Worker returns. Keep the original arguments and key. Never strip a field,
retry a change to collect evidence or rewind data. Check the saved draft
and receipts in native review across both switches. Refresh tool discovery
and [review the exact proposal](docs/agents.md#propose-a-subject-test)
before any separate commitment.

### Pending merged deletions and return to v0.5.29

A .29 deletion can stop with HTTP 500 at `recipient_steps_once_idx` if
merged readers shared a revision and step. A blocked report alone cannot
identify the job. Keep the original receipt private. If its reference is
lost, have the authorized maintainer check the current installation read-only.

```sql
SELECT reference, requested_at, revision FROM audience_erasures WHERE state='pending';
```

Match the request time and operator Activity privately. Stop on any mismatch.
Never export the scope, edit rows, reset a cursor or start another deletion.
Follow [Hosted Worker recovery](#hosted-worker-recovery) first. Hold new
commitments, settle in-flight work and quiesce writers and queues for the
switch. Keep one writer on the same storage through migration 0123.

On .30 an operator with `contact.erase` can reopen
`/app/audience/deleted?erasure=REF` to resume automatically.
After interruption use **Continue deletion**.
Equivalent calls in the existing native session, with the same origin for POST,
are shown below. Replace REF with the original reference.

```http
GET /api/audience/erasures/REF
POST /api/audience/erasures/REF/resume
GET /api/audience/erasures/REF
```

Continue while pending (202 on resume). After an interrupted reply read
the receipt again. Queue and minute jobs can also advance it. Require the
same reference, `complete`, completion time, expected removal counts and
retained opt-out channels. Escalate privately if progress stalls. Until
completion treat unavailable reports as unknown. Then reconcile the
[anonymous counts](docs/agents.md#reconcile-a-merged-deletion) and Activity.

Defer return while any deletion or handoff is unresolved. Recheck hosted
recovery, Pause, withdrawals, Stop, both decision queues and Activity.
Quiesce again and preserve a protected current backup. Return the Worker,
guide and lock together. Keep current D1, R2, erasure floors, settings,
grants, consent restrictions, decisions, keys, ledgers, histories, queue
contents and cursors. Never rewind storage or restore personal data.
If .29 already processed recipient pages, the original reader overlap
across steps may be lost. Keep the cursor. On .30 a null
`accepted_recipients` means unknown. Ignore .29 reader counts in that
case, even after a completed deletion. Reconcile step outcomes only.
On .29 avoid starting affected deletions and return promptly to .30 to
process them. Recheck receipts and totals across both switches before
resuming ordinary work. Never replay calls, re-enroll readers or resend.

### Missing replies and return to v0.5.28

Follow [Hosted Worker recovery](#hosted-worker-recovery) first. Stop new
calls and decisions, quiesce jobs, queues and writers, settle in-flight
work and back up matching state and settings. Check Activity, both queues
and the [original revisions](docs/agents.md#resolve-a-missing-schedule-reply).
Defer on unresolved handoffs. Keep one writer, all current data and ledgers,
original keys, decisions, summaries, assignments, grants and restrictions.
Return Worker, guide, copy record and lock together. Both builds read
the same history through migration 0123. On .28 disregard claims that
nothing ran or a reply arrived. Keep using independent evidence through
the forward switch. Never rewind data, replay calls or relax controls.

### Revision history and return to v0.5.27

The [revision report](docs/agents.md#check-an-older-send-without-contacting-anyone)
reads existing evidence through `reports:read`. The schema through 0123,
Base pins, scopes, send limits and delegation gates are unchanged.

For a return to the retained parent `afd772eb`, follow
[Hosted Worker recovery](#hosted-worker-recovery) first. Stop new calls and
decisions. Inventory Activity and both queues through empty pages. Quiesce
writers, scheduled jobs and consumers, let in-flight work settle and back up
matching state and private settings. Check open reviews, pending approvals,
sample and remainder assignments and any uncertain handoffs. Defer if
unreconciled. Preserve Pause, withdrawals and Stop. Keep one writer and
the current stores, schema, bindings, migration ledgers, frozen approvals,
consent, suppressions, erasures, decisions, histories, receipts, dated keys,
cursors and queues together. Never replay a send or rewind data.

Return the Worker, door and source lock together. Refresh discovery and
omit history arguments on .27. Its report still shows the active results.
Check both queues and keep receiving late events under the original
identities. On the forward return, compare the same campaign and revision
IDs with [the two-build drill](VERIFYING.md#revision-history-and-worker-return).
No reapproval, backfill or new grant is needed.

### Delegated email and return to v0.5.26

Keep public migration 0123 and the existing store. In Settings under
Operators, the paired owner can enable subject tests and retrospective review separately.
The owner change is versioned by its lifecycle audit event for this Business.
Changing either choice invalidates unfinished delegated schedules, even
after switching back. Reconcile and cancel affected work first. Grant
`campaigns:delegate` only to agents intended to use these choices. See
[the agent guide](docs/agents.md#delegate-a-subject-test-or-allow-retrospective-review).

A review at `/agents` can remain open while retrospective dispatch proceeds.
Flag to hold remaining work and inspect the campaign. A mark cannot repair
revocation, an expired window or a changed policy. The send window and
sample cutoff continue during pauses. A missed sample can lead to the
default subject. A handoff already in flight may finish after Stop. Reconcile
provider evidence and unknown attempts before making any replacement.

For a return to v0.5.26 (`2073fa74`), follow [Hosted Worker recovery](#hosted-worker-recovery)
and the inventory and cancellation procedure below. Check both queues
through empty pages and inspect Activity. Include ordinary schedules and both the
sample and queued remainder, even while the winner is undecided. Use
`mango.issues.cancel` with separate `campaigns:cancel` authority for the
original agent or cancel as the owner. Match the original campaign,
revision, recipient-step and handoff identities privately. Check signed
events even after cancellation. A 202 without an ID remains uncertain.
A delivery can precede recorded acceptance. Never resend either.

Let a scheduler tick settle stranded refusals. After reconciliation,
withdraw the grant and disable both delegation options while the owner
still has authority. Quiesce writers, jobs and queues, repeat the residual
check below and back up matching data and private settings. Use only the
supported recovery for the verified version pair. Return the complete
Worker, door, copy record and source lock together with one writer.
Keep current storage, bindings, migrations, decisions, withdrawals,
consent, suppressions, erasures, assignments, the winner, queue history,
idempotency records and provider evidence.

Reopen `/agents` without cursors. The .26 Worker lists a broader registry,
enforces scopes on calls and cannot authorize delegation or show its review
mode. It understands ordinary schedules and native tests. Check accepted
counts and cancelled remainders by original IDs, keep receiving late
events and never retry an uncertain send. Rehearse on an isolated copy.

### Returning to the reporting Worker after agent scheduling

The reporting Worker understands draft receipts and migration 0123. It
cannot authorize agent schedules. Follow [Hosted Worker recovery](#hosted-worker-recovery)
for every hosted change. Do this inventory on the scheduling Worker before
any older reader or queue consumer starts.

1. Stop new commitments and reviews. Reject or expire outstanding
   `mango.issues.schedule`, `mango.issues.delegate` and `mango.issues.cancel`
   approvals at `/agents`. Pause agents and wait for
   running calls to settle. Check the audit trail and campaign records even
   if the caller never received a receipt.
2. For each active agent approval, cancel all remaining work on the campaign,
   including future, paused, review-held, revoked, retrying and partly sent
   work. **Undo** can cancel an untouched revision. Once any handoff has
   started, use **Cancel remaining sends**. A pause alone can be lifted.
   Keep independently approved human schedules and their original authority.
3. Let in-flight operations settle. Confirm all unsent rows have left the
   queue. Reconcile every `handoff-unknown` and any started attempt without
   a definite outcome using the original provider, message identity and
   signed events. If an outcome remains uncertain, keep dispatch stopped
   and defer the downgrade. A known acceptance needs no resend even if the
   final delivery event has yet to arrive. Continue receiving late evidence.
4. Stop writers and scheduled work. Recheck pending decisions and run this
   read-only check for residual work. Expect no rows. Investigate any
   missing or inconsistent history before proceeding.

```sql
SELECT a.campaign_id, a.revision_id, c.state,
       count(*) FILTER (WHERE r.transport_disposition='queued') AS queued,
       count(*) FILTER (WHERE r.transport_disposition='handoff-unknown') AS uncertain
FROM campaign_approval_requests a
JOIN campaign_revisions v ON v.id=a.revision_id AND v.campaign_id=a.campaign_id
JOIN campaigns c ON c.id=a.campaign_id
LEFT JOIN recipient_steps r ON r.revision_id=v.id AND r.campaign_id=c.id
WHERE a.idempotency_key GLOB 'agent-schedule:*' AND v.approved_by_operator_id IS NULL
GROUP BY a.campaign_id, a.revision_id
HAVING queued>0 OR uncertain>0 OR
  (c.active_revision_id=a.revision_id AND c.state IN ('scheduled','dispatching','paused'));
```

Keep 0123, current storage, frozen recipients, suppressions, erasures,
approval and audit records, queue identities and handoff evidence together.
Agent approvals deliberately have no human approver. If the reporting
Worker encounters one, it may report `sender-approval-required`. Stop,
preserve the record and cancel remaining work. Never populate an approver,
reapprove, retry the handoff, reset idempotency or rewind the database.
An old receipt is historical even after the scheduling Worker returns.

## Authored newsletter draft API

For a blank newsletter, send `{"mode":"blank"}` to `POST /api/campaigns`.
You can save it without a step. To match the editor’s estimate before
choosing a time, send `campaignId`, the draft’s `inclusionRuleJson`,
`exclusionRulesJson`, `senderName` and `messageCategory`, plus
`channels: ["email"]` and `readersOnly: true` to
`POST /api/campaign-authoring/audience`. Omit `stepCounts` in this case.
Omitting both `readersOnly` and `stepCounts` assumes one step per channel.
An untimed newsletter can have eligible readers with zero recipient steps.
After a source change during the check, totals can be null and the review
can lack a snapshot. Check the sources and refresh the saved draft’s checks.
Never treat a missing count as zero.

An authenticated same-origin POST `/api/campaigns` accepts `{ "composition": <draft fields> }`. Required fields are name, email subject/body/text, sender name/from/reply-to/address, message category, audience description, structured inclusion rule and one or more timezone-resolved steps. Links and exclusions are optional. All content, steps and the operator attribution are inserted atomically in draft state; this request cannot approve, schedule or send.

A mail-only inclusion rule may use `{ "version": 1, "operator": "all", "predicates": [{ "sourceType": "contact", "field": "emailStatus", "comparator": "eq", "value": "subscribed" }] }`. Contact fields are limited to id, email, displayName, emailStatus and smsStatus. These are recorded contact data, not commerce facts. Derived source requirements omit contact fields but continue to require every commerce predicate's real source. Consent, dormancy, suppression, frequency, frozen-candidate and dispatch checks still apply. Source requirements are derived by the server, not trusted from request JSON.

The response supplies `campaignId` and `revisionId`. Read `/api/campaigns/:id`, save with PATCH `/api/campaign-revisions/:revisionId`, recompute via POST `/api/campaigns/:id/checks` with `{revisionId}`, and approve via POST `/api/campaigns/:id/approve` with `{revisionId,idempotencyKey}`. Approval remains fail-closed on missing sender/provider evidence.

**Editing a saved draft.** Read `GET /api/campaigns/:id/review` and send
`PATCH /api/campaign-revisions/:revisionId?review=true` with `savedAt` beside
the edited fields. Use the integer milliseconds from
`Date.parse(revision.updatedAt)` on the review you edited. That stamp
advances even when the ID and version stay the same. A missing or stale
stamp returns 409 `stale_revision`. A save that would replace separate
plain text returns 409 `separate_plain_text` unless the operator explicitly
chose the new wording and the request includes `replacePlainText: true`
for that stamp. Saved plain text still comes from the body.
From .61 loose text before a paragraph, list or table ends its line. Stored
text that matches either line layout exactly is replaced without asking.
Any other difference, white space included, counts as separate wording.

The editor’s 200 response gives the write’s own `savedAt`. Check a fresh
review against it before reporting the saved wording. If the words or stamp
differ, or a reply is missing, [compare the drafts](docs/first-newsletter.md#if-a-draft-reply-goes-missing).
Never stamp old fields with a newer time and resubmit them.

**Inserting a reusable block.** For a campaign, send
`target: {kind: 'campaign', id: revision.id}` and
`savedAt: Date.parse(revision.updatedAt)` from the review you edited
alongside the block's `version` and your working `emailBody` to
`POST /api/reusable-email-blocks/:id/place`. An editor body without that
stamp or with an old one gets 409 `stale_revision`. Omitting the body
appends to the stored copy. An insert that would replace separate wording
gets 409 `separate_plain_text`. Compare both versions in the full editor
before deciding whether to change them.

After a conflict or missing reply, read the review again. Compare the body
and `revision.reusableBlockIds` (one source ID per linked copy in placement
order) with the earlier review. Check a successful answer against its own
`savedAt` too. A late reply can hide a later edit. Never retry automatically.
The insert saves the body and embedded links and clears the previous checks.
Save any remaining edits separately or refresh the checks for the saved draft.
When a full draft save reorders linked blocks, it moves their placements in
the same write. Compare both saved parts and the ordered IDs on reopening.
Identical paragraphs alone cannot tell you which source was linked.

Each confirmed replacement keeps the earlier wording in the editing tab.
If another conflict interrupts a correction, check every earlier copy before
saving the full draft. Inserting a block leaves those references available.
Dismiss a copy to remove just that one. A confirmed full save clears the
references. Preserve any needed words privately before closing the tab,
reloading or switching versions.

**Partial draft edits.** Without `review=true`, omit `emailBody`, `links`,
`emailMobile` and `replacePlainText` to edit metadata. Mango still
canonicalizes older HTML. If the body reads the same, the saved plain
part stays intact. A supplied `emailText` cannot set it directly.
On a stamped edit, a repair that would overwrite separate wording
returns 409 `separate_plain_text`. A body, link or mobile edit
that would replace separate wording needs the same explicit choice and
stamp as the full editor. A valid edit with an out-of-date `savedAt` on
an existing draft returns 409 `stale_revision`.

To remove a destination, remove its anchor in `emailBody` and omit the
destination from any supplied `links`. Mango derives links from the body
and adds missing destinations from the supplied list. An empty list
alone leaves anchors in the body.

**Campaign tagging** takes the revision `id`, `savedAt` and frozen policy
together from `GET /api/settings/analytics/campaigns`. It sends only
`savedAt` and `utmPolicyJson` to the partial PATCH. The reply includes
the time of that write in `savedAt`. Check the same draft again against
that time and policy. A conflict or an uncertain answer calls for a fresh
choice, never an automatic retry. A successful check is a snapshot.
Another save can finish while the read is in transit. The next write
still checks its stamp. A draft with a null policy starts
unchecked. Enabling tagging uses the defaults loaded in Settings.
Disabling it again leaves an explicit policy with tagging off.

**Older clients.** A partial PATCH can still omit `savedAt`. Such a writer
can overwrite a newer value for any field it supplies, including a tagging
policy. If canonicalization must add a missing footer or retained link,
an unstamped metadata edit can still regenerate plain text. Close older
tabs and keep these clients out of competing edits. Booking a sponsor,
editing linked reusable blocks and agent drafting use separate write
paths without the editor’s confirmation. Preserve separate wording first.

Campaign images (CAMP-012): an authenticated same-origin POST `/api/campaign-assets` takes one JPEG, PNG, GIF or WebP file as the single `file` part of a `multipart/form-data` body. The type is read from the file's own header (the declared type and name are ignored) and a truncated file is refused; byte and pixel limits are `maxCampaignAssetBytes` and `maxCampaignAssetPixelsPerSide` in `seed.json`. The file is stored once in `ASSETS_BUCKET` under `campaign-assets/<sha256>` with a `campaign_assets` record that cannot be changed or deleted (contact erasure can still remove bytes that hold an erased contact's identifier; `/media/` then answers 410); a repeat upload answers 200 with the existing image, a new one 201, and both give its public `url`. GET/HEAD `/media/<sha256>` (also with the stored type's extension, `/media/<sha256>.png`) is a declared public path: no session or cookie, exact type, `nosniff`, immutable cache, and `mediaRequestsPerMinutePerAsset` per image (429 above it). It records nothing about requesters. In HTML mode the email editor's **Insert image** uploads through the same route. Approval verifies these images in D1 and R2 rather than fetching the deployment's own hostname. Every image fetch from an inbox is a Worker request and one D1 row write, which counts toward the Free plan's daily quotas.

Design import (DESIGN-004): in a draft's email editor, **Import 12ui design** takes a LayerDoc version 2 file and the PNG candidate it was converted from, both made with the owner's own `12ui` CLI (`12ui draft …`, then `12ui convert <candidate.png> --engine api --output layerdoc --model fast`). The browser crops the photos, uploads them through `/api/campaign-assets` and builds the body as an unsaved edit; saving, preview and approval are unchanged. Import itself uses no 12ui key and makes no request to 12ui; only the optional design generation below does, with its own declared external. On a local review copy the origin is `http:`: an imported email saves and previews with its styling and, on request, its own images, but approval and test sends refuse its `http:` images until the deployment has an HTTPS public base URL. See docs/first-newsletter.md.

Design generation (DESIGN-001 to DESIGN-003) is optional and off by default. To let operators press **Design with 12ui** in a draft's email editor, set both `DESIGN_PROVIDER_API_KEY` (the owner's own 12ui API key, a secret) and `DESIGN_PROVIDER_ORIGIN` (`https://12ui.com`); one without the other fails startup, and an origin that is not a bare HTTPS origin is refused. With both absent Mango constructs no design adapter and never contacts 12ui. On a hosted deployment set both as environment inputs when you run `deploy`: `deploy.json` declares them as optional secrets (`"optional": true`), which `deploy` uploads only when their inputs are set, on the first deploy or a later one, and keeps afterwards (Mango resolves `deploy.json` into `.rer/declarations/` for the deploy kit, with the optional secrets you set); `rer verify` checks the build without them. Setting them with `wrangler secret put` also works. On a copy running on your computer, add both lines to `.dev.vars` and restart dev; that copy may also name a loopback `http://127.0.0.1:<port>` origin for a stand-in service. A run spends from the owner's 12ui account (about $0.03 per candidate and $0.05 per layout at 12ui's list prices, free within its daily allowance) and writes `external_cost_facts` rows with provider `12ui`. Runs live in `design_jobs` and `design_candidates` (migration 0040; migration 0041 adds why and until when a run waits on 12ui) and in R2 under `design-jobs/<run>/`; they are exported like everything else. The queue command kinds are `design.draft` and `design.layout`, and the `* * * * *` cron fails runs past their 15-minute deadline. A 429 with `Retry-After` makes a run wait (the editor shows the time until Mango asks again); a 429 without one, a 402, a refused key or three failed passes fail it at once with Mango's reason, and every request to 12ui has a time limit, so a silent 12ui fails a run within minutes. Downloads from 12ui are read with a size limit and follow a redirect only on the configured origin, so the key never goes to another host. What is sent to 12ui and its sub-processors is declared in `seed.json → externals → design-provider` and CONTRACT.md.

### Sender verification

For the normal check use [Settings](#direct-provider-events-and-sender-checks). The optional receiver runner reads `deploy.json` vars **over** the shell environment. In this checkout it selects `sendgrid` even with `MAIL_PROVIDER=resend` exported, and its blank `MAIL_FROM` overrides a shell value. Use Settings for direct Resend. Do not run the receiver commands unless the effective provider, sender and credentials match the Worker. The [declared mail loop](#declared-mail-loop) cannot change this selection.

For a matching connection, configure both receiver secrets and allowlist the diagnostic recipient as in [Deploy Mango](#deploy-mango). After deployment, owner sign-in and sender setup, load the same private inputs from the repository root.

```sh
node --env-file=.rer/hosted.env scripts/sender-verification.mjs inspect
```

The runner takes the canonical HTTPS origin and owned D1 target from `.rer/deploy/$MANGO_DEPLOY_ENV.json`. It refuses a conflicting shell origin and reports missing or invalid inputs before remote requests. Local parsing cannot verify remote credentials.

`inspect` checks authority without sending diagnostic mail. In the same command, replace `inspect` with `prepare` to authorize the diagnostic body shown in `scripts/sender-verification-entry.ts`. Use its returned ID with `send <id>` and `observe <id>`, then inspect again before approval. The URL is stored as a Worker secret and never emitted in configuration or client assets. The protected runner's evidence requirements are documented in `src/core/features/sender-verification/README.md`. SendGrid uses single-attempt handoff with operator-reviewed uncertainty.

## Public signup protection

Signup iframe access uses the persisted exact-origin allowlist in signup settings. The list starts empty, so other origins cannot embed signup until an operator explicitly allows them. Same-origin signup remains available.

Optional Turnstile requires public variable `TURNSTILE_SITE_KEY` and secret `TURNSTILE_SECRET_KEY` together. Configure the widget for the hostname of `MANGO_PUBLIC_BASE_URL`. The challenge script loads only after a trusted keyboard or pointer interaction with the signup form. Verification sends the challenge token and visitor IP to Cloudflare. The form uses action `newsletter-signup`; Siteverify must affirm both action and hostname within five seconds, or signup rejects before storage. Without either key the form has no challenge. With only one key startup fails.

All installations require a complete saved sender identity before capture. Signup uses the trusted `CF-Connecting-IP` header, rejects invalid addresses and groups IPv6 by /64 (including equivalent spellings), with IPv4-mapped addresses sharing IPv4 allowances. Check current signup limits in Settings or with `mango.forms.report` and `forms:read`. Network and global allowances persist across restarts. Each destination has three confirmation reservations per UTC day. Failed or duplicate concurrent reservations may consume capacity; restart cannot reset it. Confirmation GET/HEAD only render the affirmative POST form. Public signup never mails or changes a subscribed, opted-out, suppressed or erased opted-out destination. Explicit reconsent requires a separately recorded authorized ledger flow.

## Local state and credential recovery

Durable local D1/R2 state is `.wrangler/state`; private `.dev.vars` records local format 2 with `OWNER_EMAIL`, `AUTH_ORIGIN`, `SESSION_SECRET`, `SETUP_TOKEN`, `CONTACT_HASH_SALT` and `MANGO_LOCAL_HASH_AUTHORITY=contact-salt-v1`. CLI state is `.rer/local`; installer work is `.seed/installer`. Keep the exact database/assets and matching settings together in private backup; credentials are 0600. Stop every local writer before recovery, build, transfer or reset.

An ambiguous database at `src/core/app/client/.wrangler/state` is refused without modification. If canonical state is absent, make `.wrangler` and explicitly move the verified matching database there. If both exist, preserve both and identify the matching backup before choosing; never combine or discard them by name.

`pnpm run auth:rotate -- --force --owner-email EMAIL --port PORT` is explicit credential recovery, separate from setup. It preserves verified contact authority while rotating login/setup credentials, invalidates prior sessions, and requires a fresh native browser sign-in. Setup never converts unknown settings or guesses authority. For unversioned settings proven to use the session key for contact hashes, add `--legacy-session-authority`; for settings proven to use the independent salt, add `--legacy-contact-authority`. These mutually exclusive options require `--force`. Preserve the original backup. If the effective key is uncertain, restore a known matching backup; hashes cannot reconstruct it. Missing/unknown authority fails closed; adding a version marker is not recovery.

## Input inventory and operations checks

`.env.example` lists every setup/deploy input, with values deliberately empty. Set real deployment values in your protected runner. `rer doctor` prints JSON on stdout, plain guidance on stderr, and reports missing/invalid inputs. Missing inputs are expected on a fresh checkout. Read this guide and populate the inputs below, build without credentials, then use `rer deploy --environment production` when authorized. `rer describe --json` describes commands; OPERATIONS.json inventories production inputs and declared loops. A passing local-input check does not verify credentials, deployed resources, DNS or delivery.

Cloudflare deployment inputs: obtain `CLOUDFLARE_ACCOUNT_ID` from your target account and an appropriately scoped `CLOUDFLARE_API_TOKEN` from its token settings. Choose `MANGO_DEPLOY_ENV` for the intended installation. Only deploy changes hosted resources.

Free and Assisted runtime and mail inputs: generate independent `SESSION_SECRET`, `SETUP_TOKEN` and `CONTACT_HASH_SALT` (at least 32 random bytes for the first two); set `OWNER_EMAIL` to the owner address. Allowed link hosts default to the app’s assigned host; edit them in Mango Settings or optionally initialize them with `MANGO_ALLOWED_LINK_HOSTS`. Choose [one mail connection](#where-mail-settings-go) in the private deployment file. Extra test destinations are optional. Deployment and sender verification derive the public HTTPS origin from the selected deployment. Set `MAIL_PHYSICAL_ADDRESS` to the business postal address (required; deploy asks for it before building). `MAIL_SENDER_NAME` and `MAIL_REPLY_TO` are optional: the sender identity otherwise starts from the company name and the owner email, and Settings changes any of them. If hosted sign-in mail fails, check these mail inputs and the provider sender verification, then request a new link after correcting them. Captured-mail pages are unavailable both locally and on deployments.

Commerce, SMS, AI and design generation remain optional: configure every key in the corresponding `optionalModules` group together, or leave that group empty. The mailbox receipt URL/recipient and Turnstile site/secret keys are optional pairs; each pair must be configured together. The receipt connector is optional sender evidence beside the operator’s own emailed inbox confirmation; it does not supply transactional sign-in authority. Input source descriptions name locations, never credential values.

## Test artifacts

`MANGO_TEST_WORK_DIR` is a test-only absolute path to a work directory outside the checkout. Set it before verification, captures and checks of nested source or release clones; without it, the harness uses the checkout's parent. Playwright and native captures write under its `evidence/` directory, separated by checkout identity and suite. Capture-directory overrides must stay inside that evidence directory. Runtime copies, private logs and temporary databases stay under its `tmp/`; fresh-copy journeys inherit the same root. Set `TMPDIR` to that `tmp/` directory for Node and tool-created temporary files. Keep evidence until reviewed; runtime cleanup removes disposable checkouts and database state. Browser traces are disabled because they can record native session cookies and sign-in links. Authentication assertions compare counts or booleans so failure diagnostics do not print mail bodies or credentials.

## Declared mail loop

Base’s local inspector checks the fixed `transactional-mail` loop in `OPERATIONS.json`. It neither configures the Worker nor sends mail. A different `MAIL_PROVIDER` gives `mail-provider-mismatch`.

- **SendGrid** is declared already. For inspection use `MAIL_PROVIDER=sendgrid` and expose the same provider credential privately as `SENDGRID_API_KEY`.
- **Resend** needs two edits in your firm’s copy of `OPERATIONS.json`. Set the `transactional-mail` loop’s `provider` to `resend` and rename `SENDGRID_API_KEY` to `RESEND_API_KEY` under `environmentSources`, keeping the description. Stage the file, run `pnpm run source:lock` and `pnpm run source:check`, then commit it with `sources.lock.json`. For inspection use `MAIL_PROVIDER=resend` and expose the same `MAIL_PROVIDER_API_KEY` privately as `RESEND_API_KEY`.

These extra key names are for inspection only. Keep values out of source. Local browser admission needs no hosted mail key.

Shopify source observations and sync receipts are retained until explicit erasure or owner-directed data management; scheduled maintenance does not expire them automatically. They are history, not independent consent or delivery authority.

## Complete data export and restore

After an upgrade run `rer build`; with dev stopped, `rer export --output exports/mango.jsonl` creates a new private archive. It contains every product D1 table and original R2 asset with metadata: contacts, consent, surviving opt-outs, source records, campaigns/revisions, approvals, outcomes, settings, audit and import history. Attribution profiles carry no login authority. Auth sessions/tokens, owner-claim admission, outbox, transfer bookkeeping, secrets/provider credentials and queue transport envelopes and installation-local scheduler observations are excluded. Remote CLI targets are unsupported and fail visibly.

Back up matching private settings separately, including contact and signing authority. The archive binds restoration to their fingerprint and cannot recover them. Follow [Back up and restore](#back-up-and-restore) first. Copy only the latest post-erasure archive and matching private settings into a new empty local destination with no writer running, then run `rer import --input exports/mango.jsonl --yes`. The shared CLI locks state, applies migrations and validates/stages data before atomic restoration; wrong schema, integrity, key fingerprint or nonempty destinations are refused. Re-export to a new filename and compare content before ordinary setup and fresh sign-in. Reconfigure provider inputs separately; never rotate authority during restore.

The authenticated transfer API enforces maintenance: product reads/writes and scheduled work stop, queue jobs retry, and only health/auth/transfer remain available. Erasure retires current snapshots and advances a source-wide epoch floor without retaining per-row hashes. Every older archive is refused against a known local floor or supplied current matching authority, even if it contains no erased row. Upgrade 0044 raises all known source floors, removes legacy journals and transfer metadata, and queues dynamic copies and unfinished transfer objects for idempotent retirement before application or native transfer work. Nonempty legacy journals are refused before staging. Native CLI restore enforces locally known floors; supplying current authority on a fresh destination uses the authenticated HTTP restore API. A cold offline destination cannot infer future erasure from an old archive alone. Never substitute an older archive or add `--journal`. If the latest backup is missing or unusable, stay isolated and get help. Offline backups remain subject to owner retention/privacy policy.

`rer reset --non-interactive` prints the local removal inventory and refuses deletion. Review it, then use `reset --yes` for explicit destruction of local data, owners, settings, outbox and command/installer state. It refuses active operations, preserves source/dependencies, exports and deploy receipts, and permits fresh empty setup. Export first if retaining data.

## Managed delivery and editor

`scripts/delivery/base/packaging.json` selects `rer-setup.json`. The maintained producer generates rer-project.json and its managed workflow. After `rer build`, `pnpm run artifact:delivery` emits actual Worker modules/assets and migrations under ignored delivery-artifact without provider calls.

Signed `/auth/owner-claim` admission binds trusted issuer/key, management origin, installation, configured app origin and owner email. Ordinary Base auth owns the one-time transaction and native session. Existing claimed installations cannot create another first owner. Only an active native owner receives an editor grant for the exact management origin/installation; anonymous visitors receive no widget. Logout, session loss or expiry revokes it. Route leaves apply compiled visual edits after hydration.

Managed delivery uses the pinned trusted workflow's project build profile. Hosted admission and publication require separate authorization and verification; local verification is not hosted acceptance. Migrations 0028–0030 contain owner-claim and import staging/custody schemas. Apply in filename order with matching D1/R2/settings backups; preserve custody tables while imports are active. Keep matching source and data together for isolated restore drills. For a hosted Worker return, follow [Hosted Worker recovery](#hosted-worker-recovery).

## Verification cost and release evidence

See [VERIFYING.md](VERIFYING.md) for routine verification, sharded push checks and timing artifacts. `rer release` runs the committed routine `verify` in a clean frozen-install clone. There is no separate release capacity profile. Slow fresh-install and README clone journeys run on release tags and nightly; passing local checks alone do not prove the push wall or hosted operation.



### Optional open estimates

Open tracking is off by default. In Insights, an authenticated operator can enable **Privacy-sensitive open estimates**. This installation-wide setting persists in D1 and affects future marketing email preparation. A change is blocked while an approved email campaign has unsent work; finish or cancel that work before changing the setting, so approval cannot acquire tracking afterwards. Mango adds its own signed first-party pixel; provider open tracking remains disabled. Disabling stops recording from every existing pixel; re-enabling never reactivates old pixels. Counts represent recipient-step image-load estimates, may include proxies and automation, and never establish reads or affect delivery, clicks, conversions, confidence, attribution or deliverability. Private tokens and facts are retained until contact erasure removes them. Tokens stop accepting requests after 30 days.

### Scheduled dispatch

Production declares Cron every minute in `deploy.json` and `deploy/wrangler.template.toml`. Approval persists future steps; Cron discovers due work before optional source synchronization and reconciliation and enqueues native Queue commands. Due-now approval also enqueues immediately. Recipient leases and durable step identities prevent duplicate dispatch; a command cannot start before its stored resolved UTC instant. Scheduler readiness becomes overdue after three missed minute slots.

The local go-live proof uses an independent wall-clock driver reading the deployment's cron declaration because its Vite fixture does not initiate Cron callbacks. It exercises the production scheduled export, native D1 and Queue, substituting only provider network edges. This proves local scheduling behavior; hosted Cron activation and Cloudflare latency require separate evidence.

Managed Configure reads `rer-setup.json` and `management/integration/deployment-spec.json` from this repository. Managed transactional mail needs no SendGrid or Resend account or provider API key: Run Edit Run supplies `MAIL_PROVIDER=rer`, `MAIL_FROM`, `MAIL_RELAY_URL` and a private `MAIL_API_KEY`. For newsletters choose [Business relay mail](#newsletters-through-run-edit-run) or, with `MAIL_PROVIDER=rer`, a [separate newsletter provider](#where-mail-settings-go). Free and Assisted hosting use one direct connection. Optional module secrets stay optional. Local setup uses `scripts/installer/local-setup.json` and native browser admission without a captured-mail page. Hosted activation awaits corresponding platform support and exact-revision provider proof. After changing deployment resources, migrations, defaults or hosted setup, run `rer build` then `pnpm integration:sync`; CI checks the published spec against the same Base reader used by artifact production.
