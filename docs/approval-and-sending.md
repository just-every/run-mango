# Approval and sending

A newsletter leaves Mango only after a specific saved revision is approved, by an operator or by a connected agent the owner has allowed to schedule. This page covers scheduling, the approval checks, approval itself, what locks afterward, and cancellation.

## Find draft dates in Campaigns

In **Campaigns → List**, choose **All states** and **All channels** to see all draft plans. Then choose **Week** or **Month**. The list filters carry over to the drafts you see on the calendar.

Draft dates in all three views use the newsletter time zone shown on the calendar, even if **Times shown in** is set to another zone. A draft at 11:57 pm on 31 October and another six minutes later fall on different days. If a clock change repeats an hour, check the offset beside the time. For example, 1:30 am GMT-7 comes an hour before 1:30 am GMT-8 on the same day.

Each dated draft appears once and still needs approval. If the saved draft has several steps, the earliest proposed time determines its day. **Date passed** marks a day before today in the newsletter time zone. Recheck that date before relying on it. **Drafts without a date** stay below the calendar whichever week or month you choose.

**Month** includes whole weeks. Check the range beside the count to avoid counting a day twice across adjacent months. On a phone, empty days in **Month** are hidden.

Drafts on the calendar are read-only. For a handover, match the name and **Revision ID** in **List**. Open that draft to check any later steps and [confirm the saved revision and save time](./first-newsletter.md#preview-and-save). Several saves can keep the same ID. To tell whether a proposed date changed, compare it with your earlier notes.

## Schedule the send

In the draft editor, **Selected channel steps** holds the schedule. Choose **Add email step**. Each step has:

- **IANA time zone**, which starts as your newsletter time zone (see [Change the newsletter time zone](#change-the-newsletter-time-zone));
- **Local send date and time**;
- **Local send-by date and time**. The default is 23:59 on the chosen day unless the installation sets `defaultSendByLocalTime`. If the default falls at or before the send time, enter a later deadline;
- **Why this time**, a short required note.

For email, set **Delivery time basis** to **Each recipient's time zone** to use the same local send time and deadline in each recipient's zone. On a contact's page, **Email time zone** records the zone, how it was established and when. Review shows how many eligible email recipients will use the newsletter time zone because their location evidence is missing or older than 365 days. Approval locks the resolved send times and deadlines, so later contact edits do not move a queued message.

Review names any zones with less than 26 hours' notice. If the fallback count or cutoff warning changes while the confirmation is open, Mango asks you to review the updated checks and confirm again. If the selected local time has passed in any of the eligible zones, choose a later time before approval. A daylight saving conflict in any eligible zone also requires a new time.

A local time that does not exist, or occurs twice, because of a daylight saving change is rejected until you pick another. If a copy misses its deadline, look for “never sent, the send-by time came first”. A reader who left or whose contact was merged before the deadline can have a different skip reason. Mango hands over at most 10 emails a minute by default, so 1,200 readers take about two hours: leave enough time before the deadline. With Run Edit Run's mail, readers who did not confirm a subscription there get at most 200 letters an hour and 1,000 a day between them, so 1,200 take until the next day. The limit is `MANGO_EMAIL_HANDOFFS_PER_MINUTE`, under `vars` in the installation's `deploy.json`. Once Cloudflare activates the schedule, Mango looks for due steps every minute, so do not expect sends to begin to the second. First activation usually takes up to an hour. The schedule and results page shows whether a tick has actually run; approval and a configured schedule are not evidence of a send.

### Reach everybody before the deadline

Approval stops when the deadline is too early for everybody on the list and names one that is late enough. Mango never changes the time itself. This check has limits:

- **It assumes that Mango keeps running.** The time it names has half an hour to an hour and a half to spare. If the minute job stands still for longer, some people can still miss the letter. In a trial with 1,448 invented people it stood still for 90 minutes, and 46 of them missed even the time Mango had named. For a large list choose a later deadline than the one named. Mango also tells you while there is still time, as described below.
- **It assumes that nothing else is sent meanwhile.** Mail from your other tools, or mail that already left the same day, is not counted.
- **With your own SendGrid or Resend account it knows Mango's own pace only.** The account can have limits for an hour or a day. Ask your provider.

### When a scheduled letter runs out of time

Mango counts again while copies wait: how many are left, how fast they can leave from now, what the mail service took in the last hour and day, and until when it asked Mango to wait. When not everybody can be reached any more, the **Decision Desk** and the letter's schedule and results page say how many copies wait, how many would miss the send-by time and which later time reaches everybody. They also say it while the minute job stands still. While it does and letters wait, the **Decision Desk** says so as well. Nobody knows then when it runs again, so after 15 minutes in which nothing of it left, a letter whose send-by time is less than two days away is offered two days more, even when there is still time for everybody.

When the job runs, Mango prepares one email per letter and send-by time for each person who can approve campaigns. It uses your sign-in mail service (Run Edit Run, SendGrid or Resend). If that service asks Mango to wait, the notice waits too. If its reply is lost, Mango cannot tell whether the service accepted the notice and never sends it again. Owners and Admins can [check each notice in Activity](team-and-settings.md#activity-log).

A reader who leaves can still appear in the queue until Mango checks that copy. The warning leaves them out. Signing up again starts with the next approval. A [confirmed address change](agents.md#i-have-a-new-address) can keep a waiting copy for the same reader. Mango checks both addresses again before moving it. Until then the queue shows its original destination.

**Send until** only changes deadlines for copies that can still go out and whose own time has yet to pass. Check **Recipients by outcome** for each copy’s send-by time and whether it can get more time. That check covers the subscription and the move. All sending checks still apply. Activity counts the deadlines changed at the decision. Older receipts can include readers who had left. Use the outcomes to check who got a handoff and what was skipped.

To allow more time, open the page and choose **Send until** with the time it names. It needs the permission to approve campaigns, and with a second approver that person has to do it. Mango checks again when you decide. If some deadlines have passed, only the copies that still qualify get more time. If none qualify, nothing changes. The approved text and list stay, nobody gets a second copy, and whoever opted out meanwhile gets none. The activity log records who allowed it. Without that yes nothing leaves after the old time. An agent can ask you for it, and a lasting yes to scheduling letters does not cover it. When some of these readers also wait for another letter that is due soon after, Mango says how many: whoever gets this one that late is left out of the other one for good. A missed deadline stays closed for that copy, even if another reader still has time. A warning with no later time to choose tells you about copies already missed. A subject test's sample keeps the end of its test.

### Letters close together

**Another letter is near** appears when another scheduled letter waits close to this one. Whoever gets one less than 24 hours after the other is left out of the later one for good, so the check names times that keep the two apart.

Approval fixes the list of readers. Whoever signs up later starts with the next letter. A draft made from a recurring letter gets a send-by time too, and approval checks it like any other. [Prepare recurring drafts](#prepare-recurring-drafts) says which time it gets and how to give every later draft more.

After the letter, go to **Recipients by outcome** on its schedule and results page and choose **never sent: the send-by time came first**. It names everybody whose copy never left. You can download that list or save it as a segment for another letter.

When no clear answer came back for a copy, the page reads "Finished, 1 unclear". Mango does not send that copy again. "Paused: an agent scheduled this, and its permission to send or the review is missing" means that Mango waits for you: open `/agents` to see what is missing.

## Change the newsletter time zone

One time zone turns the newsletter's local times into moments: new steps, the calendar, new recurring drafts, starters, the fallback for recipient-local sends and the times an agent proposes. The owner chooses it at first set-up. An owner or admin can change it under **Settings → Newsletter time zone**, and an agent with `settings:write` can change it too. Until someone chooses, the starting value `storeTimezone` in `src/ext/config.ts` applies.

A change moves nothing that already has a time:

- Letters that are scheduled or approved keep their exact moment. The answer says how many.
- Drafts with a proposed time keep that moment and their time zone. To retime one, choose the new time zone on its review page. The clock time stays and the moment changes.
- Recurring schedules keep their own time zone, including for drafts not made yet. To move one, choose the new time zone and a first planned send, then **Update recurrence**.

Drafts without a time, and everything timed afterwards, use the new zone. The calendar and the proposed times in **List** use the new zone. Dragging a scheduled step to another day keeps the clock time shown there.

**Times shown in** at the foot of each page is a different setting. It changes how times look to you in this browser and never when a letter goes out.

## Prepare recurring drafts

Open **Recurring drafts** on a saved newsletter with one email step or no delivery steps. Choose a daily, weekly or monthly cadence, a time zone (it starts as the newsletter's) and the first planned send.

Mango prepares a separate draft 24 hours before each send, or on the next scheduler tick if the preparation time has already passed. If the planned send time has passed, Mango advances to the next future occurrence. It copies the source campaign’s active saved revision, including its audience and inactivity rule. Open **Review latest recurring draft** from the source campaign, or find the draft in Campaigns. Each draft needs its own approval.

**The send-by time follows the source letter.** If somebody chose a send-by time there, each draft gets the same length of time to send: a letter from 09:00 until 15:00 the next day gives every draft 30 hours. If the letter has no send time, or has the usual send-by time (23:59 on its day, or the installation's `defaultSendByLocalTime`), the draft gets the usual one on its own day. When that leaves less than two hours, it gets the next day's. **Recurring drafts** shows the next draft's send-by time.

Mango does not measure the list when it prepares a draft. If the time is too short for the list, approval stops and names one that is long enough. Set it on the draft, and choose a later send-by time on the source letter too, so that later drafts get the longer time. A source letter that was already sent keeps its times: duplicate it, choose the times on the copy, start recurring drafts there and stop them on the old letter. With a daily cadence, more than a day to send means that two letters can be on their way at once. **Another letter is near** then warns you at approval.

Drafts prepared before an update keep the send-by time they have.

The cadence follows the local clock. Choose an unambiguous local time for the first send. A monthly cadence uses the last day of a shorter month, then returns to the original day when possible. If the clock skips a later occurrence’s chosen time, Mango moves it forward by the length of the gap. If the time occurs twice, Mango uses the earlier instant. **Stop recurring drafts** ends future preparation. Review or cancel any already-approved sends from their own campaign pages.

## Read the approval checks

Save the draft, then read the **Approval checks** panel. Blocking items come first, each with a "Next step". Approval is blocked while any of these is unresolved:

- the name, subject, message body, preheader, sender name, From, reply-to or postal address is missing;
- the message lacks a visible unsubscribe link or the postal address, or its HTML links, plain-text links and saved links differ;
- the HTML uses a disallowed tag, attribute or inline style, hides text with its styling or colours, or a personalization token has no fallback;
- a link is not HTTPS, its host is not in the allowed link hosts in Settings, or it does not resolve (the default allowed host is your app’s own host);
- a step has no valid time zone, send time or later deadline;
- the audience conditions are invalid or no contact is eligible;
- an eligible contact's recorded consent is for a different sender name or message category;
- the draft's sender details differ from Settings, or the mail provider is not configured;
- sender authentication is not proven ("Verify your sender", "Verify email authentication");
- the sending domain has at least 1,000 delivered messages in the reporting window and complaints are 0.3% or more, or hard bounces 5% or more.

### Verify your sender

Approval needs evidence that your sender works. In **Settings**, once **Provider domain** and **DNS records** pass, press **Send the check to** *your sign-in address*. Mango sends one email from your From address through your provider. Open it; if it reached your inbox (not spam), follow its link and press **Yes, it reached my inbox**. That is all: no command line is needed.

The confirmation lasts 30 days, or until the provider's domain records, your DNS or the provider's API key change, and Mango checks the provider and public DNS (SPF, DKIM, DMARC and alignment with the From domain) again at approval and at every handoff. If the evidence is not passing when a message is due, the message waits and is retried on your reconciliation interval until its deadline. **Settings** shows each check and when it expires.

An installation can instead trust a receipt connector that reports the receiving mailbox's own authentication results; [Getting started](./getting-started.md#optional-a-trusted-receipt-connector) describes it.

## Inactivity in review

Review counts the included contacts with no past activity and the **Open-only** contacts within **Dormant**. Imported clicks count at their original times; opens never count as engagement. A move-in contact with no supplied engagement history starts their dormancy window when that move-in completes. Re-importing does not restart an earlier active window. Contacts never moved in retain the existing dormancy rule.

An Owner, Admin or Manager can use **Include open-only contacts** or clear **Exclude dormant contacts** for the draft. The saved audience shows the resulting eligible count; consent, topics, suppression and opt-outs still apply. Approval retains the exact policy and its approver in the activity log, and dispatch rechecks that approved policy. Later default changes do not alter an approved campaign.

Under **Settings → Audience inactivity default**, an Owner or Admin can change the default exclusion and its window (1–3,650 days). New drafts copy it. Saving records `audience.exclusions.v1` in the activity log. Unengaged/sunsetting rules are still owed and are not shown as implemented.

## Approve

With passing checks and no unsaved edits, press **Approve & schedule**. The page confirms "The exact saved revision is approved and scheduled." If checks fail you see "Campaign unchanged" and the blockers. Approval applies to that saved revision only, freezes the recipient list at that moment (a contact who starts matching later is not added), and is repeat-safe: approving twice creates one schedule. Before each message goes out, Mango rechecks that the contact is still subscribed, not suppressed and outside the 24-hour frequency window.

## Ask another operator to approve

The owner can turn on **Require two-person campaign approval** under **Settings → Operators**. It starts off. Once enabled, the operator who last saved a draft chooses **Request approval** on the campaign review. Other active operators who can approve receive a link on their Decision Desk and by email through the owner’s connected SendGrid or Resend account. The request shows when Mango cannot confirm the email handoff. Both links open the same saved version, including after sign-in. If someone saves again, request approval for the new version. A legacy draft whose editor cannot be identified needs a new save before it can be approved.

## Edits require re-approval

While a campaign is a draft, every save discards the previous checks, so you always approve what you last saved. After approval the revision is locked: a scheduled campaign shows previews but no editor. To change it before sending starts, choose **Edit replacement schedule**. That makes an editable copy; the approved revision keeps its schedule until you approve the copy. Once sending has started, cancel what can still be stopped, or choose **Create a new campaign from this revision**. If you change your sender identity in Settings after approving, the approved content no longer matches and its queued emails are held. No screen releases them; only the API route `POST /api/campaigns/:id/reapprove` does.

## Cancel queued sends

Open **View schedule and results**. While some recipients have not yet been handed to your provider, a **Cancel remaining sends** panel appears. **Cancel campaign**, then **Confirm cancellation**, stops every queued recipient. Messages already handed to a provider cannot be recalled, and handoffs with an unknown outcome stay visible. When nothing can be stopped, the panel is replaced by a note saying so.

> **Tip:** Use **Send a test** on the draft first. It goes only to addresses on your test allowlist and is marked as a test.

Provider pacing is shared durably by the configured provider account across campaigns,
confirmation messages and tests. Sign-in mail and operator notices keep their own lane at the
same rate, so a queue of other mail cannot lock an operator out; a `providerPerMinute` limit
still covers both lanes together. SMS consumes the actual
GSM-7 or UTF-16 segment count. Carrier limits are the provider's documented policy for
all permitted destinations; Mango never infers a carrier from a phone prefix.

`MANGO_DELIVERY_POLICY_JSON` supplies provider evidence keyed by `resend`, `sendgrid`
or `mobile-message`. Each entry requires `account`, an HTTPS provider `evidence` URL,
and `credentialDigest` (SHA-256 of the configured API credential, computed privately).
Optional `providerPerMinute` restricts the installation's existing limit further. SMS
also requires `carrierPerMinute` and `carrierScope` naming the applicable provider policy.
Changing credentials invalidates their evidence until the account binding is renewed.

Resend needs no entry here. Connect it under Settings → Sending, or give its key and
signed webhook. Resend remembers a message key for only 24 hours, so Mango does not rely
on it. Each copy is handed over once. A copy Resend clearly refused is retried within the
hour. A copy with an unclear answer is never sent again. Signed Resend events settle it,
and the campaign page lists it until then.

To let Mango also look messages up at Resend, supply `lookupWindowMs`, `scopes: ["full_access"]`, the configured `webhookId`
and `lookupHistorySince` as an ISO timestamp covering this installation's retained event
history. Resend's published standard account retention is 30 days, distinct from its
24-hour idempotency keys; Enterprise retention needs the actual account evidence.
Mobile Message documents 24-hour idempotency but no minimum numeric retained lookup
window. SMS approval therefore remains blocked until account-bound provider evidence
supplies `lookupWindowMs`; dashboard request-log retention is not sufficient evidence.
Never substitute an observed old message for a minimum retention guarantee.

An outage uses a bounded authenticated read: SendGrid scopes, Resend usage (full-access
key), or Mobile Message account balance. The probe sends no recipient message. Recovery
clears only reachability; account compliance, sender verification, source freshness,
consent and deadlines still apply. Outage notices are fenced per active operator; an
uncertain notification acceptance remains visible and is never automatically resent.

## Read an outage notice

The notice counts copies with no clear answer across the affected channel
since the day before the first failure. In **View schedule and results**,
check the current figures for each issue. A copy still in progress can go
back to waiting, for example while Mango checks a subscription.

Suppose just one issue is affected. Of six copies, three are waiting,
one is in progress and two are unclear. The raw `handoff_unknown` count
can be three because it includes the live check. The notice counts **two**.
Never resend an unclear copy. Even if the service later accepts the other
four, delivery still needs separate evidence.
