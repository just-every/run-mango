# Verification profiles

`rer verify` runs routine acceptance: command/source checks,
typecheck, production build and public API/browser journeys. It covers native
operator authority, sender and approval checks, consent and suppression,
imports, erasure, delivery uncertainty, signed provider facts and local
export/restore. `pnpm test` runs routine tests without repeating static checks
and the build. Install Chromium once with `pnpm exec playwright install chromium`
before browser checks.

Branch pushes start routine Verify. It builds once, checks the built output and hydration,
and shares that production build with eleven jobs of whole public-door journeys, including
the retained safety and phone journeys.
`scripts/verification/plan.mjs` declares the file selections for each job; files
run with bounded workers against separate installations. Shared mutable browser
state stays within its journey, and each job retains its own database, caches
and temporary checkouts. Frozen fresh-install and production secret-scan journeys
run on release tags and nightly, outside the ordinary push wall. The target is
ten minutes or less; a measured green workflow establishes the actual wall.

The coordinator supports selecting a stage and, for shardable browser stages,
a Playwright shard. A full local invocation still covers the routine stages
sequentially or with the bounded overlap appropriate to that machine; its total
is separate from the parallel CI wall. CPU availability does not measure host
load. Run only affected checks while editing; CI is the complete wall. Heavy
local work requires one-minute host load at or below 36 and `nice -n 15`.

Each run prints its external evidence directory with `timings.json`,
`timings.md`, per-stage logs and declaring-file test timings. Stage times include
startup and teardown; attempts are summed per file and parallel files overlap.
Required missing timings fail verification. Stages record exit code, signal or
unstarted status. Failure or cancellation stops owned children and retains
redacted diagnostics. Output failure cannot produce a passing result.

To measure the full public command, including rer initialization and cleanup:

```sh
node scripts/verification/time-command.mjs -- rer verify
```

The timer records the launch-to-close boundary in `public-command.json` and
includes it in `timings.json` and `timings.md`. Without it, totals cover the
coordinator only. Remote runners may attach their actual outer receipt using
`node scripts/verification/attach-public-timing.mjs REPORT_DIRECTORY RECEIPT.json`.
The receipt must enclose the coordinator and cannot turn failure into a pass.
Keep timings and screenshots outside the product checkout under the isolated
evidence root described in [OPERATIONS.md](OPERATIONS.md#test-artifacts).

The `rer release` producer runs the committed routine `verify` script in its
clean frozen-install clone. No separate release-capacity script or capacity
workload is part of its receipt. Existing import limits are unchanged; prior
capacity measurements retain their named revision and scope and are not fresh
release evidence. Tag/nightly installer checks remain separate from capacity
claims.

Keep a small set of whole user and business flows through HTTP routes, native
commands and the browser. The six-role authorization, consent/suppression,
migration custody, erasure, delivery evidence and native restore flows retain
their behaviour assertions. One phone smoke uses a 390-pixel viewport; other
browser journeys use 1440 pixels. `test-budget.json` records the 200-case cap
and the last measured count. `node scripts/verification/test-budget.mjs` lists
the routine, nightly and Fernleaf Playwright cases and discovers and runs the Node tests
under `operations/` that match `*.test.mjs`.
The static verification stage enforces the cap. Prove changed public flows and
fold useful behaviour into a surviving journey before deleting duplicate
coverage. Do not add copy, version, hash, file-list or presentation-threshold
pins.

Native startup waits for the CLI's complete `RER_READY` line after health checks
and stops owned processes on exit, error or cancellation. Authentication uses
native browser admission through the private `RER_OPEN` development entry,
which carries a dev key rather than an emailed one-use link. Captured-mail
pages and printed email sign-in links are not verification entry points. Provider HTTP and DNS may be substituted only at the
test network edge. A local pass establishes these local journeys, not live
provider acceptance, hosted restore, deployment or release-tag completion.

## Newsletter scheduling and Worker return

Build the reporting baseline (draft receipts and unchanged migration 0123)
in a separate worktree with its pinned toolchain. Keep its `dist` directory.
Build the scheduling candidate in this checkout. From here, run the focused
production Worker journeys and the two-build drill with the pinned pnpm.

```sh
pnpm run test:campaign-results agent-control.journeys.ts agent-schedule.journeys.ts agent-dispatch.journeys.ts cohort.journeys.ts eligibility.journeys.ts
MANGO_REPORTING_DIST=/absolute/path/to/reporting/dist pnpm exec playwright test --config tests/campaign-results/downgrade.config.js
pnpm exec node node_modules/@runeditrun/rer/cli/agent-door.mjs
```

The drill intentionally leaves one unsent row on an isolated synthetic
installation to prove the older Worker refuses it. It switches the built
modules on the same local D1 and queues, checks the owner’s evidence and
returns to the candidate after cancellation. No hosted Worker is involved.
For an actual return, first [cancel and reconcile agent work](OPERATIONS.md#returning-to-the-reporting-worker-after-agent-scheduling).

## Older agent approvals and reviews

Local Worker proof recorded 2026-12-20 10:19:02 UTC (`date -u`). The
unreleased range since `v0.5.24` includes scheduling (`33f61af6`), scoped
evidence and cancellation (`62765fcf`), and retry settlement (`bb0790d8`).
This queue change starts at `bb0790d8faeb57147cacc04ff92538f5bfa01081`.
It keeps those dispatch gates, cancellation counts and separate send scope.

The recorded agent door moves from `95f0b7ac84f91a45dacc883f738802c5ac16696c`
to `270c0a32603162ce6a0ac1c945230a0d3fe2e419`. Keep Base #965’s queue,
approvals, reviews and pages together with #964’s transport, principal and
pipeline. Mango retains its wire adaptation and native owner checks.
The rer CLI stays at 0.2.223. The refresh flagged Wrangler’s existing
`^4.129.1` range against Base’s exact 4.129.1 for network conformance.
The frozen install resolves 4.129.1. No dependency, grant, policy or
schema update is required.

With the repository’s pinned tools, run `pnpm run build` then
`node --test operations/agent-queues.test.mjs`. The test loads the built
Worker on local Miniflare with mail off and checks for zero outbound calls.
Signed synthetic owner and Business requests create unsent draft work.
Only the 400 newer entries for other people in each queue are inserted
directly. The journey interleaves both Older links, checks both resets,
follows the API links across empty pages and checks the exact visible IDs
through a restart and a new arrival. It also checks stale evidence,
changed policy, Business Stop and separate discovery scopes.

On one retained local D1 with one older item per queue, the previous
dashboard offered neither Older link. Approvals stopped at an empty array.
Reviews already returned 0, 0, 1 visible entries across three API requests.
The refreshed Worker returned 0, 0, 1 for both lists, executed the exact
approval once and recorded the review. A draft-only credential ceased to
list scheduling. The owner could still read sponsored approvals after
Stop, but could no longer act through the Business role.

To undo this change, stop writers and return the built Worker, complete
door copy, copy record and source lock together to `bb0790d8`. Retain D1
and the matching installation settings. Start at `/agents` without cursors.
The older discovery limits and broader tool listings return. In the local
drill both decisions and all 802 queue rows survived the return and
reapplication. Replaying the approval created no second draft. Returning
code cannot reverse a decision or cancel a schedule. For a downgrade
past scheduling, follow [the separate cancellation and reconciliation procedure](OPERATIONS.md#returning-to-the-reporting-worker-after-agent-scheduling).
This drill covers local draft decisions only. It makes no hosted or
delivery claim.
