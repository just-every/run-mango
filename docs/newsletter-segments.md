# Prepare a newsletter audience

A manager can keep a dynamic segment on Mango’s Audience desk, use its rules
in a private issue and check who qualifies by count. This example starts with
a market tag and excludes readers tagged for a break.

## Choose access once

Follow [Connect a company agent](agents.md). Ask the owner for one Business
delegation covering `segments:read segments:write campaigns:read campaigns:write`
on this installation. Refresh short-lived access for the same grant through
`rer business call app.access`. Use its MCP resource and check `tools/list`.
Keep the same agent identity. The owner sponsors the work and can inspect
each decision at `/agents`.

Each segment call has class `standard` and measure one. Autonomous policy lets
you continue directly. Review records a completed change for the designated
reviewer, who can flag it or undo the current version. Approval waits for a
person to decide that exact request. Respect limits and refusals. Stop on
Pause, Stop, revocation or loss of sponsorship. These scopes give no permission
to send, schedule, spend or change anyone’s subscription.

## Check a proposal and save it

Call `mango.segments.preview` with these arguments. Use only non-personal
business labels. Never put a reader’s name, address or ID into a rule.

```json
{
  "definition": {
    "name": "Market week",
    "inclusion": {
      "version": 1,
      "operator": "all",
      "predicates": [
        {"sourceType":"contact","field":"tags","comparator":"contains","value":"market"}
      ]
    },
    "exclusions": [
      {"version":1,"reason":"Break","predicate":{"sourceType":"contact","field":"tags","comparator":"contains","value":"break"}}
    ]
  }
}
```

Write each tag exactly as it is, capitals included. On `tags`, `contains` means
that the reader has this tag, not that a tag name contains these words. If no
contact has ever held a tag in your rules, `unmatched_tags` names it and lists
`similar` tags that exist. Correct it before you save. As an exclusion with
`contains` or `eq` it leaves nobody out; with `neq` it leaves everybody out.

Read the derived `summary` and `as_of`. The same person can meet several
exclusions. For example, if eight match, one is on a break and five more
lack eligible email, expect the following.

| Field | Example | Meaning |
| --- | ---: | --- |
| `candidate_count` | 8 | Matched the inclusion rule |
| `member_count` | 7 | Remained in the segment after its exclusions |
| `excluded_count` | 6 | Dropped from the initial eight by all email checks in the estimate |
| `eligible_count` | 2 | Passed the native email audience estimate |

`audience_exclusions` gives the reasons behind `excluded_count`. Check
`consent_scope_matches` separately. It is null when nobody is eligible. False blocks approval of the whole
selection, even if the estimate is positive. Narrow the rules to the intended
newsletter. Never relabel consent. Missing or stale sources give null counts.
Wait for current evidence. An available zero means nobody qualified.

To save, call `mango.segments.manage` with the same `definition` plus top-level
`"action":"create"` and a fresh `"idempotency_key":"market-week-1"`. Keep
`segment_id` and `revision`. Call `mango.segments.preview` again with just
`{"segment_id":"<returned ID>"}`. Check the definition and counts. Staff can
see this same segment. Existing lists and staff selections remain available
through `mango.audiences.list`. The creating agent keeps
control under the same sponsor and installation. The owner can explicitly
delegate one segment as described below. A staff edit takes precedence.

## Hand one segment to another agent

Suppose the weekday manager created **Market week**. The weekend editor
needs to add a guest condition and prepare a private issue. A matching
name, sponsor or set of scopes does not transfer the segment.

1. The weekend editor uses its own Business grant on the same installation.
   For this job request `segments:read segments:write campaigns:write`.
   Add `campaigns:read` for separate draft review. Preview the proposed
   market definition above with `mango.segments.preview`. Give the
   sponsoring owner the successful decision ID from
   `_meta["com.runeditrun/decision"].id` and the agent ID privately.
   No access credential changes hands.
2. The owner checks the agent and decision at `/agents`. In
   **Settings → Newsletter segment handover**, choose Market week by ID.
   Confirm the creator and current revision. Pick the matching proposal
   and check the listed actions. Select **Delegate this revision** once.
   Share the segment ID and handover ID privately with the editor.
   If the reply is lost, refresh and check recent owner decisions first.
3. The editor calls `mango.segments.preview` with
   `{"segment_id":"<market ID>","handover_id":"<handover ID>"}`.
   Check the rules, exclusions, counts and consent scope. To include guests
   while retaining the break exclusion, call `mango.segments.manage`.

```json
{
  "action": "edit",
  "segment_id": "<market ID>",
  "handover_id": "<handover ID>",
  "revision": "<inspected revision>",
  "definition": {
    "name": "Market week",
    "inclusion": {
      "version": 1,
      "operator": "any",
      "predicates": [
        {"sourceType":"contact","field":"tags","comparator":"contains","value":"market"},
        {"sourceType":"contact","field":"tags","comparator":"contains","value":"guest"}
      ]
    },
    "exclusions": [
      {"version":1,"reason":"Break","predicate":{"sourceType":"contact","field":"tags","comparator":"contains","value":"break"}}
    ]
  },
  "idempotency_key": "weekend-market-edit-1"
}
```

