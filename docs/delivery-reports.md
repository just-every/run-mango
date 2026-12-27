# Delivery reports

Delivery counts show only what Mango recorded or what your mail provider confirmed. Anything Mango works out itself, such as the time it expects to finish sending, open counts or a forecast, is labelled as an estimate or a prediction and never added to them. A message handed to your provider is not the same as a message delivered, and the reports keep the two apart.

## Pick up an interrupted issue

1. In **Campaigns**, choose **Email** and start with **All states**. Open the campaign from the approval and match **Saved revision** before choosing **View schedule and results**. Two editions can have the same title. A replacement can have a different revision under the same campaign. If you have a report or need an earlier revision, [check the campaign and revision IDs](./agents.md#check-a-scheduled-issue).
2. Check the state first. **Sending** in the list can open as **Open · 1 unclear**. Sending work can stop while the campaign is still open. Keep it open in your handover. A list entry marked **Sent** can open as **Completed** with failures or missing records. Report **Delivered** separately.
3. Record the campaign, saved revision, time of your check, confirmed deliveries and what remains uncertain. If refresh failed or the counts disagree, reload that revision before deciding. Never combine counts from different visits. If they still disagree, tell the owner.
4. Leave the next shift a time or a reason to return. If the report gives a time, check again then. Without one, stop routine checks. Reopen the same revision if matching evidence arrives. No check requires another send.

## The campaign list

**Campaigns** lists every saved campaign with its name, channel, a plain-language summary of its audience, and a status. Each row ends with either "Next:" and the next scheduled time, or its last outcome and when it happened, shown in your newsletter time zone. The **State** filter offers All states, Draft, Scheduled, Sending, Paused, Completed, Cancelled and Failed, each with a count. The **Channel** filter does the same for channels. The filters are kept in the page address, so you can bookmark a filtered view.

## A campaign's schedule and results

Open an approved campaign and choose **View schedule and results**. The page refreshes itself every 20 seconds and shows:

- a summary of progress, confirmed deliveries, any evidence to check and any step that missed its window;
- the saved audience snapshot: candidates, excluded contacts and eligible contacts, and how many eligible contacts use fallback text;
- **Every scheduled step**, each with its send time, its state, the time remaining, and when its send window closes.

A step can be Scheduled, Sending, Sent, Cancelled, Failed, Missed, Paused or Completed, or show how many handoffs are unclear. **Sent** means at least one copy was handed to the provider. **Mixed outcomes** means the step also has failures. The page says "Only the Delivered count confirms delivery." "Missed" means the send window closed before dispatch began.

The sending schedule panel shows when the Worker last actually ran, or that no tick has been observed. Before the first tick, sending starts once Cloudflare activates the schedule, usually within an hour. A tick that becomes overdue, a failed tick and a tick blocked by restore or contact erasure are shown separately. Completion means the scheduler finished its checks; it does not confirm provider acceptance or delivery. Send windows still expire while waiting for activation.

Under each step is a list of recipient outcomes, each with a count:

- **Queued**, **Handed off**, **Accepted**, **Delivered**, **Bounced** and **Failed**;
- **No clear answer from the mail service**, for handoffs whose outcome is not yet known;
- **Skipped**, followed by the reason, such as "unsubscribed, suppressed or without confirmed consent", "had another message too recently", "no recent activity", "send window closed" or "campaign cancelled";
- separate lines for **Complaints** and **Suppressions**;
- one line for each kind of failure, with its count: a short sentence from Mango that names your mail provider, such as "SendGrid rejected the submission.", and a code. Mango does not show the provider's own words for a refusal; look those up in your provider's dashboard.

The counts are kept separate. Mango never adds them into a single success figure.

## Uncertain handoffs

The campaign page lists uncertain copies under **No clear answer from the mail service**. A copy may have arrived. Review any records from the original mail service with the owner. Keep missing answers unknown. Never send a replacement to find out.

If the original mail account is unavailable, leave the connection to the owner. Check this revision again when the owner confirms that account is back or matching evidence arrives. For the exact next check or a lost relay reply, [read the issue report](./agents.md#leave-a-handover).

Two issues can both have an empty queue, two deliveries and one failure. Read the reason for that failure. A recorded refusal means the provider declined the copy. If the lookup expired (`outcome-unconfirmed`), the failure means Mango ran out of time to establish the outcome. It counts once under **Failed**. It proves neither refusal nor delivery. Recheck that revision if new evidence arrives.

A warning about incomplete handoff records can appear even with a confirmed delivery. Keep the delivery. A gap describes the supporting records and adds no copies or failures. Older approvals and erasures can leave permanent gaps. Keep erased readers anonymous.

An uncertain message may have arrived, so it counts as received for the mailing limit: 24 hours, or the reader's own longer interval. After that the reader can get your later issues. The uncertain message itself is never sent again. A message still unconfirmed when provider lookups end shows as failed and stays on the same list.

## Where provider facts come from

Mango records delivery facts from your provider's signed webhooks and, where available, from provider lookups. For SendGrid the signed event webhook is optional: without one, each message shows **Accepted** (SendGrid took it) and never **Delivered**. To add it, point a signed event webhook at `https://<your-deployment>/webhooks/mail/sendgrid` and set `MAIL_WEBHOOK_SECRET` to its verification key; [Getting started](./getting-started.md#add-a-sendgrid-event-webhook) shows the steps. Mango verifies the signature before it reads an event. It uses these SendGrid events: processed (accepted), delivered, bounce, spam report (complaint), dropped (suppression), and unsubscribe or group unsubscribe (the recipient opted out through SendGrid). Open, click and deferred events are ignored, so a deferred message keeps waiting for a later event.

- **Delivered** is recorded only when a provider event says so.
- A hard bounce, complaint or provider suppression suppresses that address, even if Mango cannot match the event to one of its own messages. A suppressed address is excluded from every later campaign.
- An unsubscribe through SendGrid sets the address to unsubscribed, as Mango's own unsubscribe link does.
- A soft bounce is recorded on the contact and counted. Three soft bounces in a row suppress the address; a delivery to one of Mango's own messages resets the count.
- A handoff that was waiting for confirmation is settled by a signed acceptance, delivery or bounce event that names it.
- A replayed or reordered event does not change the outcome. A newer provider fact is never overwritten by an older one.

## What is not covered

Signed events have been replayed locally with a locally generated key, through the public webhook, but no live provider has delivered events to Mango yet. Confirm your own events arrive before relying on delivery counts. **Insights** lists, for each campaign, how many recipients the provider accepted and how many each kind of provider event reported, one row per outcome. Open tracking is off by default; observed click reports and optional labelled open estimates have their own sections.

> **Tip:** After your first real send, compare the **Delivered** count with your provider's own dashboard. If they disagree, check that the webhook is configured and that its signing key matches `MAIL_WEBHOOK_SECRET`.

## Signed event forwarding and receipt evidence

An existing signed SendGrid Event Webhook receiver may forward the original complete request to `/webhooks/mail/sendgrid`. Mango independently verifies the original bytes, signature and timestamp against the configured hook public key, and applies the same replay and recipient-correlation checks as a direct request. Its five-minute freshness window still applies. The relay must retain the exact body and original signature headers; parsing and re-encoding, batch filtering or splitting breaks the signature. Reliable forwarding needs durable acknowledgement handling at the receiver. [Getting started](./getting-started.md#use-an-existing-signed-event-receiver) describes the configuration and account-scope requirements.

Unmatched signed complaints, hard bounces and suppression events still block the named address. Sharing an account-wide hook therefore requires an intentionally trusted event scope; it is not automatic isolation between applications. Retransmitting the same valid event does not create duplicate delivery facts. Local signed-request checks establish this behavior, while live signed ingestion and normal cron delivery remain separate acceptance work.

SendGrid can also sign Inbound Parse requests. Those signatures authenticate received-email payloads; they do not prove delivery to another original recipient or an outgoing bounce or complaint. Mango has no Parse intake or production reply inbox, and Parse payloads cannot be posted to the outgoing event route. A future Parse receiver would store separately labelled receipt/reply evidence and need a specific trust contract before it could support sender readiness. The existing Cloudflare receipt connector does not accept Parse output as-is.

## Recipient mailbox providers

In **Insights**, **Recipient mailbox providers** splits signed delivered, bounced and complained outcomes and human clicks into Gmail, Outlook and Hotmail, Yahoo and AOL, Apple iCloud, and Other. Matching uses the exact domain of the address recorded for each send; custom domains stay Other because Mango does not infer their mail hosting. No signed email outcomes means the report states that delivery events are not connected.

Each outcome counts message recipients once, while **Human clicks** counts non-automated requests and **Clicked recipients** counts each recipient-message once. A delivery and a later complaint can both count. Known scanner requests do not count as human engagement.

Bounce reasons are **Invalid address**, **Mailbox full**, **Policy block**, **Reputation**, **Content**, or **Other / reason not recorded**. The latest signed bounce reason for each message in the window determines its category, so the category totals equal its mailbox’s bounced count. Provider-reported content and reputation bounces remain in this report even when the message’s transport outcome is Failed. Old events without diagnostic evidence appear under Other. Erased identities and their removed event details cannot be attributed to a mailbox provider.

## List growth and consent sources

Insights shows opening and closing subscribed contacts for each channel, plus the net change over a chosen UTC date range. Daily rows distinguish new subscriptions, resubscriptions, unsubscriptions, suppressions and removals. Capturing or confirming consent is shown separately and never adds a subscriber twice. Open a row’s consent version to read the retained wording and source.

Membership recording begins when this feature is installed, with the subscribed membership then as its opening baseline. The upgrade recovers older captures and confirmations from retained consent evidence and labels them as recovered evidence with no inferred membership change. Deleted or erased evidence and earlier daily membership totals cannot be reconstructed. Recovered captures use the time evidence entered this installation, and confirmations use the later of that time and the recorded confirmation. Imports count when applied here, rather than at the original consent date. Erasure removes the contact’s source links and keeps anonymous totals, which then read as evidence removed or not recorded. Dedicated kiosk and public-form resubscribe journeys are still forthcoming.
