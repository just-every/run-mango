# Verification profiles

`rer verify` runs routine acceptance: command/source checks,
typecheck, production build and public API/browser journeys. It covers native
operator authority, sender and approval checks, consent and suppression,
imports, erasure, delivery uncertainty, signed provider facts and local
export/restore. `pnpm test` runs routine tests without repeating static checks
and the build. Install Chromium once with `pnpm exec playwright install chromium`
before browser checks.

Branch pushes start routine Verify. It builds once, checks the built output and hydration,
and shares that production build with twelve jobs of whole public-door journeys, including
the retained safety and phone journeys.
`scripts/verification/plan.mjs` declares the file selections for each job.
The `portability` job runs `tests/portability.spec.ts` in parallel with
`identity-data`, where the `main` tests finish before `local-start` runs
both tests in `editor.journey.ts`.

Files run with bounded workers against separate installations. Shared mutable
browser state stays within its journey, and each job retains its own database, caches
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
The static verification stage warns when the suite is over the cap and says by
how many. That alone does not stop a release, but a failed operations test does.
Prove changed public flows and fold useful behaviour into a surviving journey before deleting duplicate
coverage. Do not add copy, version, hash, file-list or presentation-threshold
pins.

Native startup waits for the CLI's complete `RER_READY` line after health checks
and stops owned processes on exit, error or cancellation. Authentication uses
native browser admission through the private `RER_OPEN` development entry,
which carries a dev key rather than an emailed one-use link. Captured-mail
pages and printed email sign-in links are not verification entry points. Provider HTTP and DNS may be substituted only at the
test network edge. A local pass establishes these local journeys, not live
provider acceptance, hosted restore, deployment or release-tag completion.

## Review a newsletter before choosing a send time

Start at **Campaigns** in a fresh 390-pixel browser. Find **Fir workshop offer**,
check who qualifies now and what changed since the last check, then compare
the greeting for someone with no name in the saved email and plain text.
Leave the draft unsent.

[The draft audience journey](tests/campaign-authoring/draft-audience-journey.ts)
uses invented, subscribed addresses at `fir.example.test`. Include addresses
containing `@fir.example.test` so the rule still matches people who opt out.

| Change | What to check |
| --- | --- |
| Save Bea, an unnamed reader and Perry in scope, without a step. | Three candidates and three eligible. One uses fallback text. There are no planned messages. |
| Opt Perry out. Reimport Perry with June twice, changing the case of her address. | Four candidates and three eligible on return. One email unsubscribe. The last check still shows the original three candidates. |
| Import Luc while Review stays open. Refresh the audience and checks. | Five candidates, four eligible, the same unsubscribe and one fallback. No change to the saved revision or its timestamp. |
| Try to insert a block while the two greetings still differ. | The current save time is valid, but the insert gets 409 `separate_plain_text`. Both greetings and the save time stay intact. |
| Compare separate plain text, cancel a save and put its greeting in the body. | The unnamed reader first sees “guest” in HTML and “neighbour” in plain text. After saving and reopening both say “neighbour”. |
| Match only Perry, then try an exclusion using missing cart data. | Zero eligible for Perry. No counts for unknown cart evidence. Removing the exclusion restores the count for the whole domain. |

The same journey ages the order source while a personalized draft is open.
Check that a one-byte excess is refused, the working copy stays in the
editor and the saved draft stays unchanged. Remove one byte, save and
reopen at the limit. The external Playwright evidence directory holds
390-pixel views of the size meter, counts, separate greetings and missing
source.

To run just the audience step of the campaign authoring journey, use the
following from the seed root with Chromium installed. `CHROMIUM_EXECUTABLE`
can select a local Chromium binary. Keep the scratch directory outside the
checkout and remove it after inspecting the result.

```sh
work=$(mktemp -d "$HOME/mango-audience.XXXXXXXX")
export MANGO_TEST_WORK_DIR="$work"
ln -s "$PWD/node_modules" "$work/node_modules"
printf '%s\n' '{"type":"module"}' > "$work/package.json"
cat > "$work/audience.spec.ts" <<EOF
import { test } from '@playwright/test';
import { audienceExclusionsJourney } from '$PWD/tests/campaign-authoring/audience-exclusions-journey';
test('review the saved audience', async ({page}, info) => audienceExclusionsJourney(page, info));
EOF
cat > "$work/playwright.config.mjs" <<'EOF'
export default {
  timeout: 600000, workers: 1, testMatch: 'audience.spec.ts',
  outputDir: process.env.MANGO_TEST_WORK_DIR + '/evidence/phone',
  use: {viewport: {width: 1440, height: 1000}, actionTimeout: 15000,
    launchOptions: {executablePath: process.env.CHROMIUM_EXECUTABLE}},
};
EOF
nice -n 15 pnpm exec playwright test --config "$work/playwright.config.mjs"
```

For a manual check of a source changing during a count, use the local
authoring fixture's four exclusion contacts and recorded order. Import 125
more subscribed contacts named `synthetic-mango-20-subscriber-0` through
`synthetic-mango-20-subscriber-124`. Match names containing
`synthetic-mango-20` and exclude orders over 90. Expect 129 candidates and
127 eligible, with one order exclusion and one unsubscribe. In the same
test worker, run the fixture's 25-hour order sync timestamp change alongside
the real checks request, after about 20 successive D1 reads of that timestamp.
Timing varies. A blocked `audience.recheck` confirms the source changed
between reads. Both estimates must withhold counts and show a source blocker.
Record a fresh order again and choose **Recheck sources** to recover 127
eligible readers without changing the newsletter.

For a retained-data check, close the browser and stop the local server.
Use the same current state directory with the prior code, then with the
candidate again. Read without saving on the prior code. Compare the latest
saved wording, timestamp, contact statuses, draft saves and migration ledger
at each stop. An older build may hide an untimed estimate. Never restore
an earlier copy of the contacts to reverse a code change.

## Bring your own list

On an isolated copy with sending off, import a CSV of four synthetic
addresses with `status`, `optin_time` and `capture_method`.

| Try this | What must hold |
| --- | --- |
| Preview as **CSV: subscribed** without answers, then with them. | Nobody is subscribed before the statement. Then four owner-attested people, no confirmation time. |
| Map `optin_time` as **Confirmed At** too. | The preview warns, and nobody counts as confirmed. |
| Fill `opt_out_date` for one person and `accepts_marketing` with `no` for another. | The first is unsubscribed, the second not subscribed. |
| Prepare the list with a **Look and work** key and apply it at once. Save the answers and apply again. | Both are refused. After the same plan is read again, it applies. |
| Use a **Look only** key. | Every import call is refused. |
| Unsubscribe one person, then import the list again. Withdraw the statement. | The person stays unsubscribed. Withdrawal leaves nobody eligible. |
| Prepare a list with a reused date on .61 and start it after the update. | 409 `import_conflict`. Nobody is written. |

## Separate lines in plain text

On an isolated copy with sending off, save this as the body of a draft:
`<div>Room 3<p>Carry the amber kite.</p></div>`.

| Try this | What must hold |
| --- | --- |
| Compare both saved previews at desktop and phone width. | “Room 3” and “Carry the amber kite.” are on separate lines in both parts. |
| Save the same draft on .60, update and open it. | The stored text keeps the joined line and nothing asks for a comparison. The next full save separates it. |
| Store “Room 3 Carry the amber kite.” in a synthetic draft and save. | One added space counts as separate wording. The save and a block insert get 409 `separate_plain_text`. |
| Approve an email on .60, hold its queue, update and release it. | The approved text leaves once. A lost reply gets no second attempt. |
| Ask for a flow approval on .60 and answer it after the update. | The card reads the same and the answer is accepted. |

## Insert a reusable block while another editor is working

Run [the placement journey](tests/campaign-authoring/reusable-placement-journey.ts)
on its own with Chromium installed. Set `MANGO_CHROMIUM_EXECUTABLE` to use
a local binary. Routine verification runs the same assertions as part of
the canonical save journey.

```sh
nice -n 15 pnpm exec playwright test --config tests/campaign-authoring/config.js --grep 'reusable placement'
```

Open the same blank newsletter twice. The 390-pixel editor saves Saturday
in place of Friday. Check one eligible subscriber and zero planned messages.
In the other tab, correct the destination and subject and try to insert the
lantern block. Expect 409 `stale_revision`. Check that Saturday is still saved
and the local wording is available for comparison.

Load the saved draft, keep Saturday, reapply only the destination change
and insert once. The subject should still be waiting for a full save.
After saving it, check both the linked copy and the untimed audience.
Move that copy down a paragraph and lose the reply to a second insert
after the local Worker writes it. One failed read followed by a good one
should find the new linked copy. Loading and refreshing the checks must
leave the two placements, save time and both saved previews intact.
Count the insert requests independently of the stored copies. Expect one
request for the second block and no jobs, recipients or approvals.

Open the room directions in two tabs. Save Room 2 in one and change the
tea time and scarf reminder in the other. After the refused insert, load
the saved draft and reapply only the tea time. Save Room 3 in the first
tab and repeat the insert and comparison in the second. Expect two 409s,
both references still readable and no writes by the second editor. Check
the saved previews and audit count before dismissing just the second copy.
Put both corrections into Room 3 and save once.

Link Lamp then Rope after the first paragraph of another draft. Move block
3 up and save the full draft. Verify Rope then Lamp in the HTML, plain text
and ordered review IDs. Check the original D1 placement rows at positions
1 and 2 in the new order. A stale full save must leave that order intact.
For the retained-store check, stop the Worker and browser, start fresh ones
on the same state and repeat those reads before making any further edits.

## Lost replies while editing an unsent newsletter

Give a reader this problem before showing them the controls. “Three drafts
are called Clay room pass. Which one now says to use the east gate? Which
west-gate greeting says ‘guest’ in plain text if the reader has no name?
Keep the next correction safe and leave every letter unsent.”