Preview again with both IDs. If the returned revision matches the edit
and the selection is right, call `mango.issues.draft` with the new revision.

```json
{
  "audience_id": "<market ID>",
  "segment_revision": "<new inspected revision>",
  "handover_id": "<handover ID>",
  "subject": "Saturday market",
  "body_html": "<p>The guest stalls open at nine.</p>",
  "idempotency_key": "weekend-market-draft-1"
}
```

Check `state` is `draft`, `scheduled_at` is null and the audience ID and
eligible count match your intent. Keep the receipt. Review the copy with
`mango.issues.review` under separate campaign access. For a private
newsletter draft that already exists, pass its `campaign_id`, the three
selection fields and a fresh key to change only the audience. The copy
keeps its rules even when the live segment changes. An empty count is
possible. No reader list, scheduling or sending right comes with this job.

The original proposal limits the handover. A read-only proposal stays
read-only. Each use needs the same agent, client, consent, sponsoring owner,
Business and installation, with current `segments:read` plus the scope for
that operation. A new short-lived assertion for this grant can continue.
The company policy and limits still apply. For a held operation, wait for
the decision at `/agents`. For a lost response follow the recovery steps
below with the unchanged handover ID. Never assume a refusal means an
earlier write failed.

The owner can **Withdraw handover** or replace it with another proposal.
Check the recent decisions and verify the former ID no longer works.
Withdrawal blocks held work and receipt collection under that ID. It
leaves previous versions, campaign copies and independent campaign access
intact. To undo an edit first, the editor can use `reverse` with the same
handover ID and latest revision only for its own most recent change.
The creator retains retirement and restoration. A creator change, staff
edit, review Undo or retirement ends the handover. Restoration does not
revive it. Pause suspends access. After Stop, consent withdrawal or agent
revocation, stop work and ask the owner to reconcile the native history.

## Check the private draft and a change

Call `mango.issues.draft` with the saved selection.

```json
{
  "audience_id": "<segment_id>",
  "segment_revision": "<revision>",
  "subject": "Market this week",
  "preheader": "Saturday stalls",
  "body_html": "<p>The winter market opens at nine.</p>",
  "idempotency_key": "market-draft-1"
}
```

Call `mango.issues.review` with `{"campaign_id":"<saved campaign ID>"}`.
Check `audience.id`, `audience.eligible_count`, tracking and blockers.
This issue has no send time. If another reader gains the market tag,
preview and review again. Their eligibility still depends on recorded
consent, opt-outs, suppressions and other current checks.

To include guests, change the inclusion operator to `any` and add a second
tag condition with value `guest`. Preview that definition first. Call
`mango.segments.manage` with `action` set to `edit`, the original `segment_id`,
its current `revision`, the full replacement `definition` including exclusions
and a new idempotency key. Nested `groups` can combine `all` and `any`.
See the tool schema for typed properties, channel or topic consent,
email status, clicks and order counts with lookback days.

Preview the new segment and review the original draft. When
`audience.rules_changed` is true the draft still counts its earlier rules.
To adopt the edit, pass just `campaign_id`, `audience_id`, the **new**
`segment_revision` and a fresh idempotency key to `mango.issues.draft`.
Review again. Content, timing and tracking choices stay intact. An already
approved revision keeps its frozen recipient set. New matches cannot join
it. Current eligibility can still remove readers before handoff.

## Check a subject test on a segment

For a private [subject test](agents.md#propose-a-subject-test), use the
same inspected ID and revision with the content, a trackable link and a
fixed time. Choose click tracking explicitly. To change only the audience
later, omit `subject_test` and check the saved test in review. To replace
only the test, pass the campaign ID, the complete test and a new key.

For example, four eligible readers at 50% give two sample readers and
two in the remainder. With two subjects, check for one reader per arm.
If the owner separately [delegates the test](agents.md#delegate-a-subject-test-or-allow-retrospective-review),
approval freezes all four assignments. Even if an edit drops the segment
preview to zero, the approved revision still uses its copied rules.
Check `mango.newsletter.report` with `reports:read` for the original
revision, variant counts, waiting remainder and decision. An opt-out
can still block handoff. Reversing the edit cannot restart the test.

## Recover or reverse a change

After a lost reply, keep the exact request and key. Inspect the segment,
draft receipts and owner Activity first. A permitted replay with identical
arguments can return the original receipt within the door’s 30-day window,
even after a later edit. Never use a fresh key to discover an outcome.
A refusal on retry leaves the earlier outcome unresolved.

For an unwanted change, call `mango.segments.manage` with `action` set to
`reverse`, the exact `segment_id` and current `revision`, and a fresh key.
This reverses only the latest change. Use `retire` with the same fields
to take a segment off the desk. Keep its receipt. Preview by ID still
shows the retained rules. Reversing retirement restores that ID and
recomputes membership on the next preview. Reversing creation retires it.
A conflicting revision or a staff change requires a fresh inspection with
the owner. Never restore erased records or change a schedule to recover a
segment. Discard an unwanted private draft separately.
