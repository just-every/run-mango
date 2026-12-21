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

Read the derived `summary` and `as_of`. The same person can meet several
exclusions. For example, if eight match, one is on a break and five more
lack eligible email, expect the following.

| Field | Example | Meaning |
| --- | ---: | --- |
| `candidate_count` | 8 | Matched the inclusion rule |
| `member_count` | 7 | Remained in the segment after its exclusions |
| `excluded_count` | 6 | Dropped from the initial eight by all email checks in the estimate |
| `eligible_count` | 2 | Passed the native email audience estimate |

Check `consent_scope_matches` separately. False blocks approval of the whole
selection, even if the estimate is positive. Narrow the rules to the intended
newsletter. Never relabel consent. Missing or stale sources give null counts.
Wait for current evidence. An available zero means nobody qualified.

To save, call `mango.segments.manage` with the same `definition` plus top-level
`"action":"create"` and a fresh `"idempotency_key":"market-week-1"`. Keep
`segment_id` and `revision`. Call `mango.segments.preview` again with just
`{"segment_id":"<returned ID>"}`. Check the definition and counts. Staff can
see this same segment. Existing lists and staff selections remain available
through `mango.audiences.list`. Only the creating agent under the same sponsor
and installation can manage its own versions. A staff edit takes precedence.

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
