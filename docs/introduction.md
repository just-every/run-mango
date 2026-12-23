# Introduction

Mango is a self-hosted newsletter desk. You run it yourself: on your own computer to look around, and on your own Cloudflare account to send real mail. Someone on your team writes each issue and approves one exact saved version of it, and only then does Mango send it. An AI agent you connect can do some of this work, only as far as the owner allows; see [Connect a company agent](./agents.md).

This documentation describes what Mango does today, including the parts that are not finished (see "What Mango does not claim" below).

## How a newsletter moves through Mango

1. **Collect.** Subscribers arrive through the hosted signup page at `/subscribe`, through a CSV import, or when you add them by hand with the permission they gave you. Mango records the consent evidence for each person. People who sign up confirm by email first unless an owner turns that off, and nobody receives a newsletter until their consent counts as confirmed. You can collect subscribers before, after or alongside writing. See [Signup and consent](./signup-and-consent.md) and [Importing contacts](./importing-contacts.md).
2. **Write.** In the app, open Campaigns, choose New campaign, then Blank newsletter. You write a subject, a preheader and the message, and choose who should receive it. Saving a draft never sends anything. See [Write your first newsletter](./first-newsletter.md).
3. **Approve.** You review the saved draft, read the approval checks, and approve it. Approval applies to that exact saved revision. See [Approval and sending](./approval-and-sending.md).
4. **Schedule.** Each send in the draft has a local date and time in your newsletter's time zone and a send-by deadline. The **Approve & schedule** button approves the draft and schedules those sends in one step.
5. **Deliver.** Mango hands each message to your mail provider and reports what the provider confirms back. See [Delivery reports](./delivery-reports.md).

## What approval-first means

- Creating, editing and saving a draft grants no permission to send.
- Approval is tied to one saved revision. After approval that revision is locked. Until sending starts, **Edit replacement schedule** makes an editable copy, which needs its own approval.
- Approval re-checks everything at that moment: consent, opt-outs, suppressions, links, sender identity and sender authentication.
- Mango checks eligibility again right before each message is handed to your provider, so an unsubscribe that arrives after approval still stops that message.
- Mango does not send a newsletter on its own initiative. Each one needs an approval, from an operator or from a connected agent the owner has allowed to schedule.

## What you need

To try it locally, run the one-line start in [Getting started](./getting-started.md) (`curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-mango`; Git is required, and rer brings Node and pnpm). The pinned rer then manages this project's exact Node, pnpm and the locked dependencies. Open the private `RER_OPEN` development entry in your browser to start a native local owner session without email. This entry carries a private dev key; it is not an emailed one-use sign-in link. No captured-mail page is exposed. A local copy can write drafts, import contacts and show the signup page, but confirmation email requires a hosted installation with configured mail and local copies cannot send real newsletters.

To send real newsletters you need:

- a Cloudflare account that you control (Mango creates a Worker, a D1 database, an R2 bucket and a Queue in it);
- an account with a mail provider, SendGrid or Resend, with a sending domain you can verify;
- a physical postal address, which every email carries in its footer;
- a public HTTPS address for the deployment.

Managed hosting supplies sign-in and subscription-confirmation mail through Run Edit Run. A Mango deployed by your Business can send newsletters through it too, once you turn on mail to customers and prospects. Otherwise newsletters need your own separate SendGrid or Resend marketing connection and verified business sender.

If upgrading an existing installation, back up first and run `rer build` before making a fresh post-upgrade export. Add each website that embeds your signup form under Audience → Allowed embed origins; existing forms in iframes stay blocked until you allow their origins.

Mango also has optional commerce, SMS and AI modules. They are off by default and a newsletter needs none of them. [Going live](./going-live.md) covers turning on text messages and a store's events.

## What Mango does not claim

The repository records local tests and some earlier checks on disposable installations. It does not claim production readiness, inbox placement or deliverability, live provider webhook verification, or a complete backup and restore. Where a page in these docs touches one of those limits, it says so plainly.

## Where to go next

Start with [Getting started](./getting-started.md). Then [write your first newsletter](./first-newsletter.md), and read [Backup and export](./backup-and-export.md) before you rely on Mango with real subscribers.

> **Tip:** Run Mango locally first. You can write a draft, try the signup page and rehearse a contact import before you touch Cloudflare or a mail provider.
