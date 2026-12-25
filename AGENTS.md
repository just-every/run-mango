# Mango: agent instructions

Mango is a Run Edit Run seed at just-every/run-mango with the run site run-mango.com.
Run commands from the seed root with Node 22 or later. In a package-pinned
seed, `rer VERB` means `npx -y --cache .rer-home/npm @runeditrun/rer@PIN VERB`,
where `PIN` is the exact `@runeditrun/rer` version in `package.json`.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Start from a fresh checkout of the chosen public release. Read `rer-setup.json`
and the seed's notes below. Fill in the declared answers from approved company
records, including the owner's mailbox, and use the seed's defaults where
appropriate. Keep the JSON answers file outside the checkout with mode 0600.
Let rer generate fields the manifest marks as generated.

```sh
rer install
rer setup --answers PATH --non-interactive
rer dev
```

Check the local owner session using `RER_OPEN` and complete the seed's
first-run setup and initial content from the approved answers. Share
`RER_READY` and the verified handover steps with the owner. Share `RER_OPEN`
only privately with the owner. Keep private answers, credentials and links
out of Git and logs. Check source changes from setup for approved public
branding and content. Obtain owner approval before connecting live accounts,
granting agent access, sending real messages, incurring charges or deploying.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the tests
your change touches and `rer build`. Exercise the affected journeys. CI runs
`rer verify`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

Every private route and server function checks the native session and role
itself; a route guard is not enough. A lookup by a request-derived name uses
`Object.hasOwn`. Deploy secrets and mail settings go in a private mode-0600
`--env-file`, never in deploy.json or on a command line.

## Take an update

Read the target tag's release notes (RELEASE.json and CHANGELOG.md in a
published seed) and confirm its provenance. Record the current
commit, back up the installation and rehearse restore as described below.
Commit the owner's source changes before creating a separate update worktree.
Replace `vX.Y.Z` with the exact seed release tag:

```sh
git worktree add -b review-update ../seed-update HEAD
cd ../seed-update
git fetch https://github.com/just-every/run-mango.git refs/tags/vX.Y.Z
git merge-base HEAD FETCH_HEAD && git merge FETCH_HEAD
```

Merge when the release and checkout share Git history. For a managed copy
with separate history, use its documented updater, or review the diff between
the previous and target release and apply it on the candidate. Preserve owner
changes, settings and applied migration files. Rehearse a schema change by
restoring at the old revision first, then switching to the candidate in that
disposable checkout. Run the candidate's `rer install` and `rer setup` with
the same local owner and origin to apply pending migrations. Check the
restored data, sign-in, owner requirements and affected journeys. Stop the app,
refresh the edition source lock if present, then run `rer verify`. Keep the
pre-update source and tested backup together for isolated drills.

Once the owner approves the cutover, stop the app and take a fresh backup.
For a local install, return to the original checkout and run
`git merge --ff-only review-update`, then repeat the tested install, setup
and sign-in checks there. If the owner branch has changed, reconcile the
candidate and rehearse again. For hosted cutover, follow the seed's
deployment procedure with the approved environment and credentials.

A seed release may already carry its new rer pin. For a separate pin move
with recorded agent-door copies, use a public Base checkout. From the seed
root, run:

```sh
git clone https://github.com/runeditrun/base.git ../base
node ../base/foundation/pin-move.mjs --to VERSION
```

Use the target rer version for `VERSION`. Review the reported edition
migrations and pass `--edition-migration ID` for the ones the owner approves.
Run the seed's door tests. For an edition with a source lock, stage the
reviewed source changes and run `rer run source:lock` if declared, or use
the seed's documented lock command. Run its source check after locking.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Use the product’s signed-in move-in flow to review and reconcile
incoming records.
List new Markdown in `docs/site.json` as a page or GitHub-only file.

## Back up and restore

Stop running dev and preview servers before taking a local backup.

```sh
rer export --output exports/before-change.rer
```