Use only invented local drafts. Start from Campaigns in a fresh browser at
1440 and 390 pixels. Use the same title, subject, preheader and named greeting.
Give the two older examples separate saved plain text with “guest” and
“reader” as in [the preview check](#saved-draft-previews-on-0555).
Keep the answers and IDs out of the reader’s instructions.

For a one-off check, interrupt a real blank start and a real correction at
the browser. Block each before forwarding, then on separate attempts lose
the real reply or truncate its JSON after Mango answers. Also interrupt
the document load after a confirmed start. Compare each attempt with local
storage independently of the editor. Count campaigns, revisions and
`draft.saved` entries. Compare the stored name, subject, preheader, HTML,
plain text and update time. A correction can advance the time on the same
revision ID.

| Interruption | Public .56 page | Recovery check |
| --- | --- | --- |
| No start reached Mango, or its reply was lost or unreadable | Suggested another start in all three cases | Checking the list creates nothing. Expect zero new drafts in the first case and one in each other case. No automatic selection, even for a single addition. |
| Navigation stopped after creation | Could leave the starter disabled | Reopen the confirmed draft directly or with Back. Count one draft and one revision. |
| Save never reached Mango, or the reply was lost | Asked for a reload that pending edits blocked | Check in place. Expect the old words or the correction respectively. Keep typing and check again. |
| Damaged reply after a stored correction | Said the draft was not saved | Read the saved correction and its regenerated plain text. Loading it must add no save. |

Try an unreadable check, cancel replacement, then make one deliberate
correction and reopen. Compare the same drafts and local migration ledger
with the earlier code and again after returning. Run only one local
version at a time.

### Competing corrections in the editor

The canonical save journey includes
[`competingDraftJourney`](tests/campaign-authoring/competing-draft-journey.ts).
It interrupts browser traffic to the real local API and checks the draft
and audit count in D1 independently. Only the historical difference between
body and plain text needs a fixture edit. Keep the draft unsent throughout.

| Exercise | Expected result |
| --- | --- |
| Stop the subject save before forwarding it. Compare, then continue with your edits. Lose the next answer after a real 200. | The first check finds the original. Continuing writes nothing. The next check finds the correction once. |
| Check west, finish saving east elsewhere, then confirm **Use saved draft**. Also hold the confirmation read until the other tab saves a new preheader. | Compare both copies again. Neither the button nor Enter can write the old copy. A failed read keeps the working copy. Loading an unchanged comparison adds no save. |
| Copy just the corrected subject onto east, save with Enter, then use Enter from the older tab. | The first save keeps east and the new preheader. The second gets 409 and keeps the local edits. |
| Delay a successful save answer until a second correction has finished. Submit two different corrections against one save time. | The delayed answer leads to comparison. The competing pair has one 200, one 409 and one additional `draft.saved` entry. Only the winner persists. |
| Give the stored plain part “guest” and the body “visitor”. Press Enter on the subject. Cancel, compare, then put “guest” in the body and save. | Cancelling leaves both parts and the time unchanged. A direct editor save without consent to replace the separate text is refused. Reload shows “guest” in both versions. |
| Choose **Replace plain text and save** on a separate greeting and truncate the real 200. Try the same confirmation after the write. | Both greetings are available during recovery. Loading adds no save. The old confirmation gets 409. |

For the .57 release’s isolated local return check, record the draft IDs, fields, timestamps,
save counts and migration ledger. Stop the app and close the old tabs.
Start public .56 (`a77e841c0c35fd2b828dc1afe23e6be2c9874dc1`) over the
same local state and settings. Read the drafts without saving, then stop
and return to .57. Compare the same records at each stop and
after restart. Never restore a snapshot to undo an edit.

The replies precursor (`4bcd6707`) lets the previously checked west
replace east with a 200 on the fourth save. Both it and .56 can accept
stale Enter and change a separate “guest” to “visitor” on a subject edit.
Keep those reproductions on disposable drafts, apart from the read-only
return check.

### Campaign tagging and partial draft saves

Use a disposable local install and the existing isolated transport. Run
`pnpm run test:campaign-results performance.journeys.ts` and
`pnpm exec playwright test --config tests/campaign-authoring/config.js canonical-save.spec.ts browser.spec.ts`.

For a before/after check, start with the body fallback “guest”, the
stored plain fallback “reader” and one ordinary link. Keep this draft
unsent. Compare D1 with **Without a display name** after reopening.
These were the local results on separate disposable stores, starting
with one `draft.saved` entry and revision 1 on each.

| Action | Public .57 (`c07db892`) | With this change |
| --- | --- | --- |
| Turn off tagging in Settings | 200, plain “guest”, new link ID, 2 saves | 200, plain “reader”, same link row, 2 saves |
| Open Settings, have someone set source to `second-editor` while tagging stays off, then try to turn it on from the old page | 200, on with source `mango`, 4 saves | 409, still off with source `second-editor`, 3 saves |
| Open Settings again, correct the subject elsewhere, then toggle from the old page | 200, 6 saves | 409, 4 saves |
| Give the plain part “reader” again and change only the subject without a stamp | 200, plain “guest”, 7 saves | 200, plain “reader”, 5 saves |

Check the revision ID and version throughout. The time advances for
each accepted edit. Neither rejection changes the time, link rows,
wording, policy or save count.

[The tracking journey](tests/campaign-results/campaign-tagging.ts) also
switches between two drafts with the same name. Check their revision IDs
and discard a pending toggle by switching drafts. Delay a successful
reply until another editor switches tagging off and moves the other draft
to the top of the list. Settings should stay on the intended revision,
show the newer choice and withhold the success message. Truncate a separate
successful reply. Reopening Settings should show the saved choice with
just one extra audit entry. Drop another reply after a colleague corrects
the subject. Check for just two writes and keep the correction. Re-enable
tagging, change only the preheader elsewhere and release the intact reply.
The check should show tagging on but withhold success because the time
changed. Reopen the draft and follow the local redirect shared by both
email parts. Keep the author’s `utm_source=author` and check the medium,
campaign and content.
With tagging and click tracking off, the isolated transport should get
“Hello, gardeners.” in HTML and “Dear garden readers,” in plain text,
both with the original link.

[The authoring journey](tests/campaign-authoring/competing-draft-journey.ts)
checks separate wording, refusal, deliberate regeneration and replay.
Two tagging updates with one `savedAt` must give one 200, one 409 and
one more `draft.saved` entry. Change tagging while a subject edit is open.
The older editor must get 409. Load the checked draft, reapply the subject
and save. Check the colleague’s policy in D1 and its URL in the preview.
Choose **Remove link 1**, save and change tagging again. The words should
remain without the destination in HTML, plain text or the link table.
See the [limits of older clients](OPERATIONS.md#authored-newsletter-draft-api).

Separately, try an old draft missing its footer and a saved link in its
body. Give the stored plain part a different greeting. A stamped Settings
change should return 409 and leave both parts alone. An unstamped
subject-only PATCH can restore the footer and link and lose that greeting.
Keep this check separate from the return drill.

To undo the switch, reopen Settings, select the same revision and save
the prior choice. To rehearse undoing this topic, use a separate isolated
store with no sending, outstanding work or other writers. Preserve unsaved
words, close the tabs and stop the candidate. Run the matched public .57
build (`c07db89228e7e9d51e4cc2213e3c6e489c39e467`) read-only on the same
current stores. Stop it before returning to the candidate. Compare IDs,
versions, both bodies, policy, links, steps, save times, audit and migration
ledger at each switch. No migration or settings change is needed. Never
rewind the store. Public .57 can still lose the separate greeting on a
tagging save. Switching code cannot recover overwritten wording.

The local drill used two drafts with the same name on one disposable store.
The tagging change advanced one save time and added one audit entry.
Both read-only inspections matched the resulting two drafts, two link
rows, two steps, three saves and 158 local migration entries through 0146.
There were no approvals, recipients or jobs. This checks local draft data
only. It establishes nothing about a hosted switch or live delivery.

### Outage during a subscription check

Run the built Worker with the existing isolated managed-mail relay.

```sh
pnpm run build
pnpm run test:campaign-results welcome-limits.journeys.ts --grep FLOW-008
```

In [the relay journey](tests/campaign-results/agent-company-mail.ts), lose
two replies and hold the next subscription check across the minute job.
For that issue compare the report and campaign page with the single
channel-wide notice. Here all the unclear copies belong to one issue.

| Checkpoint | Waiting | In progress | Unclear | Raw handoff_unknown | Accepted | Delivered |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Subscription check held | 3 | 1 | 2 | 3 | 0 | 0 |
| Lease released, service unavailable | 4 | 0 | 2 | 2 | 0 | 0 |
| Service recovered | 0 | 0 | 2 | 2 | 4 | 0 |

The notice must report two unclear copies while the third is active.
Running the same held check on the replies precursor (`4bcd6707`)
produced a notice reporting three even though the page showed two unclear.
Count every relay request, including ones the relay could deduplicate.
Require two lost replies, no attempts while down and four more distinct
recipients on recovery. Neither lost request may recur. A local pass
does not establish hosted behavior or delivery.

## Draft dates on 0.5.56

Use invented drafts on a local copy with sending off. These are release
checks to run. They establish nothing about hosted Mango or real mail.

```sh
pnpm run source:check
pnpm run typecheck
pnpm run build
```

By hand, keep a paper diary of drafts in the newsletter time zone: one just
before midnight, one just after, one with two steps, one in another month, one
without a date and two in an hour that a clock change repeats. In **Week** and
**Month** each dated draft must appear once, on the day of its earliest step.
The undated one must stay in its own list, and the repeated hour must show two
offsets. Match the revision IDs with **List**. Set the state and channel
filters and check the notice about hidden drafts. Set **Times shown in** to
another zone and use a browser in another zone: the days must not change. Move
a draft across midnight, save and reload. It must change days without a second
entry. Looking must write nothing.

For the [return to .55](OPERATIONS.md#return-to-v0555) use the same store, one
version at a time. Compare the drafts, their steps and the migration ledger
across each switch. .55 is expected to leave the drafts off the calendar.

## Saved draft previews on 0.5.55

For the historical .55 update only. The return target below was .54.

Use invented drafts on a local copy with sending off. These are release
checks to run. They establish nothing about hosted Mango or real mail.

```sh
pnpm run source:check
pnpm run typecheck
pnpm run build
pnpm exec playwright test --config tests/campaign-authoring/config.js canonical-save.spec.ts
```

The Playwright command edits, discards, undoes, saves and reopens a new draft
and reads the stored revision independently of the page.

By hand, at 1440 and 390 pixels, take two drafts with one body whose fallback
is “visitor” and stored plain text that says “guest” in one and “reader” in
the other. Both must read “Welcome, Alex Example” with a display name and
differ without one, while a pending body edit stays out of the previews.
Discard and undo must restore the draft without a write. A subject-only save
must replace the separate wording. Words put in the body first must survive it.
Cut the answer to a new draft and to a save, then read the store: there must
be one new draft with one revision, and one saved revision.

For the [return to .54](OPERATIONS.md#return-to-v0554) use the same store, one
version at a time. Compare the drafts, their stored plain text and the
migration ledger across each switch. .54 is expected to hide the difference.

## Interrupted newsletters on 0.5.54

For the historical .54 update only. The return target below was .53.

Use invented readers in isolation and mail captured at the network edge.
These are release checks to run. They establish nothing about hosted
delivery.

```sh
pnpm run source:check
pnpm run typecheck
pnpm run build
pnpm exec playwright test --config tests/campaign-results/issue-reading.config.js
pnpm run test:campaign-results agent-dispatch.journeys.ts
```

The first Playwright command reads reports over a local database. It covers
a lost reply, a timed lookup, an expired lookup next to a refusal, a confirmed
delivery with missing records and an update between two parts of one report.
The second drives the built Worker through its agent door and campaign page.

For the [return to .53](OPERATIONS.md#return-to-v0553) use a settled synthetic
installation on the same current stores, one version at a time, with sending
off. Compare counts, attempts, receipts and both migration ledgers across each
switch. Require a stop before undo while an attempt or gap is unresolved.

## Delayed newsletters on 0.5.53

For the historical .53 update only. The return target below was .52.

Use invented readers in isolation, a controlled clock and mail captured at
the network edge. These are release checks to run. Historical runs below
establish nothing about this pair or hosted delivery.

```sh
pnpm run source:check
pnpm run typecheck
pnpm run build
pnpm run test:campaign-results agent-schedule.journeys.ts welcome-limits.journeys.ts
pnpm exec playwright test --config tests/go-live/playwright.config.js delivery.journeys.ts multistep.journeys.ts
```

1. **Ask and decide.** Hold dispatch on two scheduled issues for the same
   eight readers. Let two leave and request fresh signups. Check the
   [agent report](docs/agents.md#ask-for-more-time) and owner page. With
   the minute job overdue, require eight queued, six in the warning and
   six of eight on the request. Policy still counts eight for `external`.
   A different agent cannot ask. While the request waits, confirm a move,
   leave another pending and bounce the old address of a third mover.
   Confirm one signup before approval. Approve while the window is open.
   Require five deadlines moved, one Activity entry and the original
   approved step time, revision and audience unchanged.
2. **Check the page at 1440 and 390 pixels.** In **Recipients by outcome**
   compare each visible deadline and eligibility with the recipient rows
   (`sendByAt`, `eligibleForMoreTime` in the recipient JSON, absent from CSV)
   before and after approval. Keep the selected step, outcome and page on
   refresh. Check the stale results warning on a failed refresh. A queued
   copy can show its old address until dispatch. Withdraw one more reader
   before the original deadline. Confirm the second signup after it.
   Release the queue and lose one provider reply. Require three accepted
   (confirmed move at the new address, pending at the old, one unchanged),
   one unknown, four skips and no delivery claim. Restart and collect with
   the original agent, arguments and key. Require the same five-copy
   receipt and no repeat send. Opt the uncertain reader out before the
   next issue. Require only the three remaining readers to get it.
3. **Decide late.** In a separate issue give readers different deadlines.
   Let one pass during review. Require only still eligible copies with
   `now < send_by_at < proposed time` to move. Check the next-letter warning
   for that group. Exclude the subject test sample and flow mail. Let all
   remaining deadlines pass or all readers leave. Require a stale owner
   action and an agent request to fail without a new extension. Distinguish
   a missed window from a withdrawal even when signup follows expiry.
   For a separate late approval of an initial schedule, change the
   eligible audience during review and require a fresh review.
4. **Check the relay and erasure.** Lose two consecutive company relay
   replies on a five-reader issue. While the other three wait, erase one,
   ask for more time and let another leave during review. Require two
   queued, one in the warning, two unknowns, one deadline moved and no
   resubmission. Check that recipient reports are blocked during pending
   erasure and the anonymous row exposes no address, deadline or eligibility
   afterwards. Separately join two approved contacts during review. Require
   one handoff at most for the survivor and a merged skip for the duplicate.
   Compare provider requests with recorded facts even if the rest finished.
5. **Rehearse the adjacent versions.** Start at released .52
   (`75878078fcf17909283ba15d7c57ddfd853d3ffe`). Upgrade one populated
   synthetic installation to .53. Compare future and paused schedules,
   extension history, old receipts and both migration ledgers through 0146.
   Verify a withdrawn reader’s new signup cannot release an old approval
   on .53. Require a stop before undo if a request, schedule, queued copy or
   uncertain attempt remains. Use a settled case for the [isolated return
   to .52](OPERATIONS.md#return-to-v0552) and back to .53 on the same
   current stores, one version at a time. Keep sending off. Compare attempts,
   restrictions, cancellations, erasures and receipts across each switch.
   Complete [withdrawal and epoch checks](OPERATIONS.md#undo-and-return)
   before reopening. Check the minute job and absence of replay on .53.
6. **Test restore separately.** After erasure completes, take a fresh
   backup. With public rer 0.2.282 use [only that latest backup](OPERATIONS.md#back-up-and-restore)
   and matching settings in a fresh isolated target. Never add `--journal`.
   Compare the immediate same-version re-export before setup and verify
   removals, opt-outs, stops, schedules and handoffs independently. A
   missing or uncertain latest backup means stay isolated and get help.

## Combined read checks on 0.5.52

For the historical .52 update only, use adjacent released .51 (`173999ee6c324cf11493ab1fd47dcf62f533b502`)
for undo. Follow [recovery for v0.5.52](OPERATIONS.md#recovery-for-v0552).
Historical drills below use other predecessors and some deliberately
omit invalidation. Keep them separate from this upgrade. Compare both
migration ledgers through 0146 unchanged. This version adds none.

With the company's mail relay, import more than 200 people whom the relay does
not know and draft a letter at once with the usual deadline. Require
`company-mail.pace` and a named send-by time, and with that time require every
reader to get it. With an own SendGrid or Resend account and a window shorter
than Mango's pace require `schedule.pace`. Draft a second letter for the same
readers on the next day and require `schedule.overlap` with a time that keeps
the two apart, and no word about it three weeks later. Let a send-by time pass
while readers wait. Require the report to count them, and its
`unsent_readers_url` to open the page that names them.

Under a policy that names no `external` rule, give a lasting yes to newsletter
issues, schedule one with it for tomorrow and take the yes back at `/agents`.
Require the next issue to wait and the scheduled one to go out once at its time.
Schedule another, then set **Ask first** for **Sending outside the company** and
require it to be held. Remove the rule again and require it still held, and
never sent once its send-by time has passed. With **Allow** require the next one
to go without asking, also after a take-back.

Without a Business and without mail, make a **Look only** and a **Look and
work** key at `/agents/keys`. Require every tool of the first to only read, a
write with it to answer `insufficient_scope`, and a stopped key to answer 401
while the other goes on. Take a stop with the second through
`mango.stops.take`, for a reader with two addresses, for the other spelling of
an accented domain and for somebody Mango never met. Require no letter to any
of them, also none already approved, and `mango.stops.read` to list them with
the time and the words. Say one again with a later day and require the later
day. Erase a person, take their stop again and require them to stay erased.
Make the mail relay answer without saying who opted out and require the letter
to wait with a reason.

With a Shopify shop, let one shopper withdraw and require every audience of the
others to stay as it was. Move the clock past 30 days and require the browsing
log cleared and an audience over 90 days still answered from what was read.
Sync two orders with one phone number, one with another address and one with
none, and require the first with its own reader. Send to an address with an
accented domain and require its bounce and unsubscribe at the same reader. Sign
one mailbox up under four +tags on a day and require three confirmations.

The update from .48 and the way back run on one store of a paired installation:

```sh
MANGO_PREVIOUS_DIST=/path/to/v0.5.48/dist node --test operations/own-keys.rehearsal.mjs
```

Import a file that writes one address in several ways, with a stop under one
of them, and require one person who stays stopped. On the approval page of an
issue and a flow require the full text, the preview line and each picture.
Sync a shop customer whose email and phone belong to two contacts and require
both unchanged. End a Mailchimp connection without synchronizing: require a
refusal until Mailchimp itself says that the key or audience is gone, and every
stop kept after that.

Sign up as somebody new, somebody subscribed and somebody who left, and require
the same words in the same time. Fail the confirmation email and require a line
in the contact history and in the sign-up counts. Ask for approval of a letter
with products from the shop and require the page and the sent email to show the
same ones, also after a price changed. Change a shared block and require a new
yes. Let a reader confirm a new address while an approved issue waits and
require one copy, at the new address. Record a stop in each spelling of an
accented domain and require no mail to either. In an isolated test with invented
contacts, erase one, make a fresh backup and restore only that backup.
Check that the erased contact stays absent and every stop keeps its time.
For the separate guard test, use [the synthetic CLI journey](tests/local-start/command-data.journey.ts).
Require every later stop with its time or a refusal that writes nothing.

As an agent, answer one letter of each kind: stop, never again, pause until a
date, a new address, fewer topics, "am I on the list" and "sign me up".
Require that a stop answers the same for an address Mango knows and one it
does not, that nobody moves or joins before the click in the right inbox, and
that a reader who left gets `signup_url` and no mail. Require where the
request came from on the owner's page and no words of the reader there.

Preview an export with `mango.data.import_plan`, answer its consent questions
as the owner and apply it. Require **Not sure** to keep people off the list,
an opt-out to win over every other file and the owner's answers to be asked
for once.

Read `website_form` in `mango.setup.status`, allow one site, put the returned
code on a page of that site and sign up there. Require the button to be in
sight at a phone's width and a second site to be refused.

Under a policy that names no `external` rule, schedule an issue as the agent
and require it to wait. Give the lasting yes, schedule another and require one
send of each. Take the yes back on `/agents` and require the next to wait.
With a rule that names `external` and lets it, require no such wait. The
[return to .45](OPERATIONS.md#reader-requests-and-isolated-return-to-v0545)
was the drill for the version that added these.

With a Business tool's mail key, draft an issue as the agent while mail to
customers is off and require one request for the owner and no send. Record
one address of each kind of stop and require that Run Edit Run is given only
the people who said stop themselves. Lose one reply and require that the copy
is never requested again and holds the reader for 24 hours, also from a
customer flow message (played by hand, no saved check). Take a reader off the
list as the agent. Move the invented Mailchimp company in. The
[return to .44](OPERATIONS.md#company-mail-and-isolated-return-to-v0544)
was the drill for the version that added company mail.

With your own provider, let several people sign up inside the gap between two
emails. Require the same answer for each, the first confirmation at once, the
others from the minute Cron and one email each. Through Run Edit Run require
429 with `Retry-After` for those who met the pace, nothing from the Cron and a
confirmation when they sign up again (both played by hand on the built Worker).

Refuse one confirmation for good and lose the answer of another. Require the
same page for both, with whom to write to and no advice to sign up again. In
`mango.forms.report` require one `failed`, one `outcome_unknown` and no
refusal, then post the provider's delivered event and require the unknown one
to go. Sign up a reader who left twice at once and require one email. Adopt a
new policy that allows everything and require HTTP 503 on the agent's page and
its name, reason and way back in `mango.setup.status`. On the approval page
require the picture, the subject and the time with its zone.

Draft an issue that is due after the owner's sender check ends. Require the
warning for the agent and the same end on the page where the person decides.
Say yes after that end and require that nothing is scheduled, with the reason
and what to do. Renew while a request waits and require that its yes still
works. Through Run Edit Run require no such warning and nothing to renew.

As an agent, ask for something the policy holds and leave it unanswered past
the credential's life. Answer it and require one run, however often either
side repeats itself, and the same receipt under a later credential. Require
nothing after the policy's wait, a no, Pause, Business Stop, unpairing or a
revoked credential, agent or consent, and a refusal where the policy in force
forbids the act. For an email issue also require that a late yes sends nothing
when the issue was edited, its send window closed or a reader left meanwhile.
The Node test below moves the clock on the built Worker, so nothing waits.
Released .51 keeps these requests. The
[return to .43](OPERATIONS.md#waiting-requests-and-isolated-return-to-v0543)
was the drill for the version that added them.

The whole agent door is recorded at Base commit
`a4492b07312521036c1ae6f57fa4bc959d7721fc`, the door of rer 0.2.282.
`base-copies.json` lists each file that differs from it. The installed rer is
0.2.282 and its door conformance checks the built Worker.

```sh
pnpm run build
node --test operations/agent-receipts.test.mjs operations/agent-queues.test.mjs operations/agent-preference-authority.test.mjs
pnpm run test:campaign-results welcome-limits.journeys.ts agent-schedule.journeys.ts agent-confirmation.journeys.ts
pnpm exec playwright test --config tests/go-live/playwright.config.js managed-mail.journeys.ts resend-delivery.journeys.ts
pnpm exec playwright test --config tests/move-in/playwright.config.js
pnpm exec playwright test --config tests/move-in/mailchimp/playwright.config.js
```

For customer flows, as an agent start at
[customer flows](docs/agents.md#write-to-a-customer-because-of-an-event-or-a-date)
with nothing recorded and require the request for an owner reason. Record it
as the owner, send the events from a billing or booking system and require
one message to each allowed person. Require none after the goal, a reply, an
opt-out, Pause, Stop or a withdrawn reason, and none for events that were due
before the flow was turned on. While a customer flow is saved, require that
Switch on calls no day near it clear. Released .51 has customer flows. The
[return to .42](OPERATIONS.md#customer-messages-and-isolated-return-to-v0542)
was the drill for the version that added them.

```sh
pnpm run test:campaign-results welcome.journeys.ts welcome-controls.journeys.ts welcome-limits.journeys.ts agent-schedule.journeys.ts
```

Record a past week and load an outside log through the agent door, then
read [Switch on](docs/agents.md#show-the-owner-what-you-would-have-sent)
as the owner. Require Unknown with nothing loaded, with a load for other
dates, with a partial file and beside a Mango send whose outcome is
unconfirmed. Require no send, enrolment or contact change. Send a new write
with an undeclared field and require a refusal, then repeat it corrected
under the same key.

```sh
pnpm run test:campaign-results agent-segment-subject.journeys.ts agent-comparison.journeys.ts
```

Run the [segment handover drill](OPERATIONS.md#segment-handover-and-isolated-return-to-v0540)
against a saved .40 dist. Check that the second agent is refused by
default, works only on the delegated segment with the Settings
`handover_id`, cannot schedule and loses access on withdrawal. With
`reports:comparison`, read the advertised maximum from `tools/list`,
compare that many approved revisions in one ordered snapshot and require
refusal above it, on duplicates and for another scope. After an erasure
withdraws the whole newest import page, follow **Show older imports**
to the application named in a renamed reconciliation report.

On a disposable built installation, use the [outside comparison](docs/moving-in.md#check-outside-email-copies-against-a-frozen-newsletter).
Keep one click fixed and swap the silent copy. Check the exact revision,
sample and remainder before and after opt-out. Require unknown on zero.
Apply 51 newer imports and follow private pages to the original ID,
application time and both digests. Reject a changed cursor. Check partial
and conflicting reports, undo, erasure, role, Stop and sign-out. Never
interpret a later observation as evidence known at approval.

With a fresh signup, check the four grants for comparison, welcome,
confirmation and trace separately. Only the corresponding tool should
appear. Try each other tool with that grant and require refusal without
evidence. Keep the preference pair separate too. Follow the
[named reader checks](#named-welcome-readers). Withdraw all four grants
and the selection, drain to zero active, queued or uncertain work and
isolate .43 for native owner inspection only. Follow
[hosted recovery](OPERATIONS.md#hosted-worker-recovery) before any
hosted action. Repeat withdrawal, verify empty selections and advance
the epoch on the matched .44 Worker after every restore and return,
before ingress or collection. Verify old approvals and selectors stay
closed. Under fresh authority check a fresh view without another
handoff. Verify Stop and count the original attempts.

## Earlier held newsletter and welcome experiment based on 0.5.38

The combined .44 checks above govern updates and recovery. The earlier
measurements below include unpublished work absent from signed .38.

Local replay at 2026-12-21T13:13:10Z (`date -u`). The annotated v0.5.38 tag resolves
to `fc571af5bc8d05bcb5229ef4163d696e9c2822fd`, tree
`c49cd810f95767c5da68ff72858eccc7f7f704d3`. Git reported no tag
signature. This checks identity by object ID only. The only inputs
beyond that parent were the sibling changes from
`cloud/mk-observation-mango-3` (`2918e3772a14d7b9f633f79837d144d3bb9a845c`)
and `cloud/mk-overlap-mango-3` (`39baa0083d8e15ab097671b32df92c252b2fff12`).
Each has exactly that parent. The separate drill notes below record
their individual runs. Use the [combined example](docs/agents.md#review-a-held-newsletter-alongside-welcome-mail)
and keep both reads private and independent.

### Reports timing and coverage

The following CI times come from the supplied job observations.
Git contains no job logs to authenticate them independently.

- Run 50787093783, job 156730919453, started at 11:13:20Z. The 59
  cases started on two workers at 11:13:57Z. The last printed result
  was #58 welcome-safety at 11:26:34Z. Performance and results were
  outstanding at cancellation at 11:28:32Z, 15m12s from job start.
  Test numbers indicate launch order, so #58 does not prove 58 passes.
- Run 50785500596, job 156726214090, reported 60 passes in 14.4m
  with the same two files finishing late. The job exceeded 15 minutes.
  A Playwright wall excludes job setup and cleanup.

On this four-CPU Cloud host, the base pair started four Vite development
servers across the two reports, tracking and cost fixtures. Repeated
full navigations loaded development modules. Compile those same entries
in private directories with the move-in build helper and serve their
bundled Workers and assets. Keep per-installation bindings, real D1,
queue settings and all browser contexts. Only compiled output is reused
across the go-live isolation, source, wrong-authority, import and restart
checks. The restored store still reopens through its original migration path.

| Two-worker local measurement | Performance | Results | Wall |
| --- | ---: | ---: | ---: |
| Base focused pair | 4.1m | 3.6m | 309s |
| Combined focused pair with compiled fixtures | 2.1m | 2.1m | 150s |
| First combined reports shard | 123.139s | 116.853s | 881.326s |
| Paired delegation windows | 141.657s | 125.480s | 853.238s |
| Focused pair after settlement check | 2.2m | 1.9m | 162s |
| Paired delegation windows and retry waits after settlement check | 145.912s | 130.234s | 838.893s |

Attempt times overlap. The focused pair retained the same 54 screenshot
names and unchanged journey assertions including accessibility, exports,
attribution, privacy and erasure. The first shard included a concurrent
typecheck and isolated Node rehearsals during some agent tests. The
delegation file accounted for 388.514s. Four independent authority
changes each waited through a real subject window. Pair their waits in
named steps, each with its own installation, signer, network edge, real
cutoff, restart, checks and cleanup. Await both outcomes before reporting
failure. List loss, pacing and ID-less acceptance separately so all three
can be run individually. Delegation fell to 250.025s on the second run.
The two seven-attempt comparisons also waited independently for a real
retry after a 429. Overlap those waits on different installations with
separate evidence files. Keep cancellation before and after refusal as
separate cases. Each shard run used 59 cases, 24 files, two workers and
no Playwright retries. Every assertion-bearing line from both siblings'
tests and operations files was retained. These are local timings only.
The CI wall still depends on runner load, setup and cleanup.

An intervening attempt ended red after 778s with 58 passes. The SMS
cross-channel assertion read `handoff-unknown` while expecting acceptance.
The old fixture could return as soon as a row left the queue. The Worker
writes that disposition before calling the edge and releases the lease
when recording the outcome. The failed read didn't capture lease state,
so its exact ordering is unknown. The fixture now checks for outstanding
leased handoffs in the existing settlement poll. It still returns a lost
response as unknown once the lease clears. The polling interval, deadline,
Cron call, attempts and final acceptance assertion are unchanged.
The table includes only completed green runs. The last shard passed all
59 cases with 249.709s in delegation and 236.489s in comparison.
The focused pair saved 147s (48%) against the base. Adding the supplied
37s startup to the last shard leaves roughly 24s for other job costs.
This is an estimate, and some launch time may overlap.

### Reproduce the combined run

Use Node 22.20.0, pnpm 10.12.4 and rer 0.2.265. Install frozen and
build the clean parent before the candidate. Keep the whole parent dist
outside the checkout. Use a separate external `MANGO_TEST_WORK_DIR` for
each run and keep the evidence private. Run the focused pair on both
builds. Run the following remaining checks on the candidate only.

```sh
corepack pnpm@10.12.4 run test:campaign-results performance.journeys.ts results.journeys.ts --workers=2
node scripts/verification/run.mjs --stage campaign-results
corepack pnpm@10.12.4 exec playwright test --config tests/go-live/playwright.config.js go-live.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/parent/dist corepack pnpm@10.12.4 run test:campaign-results agent-comparison.journeys.ts welcome-limits.journeys.ts -g 'retained evidence|ordinary campaign'
MANGO_PREVIOUS_DIST=/absolute/path/to/parent/dist node --test --test-concurrency=1 operations/agent-comparison.test.mjs operations/agent-overlap.rehearsal.mjs operations/agent-preference-authority.test.mjs operations/agent-policy.rehearsal.mjs
node node_modules/@runeditrun/rer/cli/agent-door.mjs
node scripts/verification/test-budget.mjs
```

The retained runs used the clean parent on populated synthetic storage.
The newsletter drill kept the approved revision, attempt history and
receipt across an isolated inspection and return. The separate welcome
drill checked the original associations and clocks, retirement and
unknown history. The stopped policy and authority checks retained signed
settings before policy, audit, usage and receipts. For an actual undo,
follow both the [newsletter](OPERATIONS.md#isolated-return-after-enabling-newsletter-comparisons)
and [welcome](OPERATIONS.md#undo-and-return-for-private-welcome-timing)
isolation procedures together. Block both reads and issuance, drain
writers and queues, reconcile outstanding transport, withdraw selections,
discard private selectors and preserve storage. Complete the
[withdrawal and epoch checks](OPERATIONS.md#undo-and-return) on the
matched return build and verify live authority. Never replay work to discover what happened.

The built go-live journey passed newest-first ordering, the metric tie
and the complete wrong-authority and restore checks. The installed
agent door passed 4,028/4,028 points. The budget listed 184 Playwright
cases and ran all 16 Node tests (200/200). These results cover local
Workers with test network edges. They establish no hosted timing,
provider behavior, inbox delivery or permission to send.

## Newsletter comparison evidence

The public comparison source `7738d7e96a3ad1cd9f6cf02b1e0f3a3bdfd8767a`
has one parent, `49aa1d46e70ed0fa8aafaf9686dbf2bdc80eada7`. Apply only
its reporting work to `fc571af5bc8d05bcb5229ef4163d696e9c2822fd`
(tree `c49cd810f95767c5da68ff72858eccc7f7f704d3`, parent
`2cc806cd69a6706b2381526e468e6e34e5f336f7`). Build that 0.5.38
parent first and retain its complete dist outside the checkout.
Keep the version, rer 0.2.265 and bridge, #986 policy inputs, #984 checks
with audit and the signed settings before policy order. Apply migrations
in order including 0093 before 0127.

Use Node 22.20.0, pnpm 10.12.4 and disposable local storage. Outbound
provider calls terminate at local synthetic network edges. Scope the
saved build to the commands that explicitly select it. Give each run
a distinct absolute `MANGO_TEST_WORK_DIR` outside the checkout to retain
both sets of results. Keep the mode-0600 `*-decisions.jsonl` and
`*-transport.json` files private. Each uses its own copy's clock.
The first records UTC `as_of` and the action time. The second separates
scripts, request and response times, and signup submissions including
those with no observed arrival.

```sh
corepack pnpm@10.12.4 install --frozen-lockfile
corepack pnpm@10.12.4 run build
corepack pnpm@10.12.4 run typecheck
node node_modules/@runeditrun/rer/cli/agent-door.mjs
corepack pnpm@10.12.4 run test:campaign-results agent-comparison.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/parent/dist corepack pnpm@10.12.4 run test:campaign-results agent-comparison.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/parent/dist corepack pnpm@10.12.4 run test:campaign-results agent-comparison -g 'retained evidence'
MANGO_PREVIOUS_DIST=/absolute/path/to/parent/dist node --test operations/agent-comparison.test.mjs
corepack pnpm@10.12.4 run test:campaign-results agent-schedule agent-dispatch agent-revisions agent-subject-settlement welcome-limits welcome-safety agent-confirmation -g 'daily limits|Business Stop and revocations|rate rejection after cancellation|cancellation after refusal|same proposal|page approved replacements|late evidence follows|ordinary campaign|uncertain transport|distinguish confirmation'
```

### Changed expectations and observations

Local Worker evidence checked at 2026-12-21T11:04:53Z (`date -u`).
On the observation sibling, the four comparison cases passed with fresh storage and with the retained
switch in the three-reader case. The 11 focused related journeys passed,
including both orders of competing newsletter and welcome work. The
installed conformance command passed 3,887 of 3,887 points. A polling
withdrawal or pending erasure at the final reread audit withheld the
result and receipt. With unchanged authority a late delivery changed the
approved read and preserved its original receipt.

These separate synthetic copies produced the following private records.
A script entry describes a planned response or a signed event sequence.
The edge column counts all observed mail requests including the sender
check and confirmations. It cannot measure unique reach.

| Copy | Decision snapshots | Script entries | Edge requests |
| --- | ---: | ---: | ---: |
| Subject sample and competing issue | 3 | 1 | 14 |
| Retry | 2 | 1 | 14 |
| Lost reply | 4 | 3 | 3 |
| ID-less 202 | 2 | 1 | 3 |
| Paced pass | 5 | 3 | 3 |
| Retained three-reader issue and signup probes | 4 | 4 | 10 |

- The [worked comparison](docs/agents.md#compare-competing-newsletters)
  takes a real two-minute subject window. The second issue records three
  acceptances in four attempts. The first issue retains six assignments,
  three sample passes and three remainder frequency exits. A separate
  six-reader issue needs seven attempts after one 429. The retry leaves
  the first-attempt window unchanged. Never combine the two installations.
- The original comparison expected another handoff after a lost reply.
  With the [current frequency rule](#newsletter-and-welcome-frequency)
  an unresolved attempt holds a new approval for the 24-hour window. A 202 without an ID counts
  as both accepted and uncertain. For the pacing case, freeze the competing
  issue first. Its first pass survives local pacing. Pause it, lose the
  other reply and resume. Expect one frequency skip and zero attempts on
  the paced issue, even after late processing. Use the existing
  `handoffsPerMinute` fixture option. The earlier `emailRate` option
  would silently leave the default rate on this parent.
- For each synthetic installation keep the private UTC decision snapshots
  separate from the scripted outcomes and edge observations. The fixtures
  record the sender check, signup confirmations, real request arrivals
  and edge outcomes. The three-reader copy starts with three attempts,
  one refusal, two uncertain outcomes and one recorded acceptance. Signed
  delivery adds one delivery without recording acceptance. Duplicate
  processed events leave two acceptances and zero uncertain steps.
  Erasure leaves one outcome gap.
  Separate signup probes return identical 202 and pending state across
  acceptance, pacing, repeat, rejection and loss. Only independently
  authorized confirmation reads inspect one request.
- Discovery on the populated synthetic parent omits the tool. The forward
  switch preserves first checks. After settlement hold both queues and
  inspect only native owner eligibility on the parent. Return and compare
  steps, facts, consent, approvals, usage, audit, receipts and edge totals.
  In the separate stopped installation an ingress allowlist admits only
  the owner's landing page inventory and returns 503 for MCP and signup.
  Verify Stop and the retained signed heads and withdrawals on return.
  See [isolated recovery](OPERATIONS.md#isolated-return-after-enabling-newsletter-comparisons)
  before any actual undo. The online compatibility probe with unresolved
  history is for disposable data only.

The budget check listed 184 Playwright cases and passed 16 Node tests
(200/200). On the observation sibling the two sets of three Stop and revocation cases and the two
cancellation orderings used named steps within their respective
journeys. Each step still starts a separate installation. These five
freed slots cover the four comparison cases and one authority test.
Keep the existing timeouts and budget.

### Diagnostic boundaries

The installed 0.2.265 agent door validates 400 static points. The recorded
vendored validator checks 365 on the same manifest. The 35 additional
points all validate policy measures, including one standard unit for
`issues-compare`. Use the installed command for conformance and offline
Base verification for copy integrity. The latter cannot substitute for
running the built Worker.

Verify 50762225742, authoring job 156646571426, reported fixture SQL
exit 1. The design-generation spec uses a separate Vite installation and
`tests/campaign-authoring/browser-runtime.mjs`. Its Wrangler subprocess
opens the same local SQLite file as the running Worker. It already retries
only the specific unparsed internal-error reference, up to five attempts.
Other exits propagate directly. Exit 1 alone cannot identify the statement
or confirm contention. The Git-only investigation had no job stderr.
The focused local run completed all four phases in 9.5 minutes. The
fixture logs showed no such error. No authoring or verifier change.

```sh
MANGO_MAIN_STANDALONE=1 corepack pnpm@10.12.4 exec playwright test tests/campaign-authoring/design-generation.spec.ts --workers=1
```

The reported retained timeout did not reproduce with the pinned tools,
a child reaper and a separately saved parent dist. The original transport
case took 56 seconds here. The subject window, real retry and Worker
switches take wall time. Run the retained case separately and keep the
installed rate option and persisted pacing clock. Record the failing
step before attributing any timeout to storage or transport. In the
expanded drill the new paced address initially matched the search suffix
of another synthetic address. Distinct addresses preserve the single-row
assertion and leave the native search unchanged.

No local check establishes inbox delivery, absence of contact, identity,
permission, overlap, the time of a first eligibility check, live provider
behavior or hosted isolation. A later snapshot cannot reconstruct what a
decision maker knew. Record each observation privately when acting.

## Delegated form receipts

Local rehearsal started on the signed .38 tree
`c49cd810f95767c5da68ff72858eccc7f7f704d3` from
`fc571af5bc8d05bcb5229ef4163d696e9c2822fd`. Evidence recorded
2026-12-21T12:28:36Z (`date -u`). Recorded POSTs per view were added
on `f9a775802b9f20c355b895924e8299300abdef49`, evidence recorded
2026-12-21T13:02:59Z (`date -u`). View provenance replaced hourly counts
on `653e9467ec841475f725dfe3b87c1b2e7323e2a3`, evidence recorded
2026-12-21T13:52:39Z (`date -u`). Save each clean build outside the checkout.
Use Node 22.20.0, pnpm 10.12.4 and rer 0.2.265 for every build.
Keep #984, #986 and the pinned bridge unchanged. This earlier trace-only
rehearsal added 0130. The combined .39 update also applies 0131 after
0130. Leave 0128 and 0129 unused.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm run test:campaign-results agent-confirmation.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/signed38/dist node --test operations/agent-preference-authority.test.mjs operations/agent-discovery.test.mjs
node node_modules/@runeditrun/rer/cli/agent-door.mjs
node scripts/edition-authoring/cli.mjs verify-base --offline
pnpm run integration:check
pnpm run check --profile first-party
node scripts/verification/test-budget.mjs
node src/base/contract-docs.mjs check
pnpm run source:check
git diff --cached --check
```

Use the retained signed .38 build for the Node command above. Run the
campaign command three times: without `MANGO_PREVIOUS_DIST`, then with it
naming signed .38 and then signed .37 `aced785645c01432c243f8eacc640aa8266feb6c`.
Each earlier build must list exactly the confirmation read its own
published scopes declare and no trace, before upgrade and after return.
Signed settings precede policy. Only test network edges see synthetic
requests.

The [manager example](docs/agents.md#with-a-known-form-receipt) uses
anonymous form views and a separately scoped MCP call. Five hosted
submissions with identical 202 bodies gave four captures, three handoffs
and zero campaign steps. One handoff was accepted, one rejected and one
uncertain. The deferred request had zero attempts. The repeated submission
had no linked capture. A new embedded view after withdrawal gave a fifth
request and fourth handoff. It stayed unknown while the response was held,
then showed acceptance without carrying over the first confirmation.
The earlier request still showed its own confirmation. A late confirmation
on the uncertain request changed the approved reread after restart while
the decision receipt stayed identical. The separate published-page
journey retained its pair checks.

Before recorded POSTs, the built Worker at `f9a77580` answered with the
only capture when one view served a capture and a silent 202. Hourly
counts at `653e9467` closed ordinary repeats but not view provenance. Its
built Worker still disclosed the only capture after a kiosk POST and a
hosted capture on one view, in either order. It did the same after signed
.38 issued a view, answered a hidden-field 202 on it and the candidate
captured. A view shown before the undo, given a .38 hidden-field 202 and
then captured, was also disclosed, as was an approval granted before the
undo and collected after it. With view provenance all of these were
unavailable. Pending repeats and hidden-field 202s in both orders, the
same reader twice and kiosk toggles were unavailable. A single-use view
and a view shown after the return were available.

On disposable D1 the Node drill covers the pending repeat in both orders,
the same-reader repeat, a kiosk POST before a capture, a silent POST after
approval and a POST committed at disclosure. A view shared by two captures
stayed unavailable after one was erased. Conflicting form and consent
confirmation times also returned unavailable. The Worker made no
confirmation handoff for any trace or silent POST. The Node drill timed
Pause, a source mismatch and each credential retirement at audit using
temporary triggers. Refusals withheld the answer and receipt. Changing the
client, consent or selector could not collect a prior approval. The seven
agent stores retained no form receipt or private transport fields. Late
refusals may leave decision and usage records. No check can recall a
dispatched answer or detect an undelivered withdrawal or changes after the
final relevant snapshot.

During [isolated return](OPERATIONS.md#isolate-delegated-confirmation-reads-and-return-to-v0539)
only the native landing-page inventory passed ingress. Collection and
signup returned 503. On the candidate the same live approval gave the same
receipt without another charge. Recorded POSTs, views, captures and hourly
counts were unchanged across the isolated switch. On a separate
installation signed .38 then served openly. It issued a view and answered
hidden-field 202s on that view and on an earlier view, adding no recorded
POST. After the return, captures on both views were unavailable, and so
was an approved read granted before the undo. A fresh view was available.
A second open .38 leg issued no view and answered one hidden-field 202 on
an earlier view. Nothing recorded it. After the documented epoch step that
view and an earlier approval were unavailable, and a fresh view was
available. Removing only the epoch condition disclosed the .38 view's
capture. Upgrading the campaign journeys from signed .38 and from signed
.37, with a return on the 0130 schema, left every view the earlier build
served unavailable. The separate stopped installation retained the signed
heads, authority, usage, audit and signup history across the switch. Fresh
and approved traces remained closed under Stop.

Both campaign cases and all four focused Node tests passed. The installed
agent door passed 3,942 of 3,942 points. The deployment specification
validated 146 migrations with 0093 at position 93, 0127 at 145 and 0130
at 146.
The unchanged budget counted 185 Playwright cases and ran 15 Node tests
with 15 passes and no skips (200/200).
The built hosted form at 1440 and 390 pixels showed that an intake keeps
the receipt from its own view exchange. One view with one POST was
available. The form reused its view to retry after a lost reply, and that
view was unavailable. These local checks cannot establish hosted
isolation, real delivery or the identity of a visitor.

## Signup confirmation evidence and return to the intake Worker

Local Worker drill recorded at 2026-12-21T09:34:45Z (`date -u`). The
intake parent `8bc24c7c45c48ff76a2ae76cc08cefa2a0318343` and confirmation
source `c13392b6b4900520334dbfbee33d956114a67073` each have one parent,
`aced785645c01432c243f8eacc640aa8266feb6c` (0.5.37). Save the complete
intake build outside the checkout before building the candidate. Keep
rer 0.2.265, the [paired read and audit files](#paired-reads-on-the-0536-baseline),
the [three exact input files](#exact-policy-intake), editor adaptations and
copy records together. Both builds already enforce exact policy intake.

Run from the seed root with the pinned toolchain and local Chromium.
Scope the saved intake dist to these commands only.

```sh
pnpm run test:campaign-results agent-confirmation.journeys.ts
pnpm run test:campaign-results agent-form-policy.journeys.ts agent-forms.journeys.ts agent-control.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/intake/dist pnpm run test:campaign-results agent-confirmation.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/intake/dist node --test operations/agent-preference-authority.test.mjs operations/agent-policy.rehearsal.mjs operations/agent-discovery.test.mjs
node scripts/verification/test-budget.mjs
```

### Public responses and private observations

Use the [owner handoff and worked calls](docs/agents.md#trace-one-signup-confirmation).
On each of `/subscribe` and a published page the first five POSTs returned
HTTP 202 with `{"status":"confirmation-required"}`. A repeat after rejection
left four pending captures, three calls at the synthetic mail edge and no
campaign steps. Only these two cases use 20 handoffs per minute to give
the second POST three seconds to reach the pacing guard.

| Local observation | Private transport | Attempts |
| --- | --- | ---: |
| Recorded acceptance | accepted | 1 |
| Definite refusal | rejected | 1 |
| Response lost | uncertain | 1 |
| Paced before handoff | deferred | 0 |
| Response still held at the edge | unknown | null |

The held response belonged to a new request after withdrawal. Releasing
it changed unknown to accepted. A later withdrawal fenced that link.
On two published pages, a pending repeat on B added no capture there.
After the new request, A retained one confirmation and B had one capture
with zero confirmations. Mixing the two pairs returned unavailable.

A late affirmative POST on the lost-response request left transport
uncertain. The approved reread returned a fresh confirmation timestamp
and the original receipt. Splitting at that timestamp gave one earlier
confirmation and a confirmation rate of 2/4 for submissions as of the read. The second
window had one confirmation and no submissions. The imported control
contributed one carried confirmation time, zero Mango link confirmations
and no owner confirmation reference (404). List carry alone cannot prove
a fresh confirmation. None of these facts establishes delivery or consent.

### Authority and retained storage

The intake Worker listed no tool for `confirmations:read`. The candidate
listed only `mango.subscribers.confirmation` for that scope. Form, report
and preference scopes alone returned 403. A mismatched installation
blocked issuance and use. Changed agent, client, consent or reference
pairs could not retrieve evidence. A renewed consent required a fresh
owner pair. Erasure closed both capture references and the preference
pair. Pause at admission or final audit and retirement of either original
or polling access at reread withheld private results and receipts.
Stop and signed withdrawal blocked fresh and approved reads after restart.
The three publication closure cases still run with independent installations
as named steps in one test, making room for the two handoff journeys.
The budget runner listed 185 Playwright cases and ran 15 Node tests
(200/200). The pinned agent door passed 3,801 of 3,801 points.

The disposable compatibility drill switches intake → candidate → intake
→ candidate on populated D1. Discovery changes with the Worker. Check
five confirmation requests, four total signup handoffs, retained opt-out,
closed publication, retired access, welcome draft, zero enrollments and
foreign keys. Preserve 0093's unsubscribe field before 0127. No migration,
backfill or mail replay is required.

For an actual undo, drain all traffic, jobs and writers, settle or reject
held reads, withdraw the scope and discard pairs. Follow the
[isolation procedure](OPERATIONS.md#exact-policy-input-and-isolated-undo)
with the intake parent. Keep Stop, signed settings before policy, original
receipts, erasures, exclusions and current storage. Never rewind, widen
access or replay work. The separate stopped drill allowed only the named
native page inspection. Ingress refused issuance, MCP and signup with 503.
On return the signed heads, retirements, approvals, usage, audit, consent,
history, cost facts and steps matched the stopped snapshot. Verify a
single serving build and fresh authority before reopening. The policy
drill also checked both inputs and the original editor bytes, then collected
one draft with its original receipt and one charge after isolation.

These local observations cannot prove hosted isolation, inbox delivery,
a visitor's identity, real provider behavior or what an upstream client
discarded. The 24-hour expiry is checked at issuance without waiting a day.

## Newsletter and welcome frequency

Local drill at 2026-12-21T10:02:17Z (`date -u`). Fetched and checked the following
parents before building with Node 22.20.0, pnpm 10.12.4 and rer 0.2.265.

- Signed 0.5.37 is `aced785645c01432c243f8eacc640aa8266feb6c`. Keep its
  complete dist outside the candidate checkout.
- The policy intake child `8bc24c7c45c48ff76a2ae76cc08cefa2a0318343`
  leads to the evidence parent `89781a98d2aa577aa12b0a930ee5d7bd099eaa9d`.
- Only the frequency work from `ca4d35bd1b12a7aef46452acdd4aa8f84357cb8e`
  on signed .37 belongs on that evidence parent. Keep its policy, audit,
  confirmation and restore files intact, along with the release metadata.

Apply the original frequency journeys to the built evidence parent for
the negative control. Repeat on the rebuilt candidate. Set the saved
dist only for the compatibility commands.

```sh
corepack pnpm@10.12.4 run test:campaign-results welcome-limits.journeys.ts welcome-safety.journeys.ts --workers=2 -g 'ordinary campaign|uncertain transport'
MANGO_PREVIOUS_DIST=/absolute/path/to/signed37/dist corepack pnpm@10.12.4 run test:campaign-results welcome-limits.journeys.ts -g 'ordinary campaign'
MANGO_PREVIOUS_DIST=/absolute/path/to/signed37/dist corepack pnpm@10.12.4 run test:campaign-results agent-confirmation.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/signed37/dist node --test --test-concurrency=1 operations/agent-policy.rehearsal.mjs operations/agent-preference-authority.test.mjs operations/agent-discovery.test.mjs
```

Use disposable installations with signed settings before policy, public
signup confirmation, native owner requests, MCP, Cron and both queues.
The sealed loopback edge records the request and drops the response.
Before any signed event, require a released lease, one attempt, no facts
and null handoff, acceptance and delivery times.

1. Pause the series with `mango.flows.pause`, confirm three readers and
   call `mango.issues.schedule` on the saved review. Two responses were
   lost and one request got a definite 400. Post a signed `processed` for
   one loss. Restart, preview and resume. The evidence parent sent a
   welcome to the unresolved reader too. The candidate sent only to the
   refused reader and recorded two frequency exits. A duplicate acceptance
   for the other loss left both exits closed. Cancelling an untouched
   future approval consumed no frequency.
2. Pause an approved two-reader issue and lose a welcome response. Call
   `mango.issues.review` on a later draft during the request and after
   restart. The parent sent the approved issue to both. The candidate
   counted one eligible, refused the stale review and froze one on fresh
   approval. Resuming the original issue kept two at approval, one eligible
   at dispatch and one recorded acceptance. A late signed acceptance
   changed only the welcome. Its occurrence preceded observation and
   neither handoff nor delivery was inferred.
3. Release both jobs together and invoke two scheduler callbacks. Check
   for one attempt and one terminal frequency skip. Review excludes the
   reader, because the unclear copy counts as possibly received. Age only
   synthetic attempt and deadline clocks past lookup and restart. Review
   now includes the reader and the unclear copy is not repeated. A signed
   delivery from two days earlier settles it. The reader stays eligible
   until they select seven days via the preference page.

Email policy currently returns 24 hours. Approval and final writes bind
the same runtime value as the checks around claim and apply the longer
reader interval. On populated D1 the shared SQL predicate excludes one
millisecond before the limit and permits equality. Also bind 48 hours,
then compare seven days against shorter and longer windows. These are
predicate checks. There is no new owner setting. The journeys cannot
time HTTP to one millisecond, force every D1 interleaving or establish
live provider behavior, capacity or hosted isolation.

### Retained .37 inspection

In `welcome-history.ts`, age an accepted issue by two days. Approve
another issue through the sponsor and lose that response. On the same
storage switch to the candidate or restart it. The older timestamp
cannot conceal the loss at review or on welcome dispatch. Verify a
frequency exit followed by an earlier-step exit. Settle the original
issue with signed events, withdraw welcome limits and require no queued
or unknown steps and no unretired runs. Hold both queues. Inspect only
the owner's eligibility result on .37. Return to the candidate and
compare step clocks, approvals, facts, costs, calls, usage and audit
before releasing. Collect the exact sponsor receipt and confirm just
two original issue requests across the drill.

Separately, the stopped authority and policy rehearsals enforce an
external ingress allowlist on .37. Only the named native inspection
passes. Check 503 on blocked traffic, unchanged signed heads and retained
evidence, withdrawal and Stop. Repeat both signup surfaces and the
[original editor and Worker input checks](#exact-policy-intake).
The two negative controls failed on the evidence parent with the extra
edge requests described above. Both passed on the candidate, including
the retained run. The focused signup, authority, receipt, suppression,
erasure, spending and frozen audience journeys passed. The budget runner
listed 185 Playwright cases and ran 15 Node tests (200/200). The extra
frequency scenarios share the existing frequency and uncertainty journeys.

Online compatibility probes and switching forward with an unresolved
send are for synthetic storage only. For actual recovery follow
[operator reconciliation](OPERATIONS.md#a-lost-newsletter-or-welcome-response).
Never replay work, widen access or rewind storage.

## Delegated welcome and retained Worker return

Use Node 22.20.0 and pnpm 10.12.4. Install frozen and build with
rer 0.2.265 and the recorded portability copies on .36. For the
previous Worker use rer 0.2.262 with the signed .35 source at
`28d6de4a146387dc022e370072a4455700b27ac3`. Keep that build's complete
`dist` outside the checkout. Supply its absolute path only to the two
welcome rehearsals. The segment journey uses `MANGO_PREVIOUS_DIST` for
its own older baseline. Leave it unset for ordinary journeys.

```sh
pnpm run build
pnpm run typecheck
pnpm run integration:check
pnpm run test:local-start retained-archive command-data --workers=1
pnpm run test:campaign-results welcome --workers=2
MANGO_PREVIOUS_DIST=/absolute/path/to/v035/dist node --test operations/agent-welcome.rehearsal.mjs
MANGO_PREVIOUS_DIST=/absolute/path/to/v035/dist pnpm exec playwright test --config tests/campaign-results/welcome.config.js
pnpm run test:campaign-results agent-dispatch.journeys.ts agent-control.journeys.ts agent-schedule.journeys.ts
pnpm run test:campaign-results agent-forms.journeys.ts agent-form-policy.journeys.ts agent-segment-subject.journeys.ts agent-subject-settlement.journeys.ts
node --test --test-concurrency=1 operations/agent-{preference,preference-authority,discovery,queues,segments,receipts}.test.mjs
node node_modules/@runeditrun/rer/cli/agent-door.mjs
pnpm run source:check
git diff --check
```

Restore drill, 2026-12-21 02:45:25 UTC (`date -u`). Both retained
archives require explicit schema acknowledgement. Compare every archived
product row and the original asset after import. Migration 0093 fills the
unsubscribe timestamp before 0127 creates the welcome counter. Expect
empty welcome tables on that upgrade. The current archive round trip
checks consent, suppressions, opt-out and content equality. An unresolved
handoff must keep its slot and a fresh claim must count exactly once.

The two-message journey waits for the persisted provider pacing deadline
before requesting each confirmation. A deferred signup can return public
success without a confirmation link. Check the loopback edge directly.

The welcome journeys use the pinned local Worker, synthetic D1 and Queues,
the native owner and paired Business protocol, public signup, signed mail
events and a loopback provider edge. The runner starts no browser. The
two-message proof checks the saved subjects and bodies, the exact scheduled
24-hour gap and one handoff each across restart and repeat callbacks.
Only disposable timestamps advance the wait and the 30-day end. An
independent campaign consumes the shared frequency window. The other
journeys cover exact review, scope and price, assignment of the native
actor, admission and daily limits, queue holds, withdrawal, retirement,
tracking, late evidence, a contact merge after enrollment, erasure and
permission exits. A missing provider price stays unknown.

The managed page journey publishes on the same installation, submits
before and after activation, replays confirmation and checks the two
intended subjects after restart and page retirement. Pending signups and
requests that predate activation stay out. Verify held cost details through
the owner approval record and collect the original receipt after approval.

Apply 0127 once to a populated .35 installation through 0126. Compare the
draft and revoked access across .36 → .35 → .36. Check integrity and foreign
keys on a separate restored backup with a retired form. In the queue drill,
withdraw Business consent and retire the page and all remaining welcome
steps before returning to .35. Require zero new handoffs on each leg.

A separate negative rehearsal saves a native starter under the earlier
Worker and switches builds against the same retained database and additive
schema. Check the old Worker cannot release paused work, the delivery
receipt survives, and retirement remains effective after a second return.
Follow [the reversal procedure](OPERATIONS.md#welcome-activation-and-return-to-v0535) for an actual
cutover. The drill does not establish live provider behavior, billing,
capacity, browser presentation or hosted recovery.

## Delegated signup pages and Worker return

Candidate preparation, 2026-12-21 03:53:00 UTC (`date -u`). Use Node
22.20.0, pnpm 10.12.4 and rer 0.2.262 with the matching door and
revocation copies. Save the unmodified production `dist` from
`007114628961ba3ffebf08b32cfbdb83986ecaab` outside the checkout.
Use the frozen install and production build for both Workers.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm run integration:check
pnpm run source:check
pnpm run check --profile first-party
node src/base/contract-docs.mjs check
diff -qr node_modules/@runeditrun/rer/modules/agent-door/conformance src/vendor/base/agent-door/conformance
node node_modules/@runeditrun/rer/cli/agent-door.mjs
pnpm run test:campaign-results agent-forms.journeys.ts agent-form-policy.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/previous/dist node --test operations/agent-forms.rehearsal.mjs
MANGO_PREVIOUS_DIST=/absolute/path/to/previous/dist pnpm exec playwright test --config tests/campaign-results/forms.config.js
git diff --cached --check
```

Start with no readers, a synthetic paired Business and a verified test
sender. The HTTP journeys use the built Worker and isolated storage. Only
network edges answer for providers. Compare discovery, decisions, receipts,
audit, anonymous reads and stale disclosures. Check one distinct signup
after two affirmative confirmations and three handoff cost facts including
a withdrawn request. Confirm suppression blocks mail and erasure removes
linked evidence. Verify a shared image still serves the second page.

The migration drill starts on 0125 with staff data and retired access.
Apply 0126 once and retain it across .35 → .34 → .35. Check integrity
and foreign keys on a restored SQLite copy. The HTTP drills use the same
storage throughout each switch. Before the return, exercise review Undo
after a subscriber opt-out and owner retirement after Business withdrawal.
Require 404 for anonymous GET, /info and POST on all three legs, retained
opt-out and counts, and no new mail. See [return precautions](OPERATIONS.md#delegated-signup-pages-across-worker-versions).
These local checks provide no browser, live delivery or hosted recovery evidence.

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

## Delegated email, discovery and return to v0.5.26

Candidate preparation, 2026-12-20 12:12:19 UTC (`date -u`). The changes from
`bb0790d8..7a83f1a9` include pages `a7551485` and the delegate work
from `daa0a86c` once. The starting release `2073fa74` already has the
settlement changes and public migration 0123.

The recorded agent door uses Base #967 at
`3964f76b29405d0099b0c2f28637044201cf0b04` with Mango’s wire adaptation.
This includes the scope checks and both queue cursors. The rer pin stays
at 0.2.223. The existing Wrangler range resolves to 4.129.1. Run
`pnpm run source:check` for edition freshness and local copy integrity.
Offline verification checks recorded bytes only. The earlier discovery
comparison against a Base checkout reported zero drift and four unrecorded
copies in `migrations/core` (0107, 0108, 0109 and 0111), giving exit 1.
These inherited files and the ignore list are unchanged. An offline pass
does not repeat that origin comparison.

Save the unmodified v0.5.26 production `dist` outside this checkout and
build the candidate with the pinned toolchain. Run the following focused
checks against local Workers and synthetic records.

```sh
node --test operations/agent-discovery.test.mjs operations/agent-queues.test.mjs
pnpm run test:campaign-results agent-control.journeys.ts agent-dispatch.journeys.ts agent-schedule.journeys.ts agent-delegation.journeys.ts agent-subject-settlement.journeys.ts cohort.journeys.ts eligibility.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/v026/dist pnpm exec playwright test --config tests/campaign-results/delegation.config.js
pnpm exec node node_modules/@runeditrun/rer/cli/agent-door.mjs
```

The queue journey follows both Older links through two empty windows
of 200 private entries each, resets the cursors independently and checks
decisions across restart. Discovery checks the same credential after
changes to owner settings and sponsor role. Mango declares only core
capabilities. A separate isolated test enables subscriptions on the copied
door. The conformance fixture enables retrospective review through the
owner route on its disposable installation so the full registry is visible.
Both delegation options default to off.

The first two-build drill deliberately presents unfinished delegated work
to .26 to verify refusal and preserves an old pre-send review. The second
cancels a partly sent test, populates a legacy stranded 429 retry from
its original row, runs the scheduled repair and reconciles an ID-less
202 through signed events. It compares the original recipient, handoff
and provider identities across the return, repeats events and checks
that no further attempt occurs. Before an actual return, follow
[the cancellation and reconciliation procedure](OPERATIONS.md#delegated-email-and-return-to-v0526).
Local tests cannot establish hosted recovery or provider delivery.

### Consent revocation timing

On the .26 build, hold Queue consumption after scheduling two readers.
Confirm another signup through the public route, then release the queue
while the sender is still paced. Hold the first marketing HTTP response
and revoke consent. With 437 ms of spacing left at release, one row had
passed the guarded eligibility check and been deferred by provider pacing.
The other reached the edge. The report showed two checks, one provider
attempt and no recorded acceptance. Waiting 650 ms after signup produced
one check and one attempt. Both runs revoked within 65 ms of arrival.

A separate test delaying revocation past the 15-second transport deadline
also produced two checks, with two actual attempts before revocation.
Neither experiment identifies the timing on a historical CI runner.
The in-flight journey waits for the stored pacing deadline before releasing
the queue and starts revocation on the first request. It requires one check,
one eventual acceptance and no further attempt across restart and cancellation.
A first check is durable even when local pacing prevents a provider attempt.

## Revision history and Worker return

Candidate preparation, 2026-12-20 16:31:25 UTC (`date -u`). Retain the unmodified
`dist` from parent `afd772eb942d1d5c53e6c4c08f1bd00ff5470bf2` outside the checkout.
Use the pinned frozen install and `pnpm build` for each build. Run the
following against the candidate from the seed root.

```sh
pnpm run typecheck
pnpm run source:check
pnpm run check --profile first-party
pnpm run integration:check
node --test operations/agent-discovery.test.mjs operations/agent-queues.test.mjs
pnpm run test:campaign-results agent-revisions.journeys.ts cohort.journeys.ts agent-dispatch.journeys.ts agent-subject-settlement.journeys.ts agent-delegation.journeys.ts agent-control.journeys.ts agent-schedule.journeys.ts eligibility.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/v027/dist pnpm exec playwright test --config tests/campaign-results/revisions.config.js
pnpm exec node node_modules/@runeditrun/rer/cli/agent-door.mjs
git diff --check
```

The Worker journey pages replaced and cancelled approvals after opt-out.
Today's edits fork after dispatch starts, so a synthetic legacy row supplies
the older retry with no first-attempt timestamp. Duplicate webhook events
must update that revision alone. The cohort journey checks erasure and
retained transport counts. The two-build drill starts on .27, reads the
cancelled sample on .28, returns to .27 for late delivery and checks .28
again on the same D1 and queues. It compares both decision histories and
original handoff identities, with only two attempts at the network fixture.
This local drill cannot establish hosted recovery or provider delivery.

## Lost schedule replies and return to v0.5.28

Candidate preparation, 2026-12-20 19:07:05 UTC (`date -u`). Keep the
unmodified build of `7396a01b6c757b42b183baee88780c2a41e19333` outside
the checkout. Use the pinned frozen install and `pnpm build` for both.
Run the revision history checks above with this drill in place of the
.27 drill.

```sh
MANGO_PREVIOUS_DIST=/absolute/path/to/v028/dist pnpm exec playwright test --config tests/campaign-results/collection.config.js
```

On .28 one schedule used the four-reader daily allowance. Collection
returned `policy_blocked` and “Nothing ran” despite four queued steps.
Compare the candidate refusal with a first refusal on an unscheduled
draft. Check history and owner evidence independently of the reply.
The drill compares original usage, calls and step identities through
replacement, cancellation and both switches. It carries a pending subject
test through upgrade, checks the approved result under new rules and
preserves Pause through return. Only the network edge is synthetic.
See [return precautions](OPERATIONS.md#missing-replies-and-return-to-v0528).

Base [#976](https://github.com/runeditrun/base/pull/976) at
`7633a7a04a52444420e7dcc7b8c3ff957c2133d9` includes the guidance from
`bb11a59e353667bcfdb0e5017078bc78ac840369`. Under `modules/agent-door`,
use `ADOPTING.md` for context. The copy record tracks that revision for
`answers.ts` (Mango reads, owner checks, no recovery writes or new access)
and `page-words.ts` (status wording only, preserving Mango’s original
measure formatting and approval summaries). The local `README.md` and
`page-style.ts` guidance adapts `3964f76b29405d0099b0c2f28637044201cf0b04`.
Keep that door’s execution, audit and policy code and the existing wire
adaptation. Check seed refusal messages and explicit next steps as well
as the table. An offline check verifies recorded local bytes only.

## Merged deletion and return to v0.5.29

Keep the unmodified production build from `98190846` outside the checkout.
Build .30 with the pinned frozen install, then run these local Worker checks.

```sh
MANGO_PREVIOUS_DIST=/absolute/path/to/v029/dist pnpm exec playwright test --config tests/campaign-results/erasure.config.js
pnpm run test:campaign-results cohort.journeys.ts agent-dispatch.journeys.ts agent-revisions.journeys.ts agent-control.journeys.ts eligibility.journeys.ts
```

The rehearsal expects .29 to log a uniqueness failure on revision, step and
contact identity during resume. Keep that store through .30, .29 and .30
again. Native and signed reports must stay private while pending. Of four
accepted readers, the merged pair retain one anonymous delivery and one
bounce. Duplicate late delivery changes only the live control once. Compare
the cancelled two-step revision, replaced revision, original commitments
and intercepted attempts through return.

The page rehearsals interrupt a deletion after a recipient page, race
two continuations and compare list and detail for 72 retained acceptances.
Expect four readers across steps on .30 and unknown when .29 erased
the original link. Check that the temporary salt leaves with the recipient
stage. See [return precautions](OPERATIONS.md#pending-merged-deletions-and-return-to-v0529).

## Draft subject tests and return to v0.5.30

Candidate preparation, 2026-12-20 22:38:01 UTC (`date -u`). Keep the
unmodified production `dist` from `e9a98cb1542788b1c040fbf53e091df96c97a4ee`
outside the checkout. Use the pinned frozen install and `pnpm build` for
both builds. Run these local Worker journeys from the candidate.

```sh
pnpm run test:campaign-results agent-subject-draft.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/v030/dist pnpm exec playwright test --config tests/campaign-results/subject-draft.config.js
```

The parent saves the content and returns a null test. Compare signed
review with native checks on the same revision for seven eligible readers.
The two-build drill retains a native test through both switches, compares
receipts and keys and verifies a conflict on the older Worker. No delivery
is attempted for these drafts. See [return precautions](OPERATIONS.md#subject-test-drafts-and-return-to-v0530).

## One newsletter week

An invented shop with 581 subscribers runs Monday to Friday through the
agent tools: two signup sources, a welcome, one issue, a follow-up to its
clickers, bounces, a complaint, opt-outs, an erasure and orders. Linux and a
C compiler are required, because Node and the built Worker share a shifted
clock. Allow ten minutes.

```sh
pnpm run build
pnpm exec playwright test --config tests/campaign-results/week.config.js
```

The run checks the counts and money against what the people in the script
did. Under the ignored evidence directory, `week-trace/trace.json` holds every
call and answer and `week-trace/report.txt` the Friday report. The provider
is a loopback server, so this proves nothing about a hosted installation.

## Delegated newsletter segments

Candidate preparation, 2026-12-21 00:09:45 UTC (`date -u`). Save the unmodified
production `dist` of `aefd3153caa3013c704f5a3ec1e675af61282917` outside
the checkout. Use Node 22.20.0, pnpm 10.12.4 and the frozen install for both
builds. Run from the candidate root.

```sh
pnpm run build
pnpm run typecheck
pnpm run integration:check
pnpm run source:check
pnpm run check --profile first-party
node src/base/contract-docs.mjs check
node --test operations/agent-segments.test.mjs operations/agent-discovery.test.mjs operations/agent-queues.test.mjs
pnpm run test:campaign-results agent-segments.journeys.ts agent-subject-draft.journeys.ts agent-segment-subject.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/original/dist pnpm run test:campaign-results agent-segment-subject.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/original/dist node --test operations/segment-return.mjs
pnpm exec node node_modules/@runeditrun/rer/cli/agent-door.mjs
git diff --check
```

The HTTP journeys use the built Worker, private disposable D1 and signed
synthetic Business access. The campaign case uses the test runner without
a browser. Ten synthetic contact records and an existing sender observation
supply the starting facts. Provider and DNS reads terminate at a loopback
edge. The separate scheduling authority commits only a future revision.
Check both the public approval evidence and the actual frozen recipient
rows, then cancel with no handoff. The return drill switches Worker modules
on the same storage and verifies the copied draft, replay, reversal,
retained reviewer Undo after an interrupted review and a
staff edit across builds.

In this drill eight readers matched the inclusion group and seven remained
after the explicit exclusion. Three passed the email estimate. A consent
category mismatch blocked approval. After that reader opted out, two
qualified. Swapping one qualifying reader for another invalidated the
previous review at the same count. After opt-out and erasure, one qualified.
Editing the segment and restoring a match raised the preview to three.
The approved population stayed at one across restart with zero attempts.

The combined journey uses four confirmed synthetic signups and a future
delegated test. Compare the report and exact recipient rows before and
after narrowing to pending readers, collecting the edit receipt, reversing
and cancelling. With MANGO_PREVIOUS_DIST it also checks the two sample
assignments and two waiting readers on .31 and again on .32. Only local
edge fixtures receive signup and sender confirmations.

These checks cannot prove production capacity, hosted recovery, the next
integrated release, real permissions, Cron latency or provider delivery.
The offline Base check covers recorded bytes.

## Approved receipts and return to v0.5.32

Candidate preparation, 2026-12-21 00:50:09 UTC (`date -u`).
Save an unmodified production build of Mango
`d2bc0df600bd49258b2735992e5c95a61c837151` outside the checkout. Use the
pinned Node 22.20.0 and pnpm 10.12.4 for both builds. The candidate takes
`@runeditrun/rer@0.2.262` (npm tarball SHA-256
`152e875591ad7f33c04b2039752db351be82cf5014455c72f97c05a2f8386f35`)
and the recorded door and revocation files from Base `rer-v0.2.262`,
peeled to `8f6d62fa569828ad87d1a920e490cfd1cd3a4f39`. The copy record
also identifies unchanged 0107, 0108 and 0111 against the reference
migrations and 0109 against Base's preserved 0.2.93 schema snapshot.
These comparisons establish byte identity only. The only new SQL to apply
is 0124 followed by 0125.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm run integration:check
pnpm run source:check
node scripts/edition-authoring/cli.mjs verify-base --base /absolute/path/to/base
pnpm run check --profile first-party
node src/base/contract-docs.mjs check
diff -qr node_modules/@runeditrun/rer/modules/agent-door/conformance src/vendor/base/agent-door/conformance
node node_modules/@runeditrun/rer/cli/agent-door.mjs
node --test operations/agent-{discovery,queues,segments,receipts}.test.mjs
pnpm run test:campaign-results agent-receipts.journeys.ts agent-subject-draft.journeys.ts agent-segments.journeys.ts agent-segment-subject.journeys.ts
MANGO_PREVIOUS_DIST=/absolute/path/to/original/dist node --test operations/agent-door-return.mjs
git diff --cached --check
```

The installed `cli/lifecycle.mjs` dispatches to `cli/agent-door.mjs` and
the package's `modules/agent-door/conformance/index.mjs`. Check all 37
conformance files against the public revision and the vendored directory.
The HTTP campaign fixture also uses the package. The queue fixture uses
the vendored protocol. In each, the person supplies the held facts by
class for receipt comparison. Audit checks compare refused calls with
empty agent facts and retained owner evidence. The built Worker imports
`src/core/features/agent-door/index.ts` and the sibling vendor copies.
Check `dist/server/index.js` for the revocation path, saved approval
trigger guard and Mango's native authority check.

The local journeys use disposable D1, synthetic signed requests and only
loopback provider edges. A report changes from zero issues to one under
the same receipt. A draft no longer available to review must give a
value-free refusal on every retry. Compare the four-reader approval with
its frozen two-reader sample and remainder, and the separate seven-reader
block with owner Activity. Check usage, event classes, approval withdrawal,
review versions and rollback of a stale discard. The return drill runs
.32 on schema 0123, applies 0124 then 0125 to the populated database and
allows only one native evidence read through an isolated .32 ingress under
Stop. See OPERATIONS.md before any real cutover. These local tests do not
establish hosted isolation, provider behavior or production recovery.

## Subscriber preferences and return to v0.5.33

Candidate preparation, 2026-12-21 01:05:36 UTC (`date -u`). Save the
unmodified production `dist` from `c7e5bbfd7f1af7da342ed53895d534a5e8273ac0`
outside the checkout first. Use Node 22.20.0, pnpm 10.12.4, frozen install
and `pnpm run build` for both Workers. Keep rer 0.2.262 with its door
and revocation copies. From .34 run the installed conformance entry point
and the focused journeys against the built Worker.

```sh
pnpm run typecheck
pnpm run integration:check
pnpm run source:check
pnpm run check --profile first-party
node src/base/contract-docs.mjs check
diff -qr node_modules/@runeditrun/rer/modules/agent-door/conformance src/vendor/base/agent-door/conformance
node node_modules/@runeditrun/rer/cli/agent-door.mjs
node --test --test-concurrency=2 operations/agent-{preference,preference-authority,discovery,queues,segments,receipts}.test.mjs
MANGO_PREVIOUS_DIST=/absolute/path/to/v033/dist node --test operations/agent-preference.rehearsal.mjs
git diff --cached --check
```

The conformance fixture uses an unavailable pair. The preference journeys
obtain real opaque pairs from native owner routes on synthetic installations
and call MCP using signed Business access. Outbound requests fail the
fixture. Compare identical totals with different sender/topic withdrawals,
missing confirmations, suppression and erasure. Check held and refused
responses, approval and review records, events, usage and audit after
restart. An approved retry must see a new suppression under the original
receipt without consuming a second use. Retiring the original access must
close the retry even with refreshed access.

The rehearsal switches .34 → .33 → .34 on one D1 through 0125 with no
migration. An opt-out on .33 must survive the return, as must Pause,
audit and withdrawal. See [return precautions](OPERATIONS.md#subscriber-preferences-and-return-to-v0533).
This local drill provides no hosted recovery or provider evidence.

## Named welcome readers

Use the [one-delegation calls](docs/agents.md#delegate-known-readers-once)
against the built .40 Worker. Keep the unmodified signed .39 build
(`37149cccc8e576b3987c3b34546200a022b1d40c`, tree
`ba6461722d466342078d6938d2636424da2ac5d3`) outside the checkout for
the [isolated return](OPERATIONS.md#undo-and-return-for-private-welcome-timing).
Keep [#984 and its audit dependency](#paired-reads-on-the-0536-baseline),
[#986](#exact-policy-intake), the separate confirmation read, rer 0.2.265
and the restore bridge. Use Node 22.20.0 and pnpm 10.12.4 for the frozen
install and both builds. Use only synthetic data and loopback network
edges. Set `MANGO_PREVIOUS_DIST` only for the indicated return drill.

```sh
corepack pnpm@10.12.4 run build
corepack pnpm@10.12.4 run typecheck
node --test --test-concurrency=1 operations/agent-preference.test.mjs operations/agent-preference-authority.test.mjs operations/agent-discovery.test.mjs
corepack pnpm@10.12.4 run test:campaign-results welcome-safety.journeys.ts welcome-limits.journeys.ts agent-confirmation.journeys.ts -g 'opt-out, provider suppression|uncertain transport|ordinary campaign|distinguish confirmation handoffs' --workers=1
MANGO_PREVIOUS_DIST=/absolute/path/to/signed39/dist node --test operations/agent-overlap.rehearsal.mjs
```

The rehearsal name still identifies its historical .38 control. For this
release verify the supplied build is signed .39 before starting.

The equal-totals journey starts with populated storage through 0127 and
applies 0130 then 0131. Before the first PUT, require the former owner
issuance path to return 404 and the retired pair input to fail under
standing and held policies. No pair can start or collect a welcome read.
Refuse mixed selectors, foreign grants and addresses. Keep a reader with
history outside the selection. In the sign-out cases, read A, B and A with
renewed access under the same delegation. Require one selection audit and
zero approvals under standing policy.

In the same journey, select 4,000 readers once. Compare distinct step-two
times at positions 1, 100 and 101 concurrently, then repeat 1. Confirm
position 4,000 has unknown history. Verify that 101 recorded copies for
reader 100 return a truncated history at the advertised per-reader limit.
Reject a 4,001st address, a normalized duplicate and a final unconfirmed reader. Check the original reference,
positions and row count again. Turn the newsletter topic off and back on
for reader 100. Position 100 must stay empty while 101 keeps its time.
Replace the selection with reader 101 alone and withdraw it. Expect only
three setting events with counts 4,000, 1 and 0.

Local synthetic measurements on 2026-12-21 UTC used the built Worker and
Miniflare D1. At 18:31 the base Worker returned 400 for 101 readers.
Selecting 100 and then one returned 200 twice but closed the first reference.
For 1,000 of 4,000 contacts, lifting the cap alone took 2,897 ms. Starting
from the input array and looking up each destination by index took 130 ms.
At 18:33, selecting 4,000 of 10,000 contacts with 320-character addresses
took 309 ms and replacing them in reverse order took 298 ms. These are
single local observations. The maximum email and hash array fits in one
1,628,001-byte binding under [D1’s 2 MB value limit](https://developers.cloudflare.com/d1/platform/limits/).
The insert uses 15 parameters regardless of the selection size. The
100-copy history limit applies separately to each read.

In the native preference center, turn newsletter off and back on. Collect
A's approved read during the withdrawal and after reversal. For B do both
changes without an intervening read. Both positions must stay unavailable
on approval collection and after restart. A third selected reader stays
available. A deliberate replacement admits all three again under a new
reference. Check that all original positions stay unavailable.
Also withdraw during final audit, change a sender and restore it, and
withdraw a separate Business consent at the same policy revision so the
unaffected manager's approval can still be collected.

Local synthetic check at 2026-12-21T16:51:57Z (`date -u`). All seven
focused Node cases and five loopback Worker cases above passed.
A separate compatibility check used the unpublished `98bb0155` build
to create two welcome pairs on disposable storage. One approved read
showed three copies before the change. The other awaited approval.
With the corrected Worker and no selection, the former issuance route
returned 404. Neither the approved retry nor the read approved after
the switch disclosed evidence. A new named selection showed the three
copies and the old pair remained refused. This negative control uses
test data only and is never an installation or recovery step.

Inventory listed 184 Playwright cases and counted 16 Node declarations
(200/200). A candidate-only run checked the isolation and return fixture.
Browser journeys and the signed .38 return drill remain separate checks.

For the wider local checks, retain the separate policy, campaign,
authority, browser and restore coverage. Use the same clean .38 build
only for the indicated commands. The earlier confirmation upgrade drill
uses a different predecessor.

```sh
corepack pnpm@10.12.4 run test:campaign-results welcome-limits.journeys.ts welcome-controls.journeys.ts agent-form-policy.journeys.ts -g 'changes after enqueue|external and monetary ceilings|Pause, resume and Business Stop' --workers=1
MANGO_PREVIOUS_DIST=/absolute/path/to/signed38/dist corepack pnpm@10.12.4 run test:campaign-results welcome-limits.journeys.ts -g 'ordinary campaign' --workers=1
MANGO_PREVIOUS_DIST=/absolute/path/to/signed38/dist node --test --test-concurrency=1 operations/agent-preference-authority.test.mjs operations/agent-policy.rehearsal.mjs
corepack pnpm@10.12.4 exec playwright test --config tests/go-live/playwright.config.js go-live.journeys.ts --workers=1
node scripts/verification/test-budget.mjs
```

## Private welcome timing

The [worked comparison](docs/agents.md#check-one-reader-against-a-welcome-step)
extends the equal-totals preference journey on a separate installation.
The fixture populates activation, campaign and copy rows without running
activation or delivery. The step report counted two queued copies, both
preferences stayed identical and confirmed, and the unordered times stayed
the same. With the plan fixed on A for 60 seconds, swapping +15 and +75
seconds reversed the answer. Only the original reader association resolves
the difference. A fresh selection rotates the whole reference. A different
consent with its own selection has unknown history without matching
activation. Another position on an approved retry and attempts to use
confirmation or preference access must reveal no schedule.

The [cutoff example](docs/agents.md#when-the-due-time-and-provider-acceptance-disagree)
uses two further populated stores. At the cutoff each step-two report
has one queued copy, one unknown handoff and zero acceptances. In each
later state there are two acceptances and zero deliveries. Swapping the
histories reverses both answers for the original planned reader. The
−45 s copy has one attempt with a lost acknowledgment. Only the later
state includes the +17.9 s occurrence, recorded 30 seconds after the
cutoff. The +36.7 s copy goes from queued to one attempt with +269.6 s
acceptance. These are synthetic history times. The built Worker dates
each MCP answer independently. The fixture checks the returned `as_of`
against each request and preserves the first observation separately.

In the existing lost-response journey, read step two around the signed
`processed` callback. Before the callback both due fields were null.
After it, only the projection showed acceptance plus 24 hours. The next
Cron stored that time and a deadline six hours later. Attempts remained
zero. The first step still had no recorded handoff or delivery time.
The approved issue retained two readers at approval, one eligible at
dispatch and one acceptance. No extra network request reached the edge.

In a separate series the reader saw the lost attempt survive retirement.
The signed acceptance left delivery unknown. A signed delivery then supplied
the independent delivery clock. Duplicate events left one attempt and the
retired child stayed skipped. Opt-out and complaint suppression now
withhold even previously visible welcome history. Verify complaints on
the native copy, suppression through the independent preference read and
the next step's zero attempts and exit. An erased reader's position must
remain unavailable after restart.

The native routes require matching signed settings before policy. Retire
access with disposable D1 triggers at admission and final audit. A copy
change on approved return withheld the result and receipt. The next read
under the same receipt saw the updated timer. Retiring the polling
credential at return also withheld the receipt. A current poll recovered
it until the original grant was withdrawn. Check Pause, Stop, opt-out
with retained delivery facts, erasure, signed withdrawal, suppression and
the absence of private results in door storage. A failed lookup marked
`outcome-unconfirmed` remained uncertain. Never replay to settle a gap.

For [isolated undo and return](OPERATIONS.md#undo-and-return-for-private-welcome-timing)
use a separate settled store. Retire the original access, withdraw the
selection and Business consent and check zero outstanding work. Allow
only the native draft inspection on .39. Require 503 for signup, issuance,
selection, MCP and collection. Compare recipient clocks, signed heads,
audit, approvals, usage, runs and facts on the isolated .40 return.
Advance and verify the epoch before reopening. Repeat withdrawal and
check old collections and access stay closed. A new selection under a
different consent must have unknown history. Never switch real work
with queued or uncertain copies. The separate retained campaign drill
holds both queues during inspection and checks the original approval
receipt and two original issue attempts.

### Independent correction to the Insights order expectation

Verify run `50780481522`, campaigns job `156707871387`, reported the
failure at `tests/go-live/go-live.flow.ts:105`. The old check assumed
acceptance always appeared first. The [Insights repository](src/core/features/insights/repository.ts)
lists the latest observation per campaign, provider and outcome, newest
first with metric ascending on a tie. The individual campaign timeline
is a different view ordered by occurrence ascending.

The SendGrid adapter dates acceptance in milliseconds. The subsequent
handoff write can cross a second boundary. The signed test event uses
that handoff time truncated to whole seconds. Its observation can thus
precede, match or follow acceptance. The built Worker check in
`tests/go-live/insights-order.ts` uses all three cases in one store.

| Accepted UTC | Delivered UTC | Expected metric order |
| --- | --- | --- |
| 12:01:06.001 | 12:01:06.000 | accepted, delivered |
| 12:01:04.999 | 12:01:05.000 | delivered, accepted |
| 12:01:04.000 | 12:01:04.000 | accepted, delivered |

Each row in the table represents one campaign with one acceptance and
one delivery. The go-live journey independently derives its two exact
expected rows from the recorded acceptance and the signed event input.
Compare the service response in its returned order, including IDs,
source, timestamps and counts. Preserve the attribution, before/after
storage and result comparisons, callback replay, archive round trip,
destination authority and restore checks. No service or dispatch order
changed.

### Scope of the evidence

These drills cannot prove hosted isolation, live provider behavior, inbox
receipt, every interleaving or recall of a returned result. A named
selection survives renewal of short-lived access under the same authority.

## Paired reads on the 0.5.36 baseline

Local rehearsal recorded at 2026-12-21T08:03:32Z, starting from
`49aa1d46e70ed0fa8aafaf9686dbf2bdc80eada7`. In a separate clean checkout
at that commit, install frozen and build with Node 22.20.0 and pnpm 10.12.4.
Keep that dist isolated. Use rer 0.2.265 on both builds.

Compare the `modules/agent-door` origin in public runeditrun/base from
`8f6d62fa569828ad87d1a920e490cfd1cd3a4f39` to #984
`1435e2eb2884e97153e736e4d038c153f3d0a8d8`. The eleven runtime files in
[Pairing and read authority](src/vendor/base/agent-door/ADOPTING.md#pairing-and-read-authority)
are exact. Include `audit.ts` from the same target because the intervening
`24e6ce5140a323c5caf5308c82c0aac4ebe01c6d` changed the pipeline and usage
lookup together. It recognizes the proved charge of one completed mutation
when collecting its receipt. Keep all other usage. The sponsor and measure
verification updates have no runtime dependency here. The changed upstream
conformance files stay pinned as acknowledged local copies. The installed
0.2.265 command uses its own conformance driver. Keep Mango's refusal facts, guidance,
events and page adaptations. After concurrent changes reconcile the copy
records per file and regenerate the staged source lock on the combined tree.

Run these checks from Mango. Scope the retained build to this rehearsal
alone. Older return drills require their own original releases.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
pnpm run integration:check
pnpm run check --profile first-party
node src/base/contract-docs.mjs check
node node_modules/@runeditrun/rer/cli/agent-door.mjs
node scripts/verification/test-budget.mjs
pnpm run test:campaign-results agent-schedule.journeys.ts -g 'daily limits'
MANGO_PREVIOUS_DIST=/absolute/path/to/original/dist node --test operations/agent-read.rehearsal.mjs
pnpm run source:check
git diff --cached --check
```

The isolated Worker uses disposable D1 and signed synthetic HTTP calls.
With matching settings, save one local draft and call
`mango.newsletter.report` with `{}`. Expect `issue_total` of 1. A different
first Business gets 409 without a head. Deliver settings for another
installation in that configuration and return to the original Worker.
Expect 401 for listing, reading, drafting and collecting. Matching signed
settings at the next revision restore the report without changing its count.
At a daily allowance of one, approve the original draft, collect with the
same arguments and key, restart and check a second draft is blocked.
Collect again and compare the complete receipt, one campaign and one charge.

Follow the [subscriber example](docs/agents.md#check-one-known-subscriber).
A new client or consent cannot use the old pair. An approved continuation
uses both the saved authority and the current credential. The tests exercise
the signed retirement receiver and separately use disposable D1 triggers
to time each retirement at the successful reread audit. The polling loss
leaves the approval usable. Original loss ends rereads. Further triggers
change the evidence or pause a report at final audit. Check for a refusal
without content, private facts, links or receipt. These triggers model
interleaving only and never ship as migrations. The isolated return test
allows only the owner's landing page inventory on 0.5.36. It checks 503
for other paths, then verifies the retained page, retirement, fresh read,
welcome draft, unsubscribe column, original receipt and foreign keys
on the matched build.

### Schedule collection and restart pacing

With an external daily limit of one, race two one-reader commitments.
Expect one review and one policy block. Collect the winner with identical
inputs and compare the operation and review. A new key for the losing
draft still gets the original refusal guidance. Verify one external
charge, a held queue until review, one handoff and a consistent audit.

Run the shared pacing journey in `tests/go-live/delivery.journeys.ts`.
The old reservation timestamp included time spent getting to the network,
which could shorten the next measured gap. A response now extends the
current slot from observation while preserving the atomic rolling budget.
Match the final confirmation response ID to the loopback edge. Check
the persisted update against response arrival on the Worker clock and
require an advance from reservation. Measure every arrival gap independently
on the edge clock, including across restart. Resume the held clock at its last value
so time before the held handoff cannot consume the next interval. Keep
the edge gap assertion and the separate open-screen checks. A restart
during an outstanding request can retain only the original reservation.
Provider latency can reduce throughput.

The local Worker portion recorded 21 requests at the synthetic edge,
including ten distinct campaign handoffs. The smallest gap was 1,334 ms
for a 1,200 ms interval. The reported 1,093 ms gap did not recur on the
original build here. This run did not exercise the browser. The installed
agent door passed 3,659 checks. The budget counted 185 Playwright cases
and ran 15 Node cases. The read scenarios share related discovery,
preference and receipt journeys with isolated installations for changes
to retained state.

### Disclosure limits

Only delivered authority can be checked. The owner selects client and
consent identifiers at issuance. Mango has no independent grant directory.
The signed MCP identity, scope and policy are required at use. Treat URL
identifiers, decision IDs, private audit, approval records and results as
sensitive. A refusal can still expose an error, decision, revision, class
and rule. An authorized caller can distinguish unavailable evidence from
available evidence. Native approval execution can retain other tools'
original results for the owner. Preference approvals keep a digest and a
continuation marker without the pair or subscriber answer. A late refusal
can leave usage, review and audit evidence. Separate native and credential
checks are snapshots. Changes after the last relevant snapshot, transient
changes between checks, undelivered withdrawals and already dispatched
responses cannot be recalled. Local tests do not establish hosted timing
or protection on an older Worker. Follow the
[isolation and return procedure](OPERATIONS.md#paired-reads-and-isolated-return-to-v0536).

## Exact policy intake

Local evidence recorded at 2026-12-21T09:11:03Z on the direct parent
`aced785645c01432c243f8eacc640aa8266feb6c` and the rebuilt candidate.
Retain the clean parent dist separately before rebuilding. Use Node
22.20.0, pnpm 10.12.4 and the unchanged rer 0.2.265 on both.

Compared public Base `modules/agent-door` at
`1435e2eb2884e97153e736e4d038c153f3d0a8d8` (#984) with
`a4296239a5b7a8d19e17061349beafafc770cedb` (#986). The store,
new input reader and adoption notes are exact. Compared the editor
against its own `8f6d62fa569828ad87d1a920e490cfd1cd3a4f39` origin.
Kept all three Mango messages about checking the original request,
decision and native record. The other adaptations, pairing guard and
mixed read checks stay in place. Upstream test files stay outside the copy.

Run from Mango with local Chromium and disposable storage. Supply the
retained dist only to this rehearsal.

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run typecheck
node --test --test-name-pattern='built Worker rechecks' operations/agent-discovery.test.mjs
MANGO_PREVIOUS_DIST=/absolute/path/to/parent/dist node --test operations/agent-policy.rehearsal.mjs
node scripts/verification/test-budget.mjs
pnpm run check --profile first-party
pnpm run integration:check
node src/base/contract-docs.mjs check
pnpm run source:check
git diff --cached --check
```

For a local owner, PUT this raw body to `/agents/api/policy` with the
native session and same origin. For a paired installation deliver signed
settings first. Put the document in the signed envelope with the matching
canonical revision digest. POST `{"policy":"<compact JWS>"}` to
`/api/rer/agent-policy`. Keep the actual bytes private.

```json
{"document":{"schema":"rer-agent-policy/1","catalogue":"rer-agent-classes/1","rules":[
  {"id":"limit","class":"money","seed":"mango","do":"blocked","max_per_day":{"amount":250e-1,"currency":"USD"}},
  {"id":"all","class":"*","do":"approval","approver":["sponsor"],"wait":"PT1H"}
],"reviewers":["sponsor"],"spend":{"none":true}}}
```

* Both inputs accepted exactly 25 written as `250e-1`, also `0`, `1`
  and `8589934592` for both `max` and `max_per_day`. Each successful
  signed response and owner head identified the SHA-256 of the entire
  original compact JWS.
* Replace the amount token with `1e-400`, `1.0000000000000000001` or
  `8589934591.9999999`, or use `"amount":9,"amou\u006et":25`.
  The isolated parent accepted all four daily examples on both paths
  (200). The candidate returned 400 `policy_document_invalid` at
  `$.rules[0].max_per_day.amount` or `$.rules[0].max.amount`, even
  with a revision digest matching the rounded or last value. No adoption
  header appeared. The saved document, revision, signed head, prior receipt,
  events, approvals, calls, usage and audit remained unchanged. The signed
  check included a pending draft approval.
* Local Chromium submitted the original textarea bytes inside the document
  wrapper for all four daily refusals and the exact exponent control.
  During [isolated undo](OPERATIONS.md#exact-policy-input-and-isolated-undo)
  the parent served only the designated native inspection. The editor,
  policy inputs and MCP returned 503 at ingress. On return the signed head
  matched. Collecting the approved draft with its original idempotency key
  yielded the same result and receipt with one campaign and one charge.

These synthetic Worker checks cannot establish what an earlier client
discarded, prove hosted isolation or exercise real signers and providers.
