# Mango: agent instructions

Mango is a Run Edit Run seed at just-every/run-mango with the run site run-mango.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).
List new Markdown in `docs/site.json` as a page or GitHub-only file.

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## About Mango

## Work on Mango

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
and confirmation mail use the RER relay. Newsletters need a separate
owner-authorized sending connection. Use delivered mail for hosted owner
sign-in and keep credentials and private contact data out of source and logs.

Keep `agent-surface.json` aligned with the scope and effect of the native
operation. The setup-status tool reads only readiness. The owner reviews
the Business policy and audit trail at `/agents`.

Run `pnpm run typecheck`, the affected journeys, and the source lock check.
Keep tests within `test-budget.json`. Read `VERIFYING.md` for the CI profiles.
Keep migrations additive and rehearse them with restored data. Treat local
and dry-run checks as evidence for their environments.

Lander-Regenerate: node src/base/contract-docs.mjs write