Keep the archive private, encrypted and separate from the installation.
Record its checksum, source revision and rer pin. Restore only the latest
backup by itself, made after all erasures. Never use an older archive with
`--journal`, even if accepted. For a restore drill, make
a separate empty checkout at the recorded revision. Use local-only setup
answers for the drill. Stage a mode-0600 copy of the archive under its
`exports/` and run:

```sh
rer install
rer import --input exports/before-change.rer --yes
rer setup --answers PATH --non-interactive
rer dev
```

Check records, attachments and owner access. Sessions and credentials stay
outside the archive. Before a real cutover, confirm how staff will receive
fresh invites and which provider connections and agent grants require
renewed approval. Keep private settings separately. Keep the live installation
intact during the drill.

Plain `rer export` backs up the local copy. For a hosted install, use the
seed's documented hosted backup and restore for the correct environment.
Run `rer describe` to inspect the seed's capabilities. Some seeds support
`rer export --target remote` through their adapter.
Verify coverage of databases, files and other durable data before relying
on a hosted backup. A database-only dump leaves object storage behind.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Mango

To back up, restore, update or mend an installation, follow
[Keep Mango running](OPERATIONS.md#keep-mango-running). It gives the steps in
order and replaces the general ones above. Restore only the latest backup
by itself after confirming it includes all erasures. Never add `--journal`.
If the latest backup is missing, bad or uncertain, stay isolated and ask
the maintainer for help. Roll back code on the same current stores.

For hosted upgrades and every hosted mutation, retry or restore, follow
[Hosted Worker recovery](OPERATIONS.md#hosted-worker-recovery) first.
Use the qualified released `rer` launcher first on the actual job PATH.
Do not invoke the checkout pin directly for these operations.

Mango is one newsletter workspace with native owner and operator roles. Read
`CONTRACT.md`, `BASELINE.md` and `OPERATIONS.md` before changing behavior.
Keep stable clause IDs and record deliberate changes in `RELEASE.json`.

Give `rer setup --answers` a private `company` object with its approved name,
contact email and postal address. Optional `listName`, `senderName` and
`replyToEmail` start the newsletter signup page at `/subscribe`. Preserve
`src/branding.json` and `src/first-run.json` across updates. Saved sender
settings and the configured From address retain authority. For hosted deploy,
supply the approved postal address as the top-level `MAIL_PHYSICAL_ADDRESS`
setup answer or in the private deploy environment file. Read
[Adapt Mango to a business](ADAPTING.md) for source customizations.

Keep native sessions and role checks inside private server functions.
Preserve recipient consent and suppressions across import, approval and
dispatch. Sending requires an approved saved revision and a verified sender.
Use an owned mode-0600 environment file for mail settings. Managed sign-in
and confirmation mail use the RER relay. With a Business tool’s mail key,
[newsletters use it too](OPERATIONS.md#newsletters-through-run-edit-run) once
the owner turns on mail to customers and prospects. Ask for that once, when
`owner_request.ask_now` is true. Otherwise newsletters need a separate
owner-authorized sending connection. Use delivered mail for hosted owner
sign-in and keep credentials and private contact data out of source and logs.

Keep `agent-surface.json` aligned with the scope and effect of the native
operation. The newsletter tools use the desk's native services. Reports
return counts, drafting has no delivery authority, and review runs the
approval checks. For [managed newsletter segments](docs/newsletter-segments.md),
use `mango.segments.preview` and `mango.segments.manage` with `segments:read`
and `segments:write`. Keep `campaigns:write` and `campaigns:read` for the draft
and review. Pass the inspected segment revision when copying its rules.
For [another agent’s segment](docs/newsletter-segments.md#hand-one-segment-to-another-agent),
give the sponsor your proposal preview decision ID. Use the owner’s
`handover_id` with the same consent and `segments:read` on preview, edit and
draft. Never assume a matching sponsor transfers access.
Commit separately with `mango.issues.schedule`
and `campaigns:send` for ordinary email. For saved subject tests or
retrospective review use [explicit delegation](docs/agents.md#delegate-a-subject-test-or-allow-retrospective-review)
and the separate `mango.issues.delegate` tool with `campaigns:delegate`.
Copy the current delegation ID and exact review fields. Check the report
for the review state, held work and the frozen winner before acting.
For a known subscriber use [the paired reference handoff](docs/agents.md#check-one-known-subscriber)
and `mango.subscribers.preference` with explicit `preferences:read`.
Keep both references private. Never infer permission from the answer.
When a reader asks to stop getting email, use
[`mango.subscribers.unsubscribe`](docs/agents.md#take-a-reader-off-the-list)
with `preferences:write`. It works one way and is safe to repeat.
For a reader’s other wishes (never write again, sign up, a new address,
topics or a pause, a missing issue) follow
[Answer a reader who writes](docs/agents.md#answer-a-reader-who-writes) with
`subscribers:read` and `subscribers:write`. Only
[`mango.subscribers.left`](docs/agents.md#keep-another-tool-in-step) answers
with addresses, of people who left. Use them only to stop mail elsewhere.
For [one signup confirmation](docs/agents.md#trace-one-signup-confirmation)
from a known single-use form view, use `mango.subscribers.trace` with
explicit `confirmations:trace`, the original `formReceipt` and embedded flag.
For an owner-selected capture use `mango.subscribers.confirmation`, explicit
`confirmations:read` and a separate owner-issued confirmation pair.
Keep selectors private. Report unknown on ambiguity or missing evidence.
Never retry mail from either read.
For a [newsletter signup page](docs/agents.md#open-a-newsletter-signup-page),
use `mango.forms.draft`, `mango.forms.review` and `mango.forms.publish`.
Verify the returned URL anonymously. Use `mango.forms.measure` for confirmed
signups by form and `mango.forms.unpublish` to retire that publication.
Use `mango.forms.report` with `forms:read` for signup counts and
`mango.issues.eligibility` with `reports:eligibility` for first checks.
For [competing newsletters](docs/agents.md#compare-competing-newsletters),
use `mango.issues.compare` with separate `reports:comparison` and exact
revision pairs. Check coverage and never infer overlap or resend safety.
Use `mango.issues.cancel` with `campaigns:cancel` for your own schedule.
Check the exact revision and reconcile handoffs before a correction.
For a [held newsletter and welcome review](docs/agents.md#review-a-held-newsletter-alongside-welcome-mail)
use the separate `mango.subscribers.welcome` read with `welcome:read` and
the owner’s `welcome_ref` and one original reader position. Reuse the
delegation for later checks. Never join the results or infer permission.
For a [welcome series](docs/agents.md#manage-a-welcome-series), use
`mango.flows.draft`, `preview`, `activate`, `report` and `pause` under the
separate flow scopes and owner limits. Check the exact version, tracking
and maximum cost. Retire and reconcile before replacing the series.
Apply company policy and the native approval and dispatch gates. The owner
reviews the Business policy and audit trail at `/agents`. Request scoped access
through `rer business call app.access` with the paired installation and needed
scopes, such as `reports:read`, `campaigns:write` and `campaigns:read`. Hold the short-lived credential in memory and
use the returned MCP resource. Follow the [paired Business door](https://github.com/runeditrun/agent-harness/blob/d988a618fe3654f82ce77114d139969b72731bf5/skills/operate/SKILL.md#the-door)
and [scheduled work guidance](https://github.com/runeditrun/agent-harness/blob/d988a618fe3654f82ce77114d139969b72731bf5/skills/manage-on-schedule/SKILL.md#scheduled-authority).

Run `pnpm run typecheck`, the affected journeys, and the source lock check.
Keep tests within `test-budget.json`. Read `VERIFYING.md` for the CI profiles.
Keep migrations additive and rehearse them with restored data. Treat local
and dry-run checks as evidence for their environments.

Lander-Regenerate: node src/base/contract-docs.mjs write
