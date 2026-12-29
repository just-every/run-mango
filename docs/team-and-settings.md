# Team and settings

A Mango deployment is run by operators who sign in with one-time email links. The original native owner remains Owner; other existing operators and new invitations start as Admin until the Owner assigns a role in Settings.

## Roles

The Owner selects each operator's role under **Settings → Operators**. Changes apply on the next request and are recorded with the acting operator and time.

| Role | Current newsletter access |
| --- | --- |
| Owner | All product controls, role assignment and installation authority. |
| Admin | Newsletter operations, contact import/export/erasure and team management; cannot remove an Owner or manage a billing-bearing sending connection. |
| Manager | Drafts, tests, approval, pause/resume, segments, forms and integration credentials. |
| Author | Drafts, templates and forms; configured-destination tests and approval requests. Cannot approve, activate or dispatch marketing. |
| Analyst | Reports and campaigns; contact email and phone masked unless the Owner grants unmasked details. |
| Support | Masked contact lookup and history; records channel opt-outs and erasure requests, never subscriptions. |

Only Owner and Admin can export contacts or erase them. Support's erasure request waits for an Owner or Admin to fulfil it. Role assignments are authentication authority and are excluded from portable data archives; a restored installation retains its own native owner. Historical operator profiles and role-change audit entries remain attribution only.

Flow activation, sending-provider connection controls and installation erasure are not yet available to every role. CSV exports are restricted to Owner and Admin, except the sponsor report. Manager and Analyst can download that too, because it holds only the issue, the sponsor and a number of clicks.

## Activity log

Owner and Admin open **Settings → Activity** (the **Activity** entry in the menu) to see what was done, by whom and when. It lists drafts saved, approval requests and approvals, pauses, resumes and cancellations, imports, audience and account exports, consent entered by hand, opt-outs, erasures, role changes, sender checks sent and confirmed or not, signup and kiosk form changes, an hourly summary of refused public signups (counts by form and reason, never addresses) and every integration call, newest first. Where a company agent scheduled an issue, the entry and the issue's own page name the person who approved it, or say that company policy allowed it.

To check a [staff deadline notice](approval-and-sending.md#when-a-scheduled-letter-runs-out-of-time), enter `send-by-notice` in **Action** and press **Apply filters**. Each row shows whether an email is waiting or the mail service accepted or rejected it. Acceptance does not confirm delivery to a staff inbox. If Mango cannot tell whether the service accepted it, the CSV shows `handoff-unknown` or `uncertain` in **Detail**.

Filter by operator, agent, action, object (a campaign, revision or contact reference) and date, then press **Export CSV** to download exactly the filtered view. Cells that a spreadsheet could read as a formula are kept as text. You cannot edit entries. They stay after an operator is removed, with that person's name. An erased contact's entries are anonymised. Authors, Managers, Analysts and Support cannot open the screen. What a company agent did, a saved draft among it, stands under the agent's own name.

## Invite an operator

An Owner or Admin uses **Operators** in Settings: enter the person's address in **Operator email** and press **Add operator**. Mango emails an invitation. The person must open it and press **Confirm** before they have access, and until then the list shows "Invitation pending". If the address already has access, Mango tells you so.

## Remove an operator

Press **Remove** next to a name, then **Confirm removal**. Removal revokes that person's active sessions, and the campaigns, approvals and other history attributed to them are preserved. Integration credentials belong to the connected application, so one that person created keeps working: revoke any they could still use under **Integration credentials**. Removing someone with a pending invitation cancels the invitation, and its links stop working. If you remove yourself, you are signed out immediately.

Two protections apply:

- The owner created at setup, the address in `OWNER_EMAIL`, is marked "Setup operator". Only they can remove their own access.
- Mango will not remove the last active Owner. Assign another active operator the Owner role before removing or downgrading that Owner.

Removing an operator revokes their open sessions and unused invitation and sign-in links. Campaigns, saved revisions, approvals and audit entries retain their attribution. On your own computer no invitation or sign-in email is sent; deploy Mango to send them.

## Sign in with an email link

There are no passwords. Go to `/signin`, enter your address and press **Email sign-in link**. If the address has access, a link is on its way; the page says the same thing either way, so it does not reveal who has access. Open the link and press **Confirm**. Opening the link alone signs nobody in, which stops mail scanners from using it up.

An owner can also sign in without email. When signed in, open **Settings** and choose **Owner key**, then press **Make an owner key**. The page shows a 32-character key once, so keep it in your password manager. On any day after, on any device, open `/signin`, choose **Sign in with your owner key** and paste it; case, spaces and dashes do not matter. A new key ends the old one, and a key works only while its holder is an active owner. A sign-in lasts 30 days.

By default a link works once and expires after 15 minutes, and a session lasts 7 days. Requests for links are rate limited, and the page shows "Too many requests. Try again later." when you hit the limit. **Sign out** is in the main menu.

On a deployment, if sign-in mail never arrives, correct the mail connection in Configure and check the provider’s sender verification (see [Getting started](./getting-started.md#if-sign-in-email-does-not-arrive)), then request a fresh email. Managed sign-in uses the RER relay separately from newsletter mail. Locally, `rer dev` and its private `RER_OPEN` development entry open a native owner session without email. Local development exposes no captured-mail page; the development key is not an emailed one-use sign-in link.

## Your own agent

The Owner makes a key for the agent on their own computer under **Settings → Your own agent**. No Business account and no mail set-up is needed. A key can **Look only** or **Look and work**, ends after 30 days unless the Owner chooses another time, and can be stopped at any moment. No key sends an issue. See [Let the agent on your own computer in](./agents.md#let-the-agent-on-your-own-computer-in).

## Sender identity

Settings has a **Sender identity** panel with **Business display name**, **From email**, **Reply-to email** and **Physical postal address**. Press **Save sender details**. Every email carries these details, and the postal address goes into the footer. The first three are required to save. The postal address may wait: without it you can write, preview and approve-check drafts and build your list, while sending, hosted signup and landing-page publishing wait for it, and the review, Settings and the signup form say so. The environment values `MAIL_SENDER_NAME`, `MAIL_REPLY_TO` and `MAIL_PHYSICAL_ADDRESS` only provide the starting values; once you save, the saved identity is what counts. Hosted signup will not work until a complete valid identity, postal address included, exists, whether saved here or supplied by those environment values. Until a sender profile is saved (or the environment supplies a complete identity), signing in opens **Set up your sender identity** instead of the app; save your details there to continue. A draft written before the postal address was saved takes it from Settings on its next save.

Changing these details clears the current sender authentication evidence, and campaigns must then match the new identity. Existing drafts keep what they were created with, so update their sender fields to match. An approved campaign keeps its original identity but must still match Settings before it can send, so avoid changing the identity while a campaign is scheduled.

The same panel shows **Email authentication**: one of "Sender check passed", "Sending requirements not met", "Sender check unavailable" or "Sender check failed", with rows for **Provider domain**, **DNS configuration** and **Observed message authentication**, including when each was observed and when it expires. Press **Check again** to refresh. How to produce the observation is in [Approval and sending](./approval-and-sending.md).

> **Tip:** Save your sender identity before you create your first draft. New drafts start with these details filled in.

## Open estimates

Open estimates are off by default and enabled explicitly in Insights. While an approved email campaign has unsent work, Mango blocks changes to this setting. Finish or cancel that work before changing it, so the setting cannot add tracking after approval. Open estimates remain privacy-sensitive estimates and never establish delivery or revenue.
