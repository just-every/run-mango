# Signup and consent

Mango hosts a public signup page for your newsletter and records evidence of each person's consent. A person is only subscribed once they confirm by email. This page describes what the page does, what Mango stores, and the protections around it.

## The hosted signup page

Your signup page lives at `/subscribe` on your deployment. In the app, open **Audience** and find **Hosted form and embed**. It shows the public form URL, an **Open hosted form** button, the exact consent text, and an iframe snippet you can copy with **Copy embed snippet** to place the form on your own website. Allow that website’s exact origin in the signup settings first. The persisted origin allowlist starts empty; another website cannot frame your signup page until you explicitly allow it. After upgrading from 0.1.0, add each existing embedding website under **Audience → Allowed embed origins** or its iframe will remain blocked. An origin includes its scheme, host and any non-default port, not a path or wildcard. The snippet is one line of HTML, with your own deployment's address in `src`:

```html
<iframe src="https://news.example.com/subscribe" title="Subscribe to the newsletter" width="100%" height="960" style="border:0"></iframe>
```

The height shows the whole form on a narrow phone. Code you copied earlier with `height="560"` keeps working, but visitors scroll inside the frame to reach the button. Change it to 960 there.

An agent can do this for you. It reads the snippet as `website_form` in `mango.setup.status`, and allows your website and sets the newsletter frequency with `mango.settings.signup_form`. See [Put the sign-up form on the company's website](agents.md#put-the-sign-up-form-on-the-companys-website).

Two things must be in place first. Your sender identity must be fully saved in Settings; until it is, signup answers with an error and stores nothing. And the page shows how often you will write, taken from **Newsletter frequency** under **Signup-form settings** on the same Audience page (default "Occasional newsletters"). Changing it affects new requests only; people who already consented keep the exact wording they accepted.

## Desktop exit-intent popup

In **Audience → Hosted form and embed**, add the storefront under **Allowed embed origins**, enable the desktop exit-intent popup, and set how many days it should stay hidden after dismissal. Save signup settings, then use **Copy popup script** to install the script on the storefront pages where you want it to run.

The popup opens when a desktop mouse pointer leaves through the top of the page. Visitors can close it with **Close** or **Escape**. The browser remembers a dismissal for the chosen number of days. After an accepted submission it keeps the popup hidden on that storefront while its site data is retained. Clearing site data resets that preference.

The popup uses the hosted form's newsletter disclosure and always requires email confirmation. Visitor verification is on by default. Configure both Turnstile keys to accept popup signups, or have an Owner or Admin turn off verification for the popup in signup settings. Mango records that change in Activity. Removing an allowed origin or disabling the popup blocks new loads and submissions there.

Mango records the capture as an exit-intent popup and keeps the storefront origin with the consent evidence. Existing installations start with the popup disabled and keep their saved hosted-form settings and allowed origins.

## Signup landing pages

In **Audience → Signup landing pages**, choose a lead magnet, waitlist, giveaway, event signup, or product launch. Give your page a title, a URL slug, a description, a privacy-policy URL, and an image for the page and social shares. Attach a PDF up to 10 MB for a lead magnet. The other templates can also include a PDF.

Publish and open the link shown in Audience. The page uses your saved sender identity and newsletter frequency. It opens at `/join/<slug>` on your deployment's public origin. If Cloudflare serves your Worker on a custom domain, configure that HTTPS origin as Mango's `MANGO_PUBLIC_BASE_URL`. Set up the verification widget for the same hostname. Verification is enabled by default. An Owner or Admin can explicitly turn it off while publishing.

The visitor accepts the newsletter disclosure and confirms by email. Mango records the landing-page URL as the consent source. If you attached a PDF, the confirmation result links to it during the confirmation link's validity period. **Unpublish** closes both the signup page and access to its download. For a replacement after removal, choose a new slug.

A [delegated manager](agents.md#open-a-newsletter-signup-page) can revise a live page they created and publish that revision under company policy. These pages require visitor verification and email confirmation. A page marked **on hold** is closed for the moment: agents are paused, or the company policy changed or was not renewed since the page was published. Visitors read that, with HTTP 503, so a search engine takes it as temporary. `mango.setup.status` names the page, the reason and what brings it back. A page that was withdrawn or never existed answers 404. Use **Unpublish** to retire it permanently, including while the agent is paused.

## What a visitor sees

The hosted email form shows one of two headlines. It asks for an email address, an optional name, and a required checkbox reading "I agree to receive email newsletters from" your sender name, "I can unsubscribe at any time." The button is **Request confirmation**.

Under the default double opt-in mode, Mango then sends one confirmation email. Opening the link only shows a page with a **Confirm subscription** button; the person is not subscribed until they press it, so mailbox scanners and link previewers cannot subscribe anyone. A link works once and expires after 30 days. Until confirmed, a new contact is "pending" and receives no marketing. A returning unsubscriber keeps their restricted state until confirmation, even when this form uses single opt-in. An Owner or Admin can choose single opt-in for future hosted or kiosk captures in Settings → Opt-in. A new eligible person then subscribes with the saved affirmative evidence and receives no confirmation email; repeating a subscribed address changes nothing. The acknowledgment stays generic in every mode.

When Mango sends through a Business tool's Run Edit Run relay sender (`MAIL_SUBSCRIBE_SITE_KEY` deployed), the relay sends that confirmation in its own words, with its own **Confirm** page, and only after the owner has proved the Business's domain. Mango marks the person confirmed within a few minutes of their pressing it. The relay checks every visitor first, whoever they are. A visitor who passes reads the usual sentence at once, and Mango asks for the email afterwards. If the check cannot be made, the form asks everybody to try again later. The relay sends no new confirmation to an address it already lists as confirmed, and Mango logs such a refusal (`mango.relay_mail_refused`). When the relay also sends your newsletters, Mango gives it each unsubscribe within a minute, so the person can sign up again. With SendGrid or Resend for newsletters the relay does not hear of the unsubscribe, and that person cannot resubscribe through its form.

## What Mango records

Each consent record on a contact (Audience, then the contact) shows:

- the sender name, message category (`newsletter`) and frequency wording shown at signup;
- the capture method (`hosted-signup-form` or `landing-page`), the capture source (your signup page URL) and the consent version;
- the exact consent text and the time it was given;
- the capture IP address, and the confirmation time and confirmation IP address;
- whether it is confirmed, awaiting confirmation or single opt-in. The destination jurisdiction is stored as "Not provided" for hosted signups.

## Unsubscribing

Every marketing email carries a visible **Unsubscribe** link. It opens a "Confirm unsubscribe" page, and pressing **Unsubscribe** opts the person out. Opening the page changes nothing. Links stay valid for a year. An opt-out is applied before the request is acknowledged, and Mango checks it again right before each message is handed to your provider. Imports never reverse it. Signing up again changes it only after a fresh confirmation.

## Managing marketing preferences

The **Manage marketing preferences** link in a marketing email opens the reader's page without a sign-in. A reader can skip individual email topics, choose an offered frequency limit, edit the profile fields you make available, pause marketing for 30, 60 or 90 days, or unsubscribe from all marketing email and SMS. Changes take effect when the reader confirms them. The original consent remains on record, and a topic choice cannot create new consent. Use the campaign's **Consent message category** to select its topic.

In **Settings → Subscriber preference center**, an Owner or Admin can offer weekly or 30-day email limits and expose the display name or selected text properties. Removing a frequency choice keeps any limit a reader already set. A pause applies to marketing on both channels, and the reader can end it early. Campaign reviews and dispatch use current preferences. After two contacts merge, links sent before the merge expire and the surviving contact keeps the more restrictive preferences.

## Resubscribing

A person who unsubscribed can use the hosted form, an embedded copy, a popup, a landing page, or a shared kiosk to request a new confirmation email. The address stays unsubscribed until they press **Confirm subscription** in that email. Only that confirmation email can reach them in the meantime. Mango records the request, confirmation attempt and confirmed return in contact history, and Insights counts the return as a resubscription.

## Offer a downloadable guide

In **Audience → Hosted form and embed → Signup guide**, choose a PDF up to 5 MB and select **Publish guide**. The hosted email form shows the guide and asks readers to give email consent first. They can add their given and family names on the next screen or leave both blank.

The guide offer always requires explicit email confirmation, even when ordinary hosted email signup uses single opt-in. After the reader presses **Confirm subscription**, the same page offers the private PDF. The download is available until the confirmation link expires 30 days after it was issued. A confirmed resubscription can unlock the same guide again using the existing entitlement.

Replacing or withdrawing the offer changes what new visitors see. Confirmation requests already sent keep the guide they offered. If a contact erasure removes the PDF itself, Mango withdraws that offer and its download links stop working. The guide appears on the hosted email form when kiosk mode is off.

## What signup will not do

An already subscribed address gets the same acknowledgment and no mail. A suppression caused only by the recipient's unsubscribe can be resolved by their new confirmation. Hard bounces, complaints, owner suppressions and unknown suppression reasons never receive confirmation mail through this path. A legacy erasure restriction whose original reason is no longer known also stays blocked.

Every valid request has the same acknowledgment regardless of the address's state, confirmation allowance or provider outcome. Mango sends it before it looks at your list, so it also takes the same time for everybody. A fourth confirmation request in the same UTC day sends no further mail. The operator can see refused requests and delivery problems in contact history.

## Spam protection and limits

Mango stores accepted-signup allowances durably, so restarting does not reset a window. Settings → Signup allowances shows the active level, floor, ceiling and any next-window change:

- challenged traffic has its own 1,000 accepted signups per UTC hour and 100 per UTC minute;
- unchallenged traffic has a separate pool at those same floors, so it cannot use challenged capacity;
- each ordinary network has one count of valid addresses per UTC hour: an unchallenged request is admitted below 30, and a verified request below 120 (IPv6 addresses share a /64);
- a separate network counter admits up to 60 refused attempts per UTC hour; after that, unchallenged requests are refused, while a freshly verified request can still proceed;
- unchallenged IPv6 addresses in one /48, which often belongs to a single customer, together take at most a third of the unchallenged pools (333 per hour and 33 per minute at the floors), so everyone else keeps room;
- each mailbox keeps three confirmation reservations per UTC day; addresses that differ only in a +tag share them, as do Gmail addresses that differ only in dots;
- kiosks have independent 300-per-network and 300-installation-wide hourly pools and never spend the ordinary pools.

Only an Owner changes an allowance, never below its floor or above the email hand-off ceiling (3,000 per minute, or its hourly equivalent). An Admin receives a named refusal. A change starts with the next UTC window and records the operator and effective time in Activity.

Sender, body, challenge, honeypot, field, disclosure and destination checks precede accepted admission. Mango reserves an allowance before it looks at your list, so a refusal is the same for everybody. A bot, invalid request, protected destination or pending duplicate spends none of the shared pools: Mango gives back what it reserved for an address that needs no email. With a Business tool's relay sender every visitor the relay checked counts. A request that gets the usual acknowledgment but captures nothing (an address already subscribed, protected, waiting for its confirmation or past its three confirmations) counts once an hour against the visitor's own network, as a captured one does, so what a network has left never tells a stranger whether you know an address. The unique request claim and all its counters are atomic: concurrent duplicates spend one reservation. A capture that loses before hand-off is refunded in its original windows; an attempted or uncertain hand-off remains spent. Requests over 8,192 bytes are refused.

Every existing form defaults to requiring verification. An Owner or Admin may turn it off under Signup-form settings; Authors and Managers cannot, and kiosks always require it. Set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` together for the hostname in `MANGO_PUBLIC_BASE_URL`. The script loads only after a trusted interaction. Mango sends the token and visitor IP to Cloudflare once, verifies action, hostname and challenge time within five minutes, and fails closed for missing, reused, expired or unverifiable tokens. One-sided configuration fails startup. Without keys, ordinary forms use their unchallenged partition and Home shows a warning; kiosks remain blocked.

An address-independent allowance refusal returns 429 with `Retry-After` in seconds to that window's end. Hosted and kiosk forms retain the visitor's entries and show “Too many signups right now. Please try again in a few minutes.” They show no success or incentive. Destination-dependent confirmation refusals retain the same generic acknowledgment, without mail or subscription authority. Settings lists refusals by UTC hour, form and reason; Home shows the rolling-hour allowance count with links, and Activity records one address-free summary per closed hour.

> **Tip:** Open your own signup page before you share it, check that the consent text names the right sender, and sign yourself up once to see the confirmation email.

## Signup form performance

Open **Insights → Signup form performance** to see views, submissions, confirmations, resubscriptions and allowance refusals for the hosted email form. Rows group the hosted page and approved embeds by device class and source. Use a recognised `utm_medium` such as `email`, `social`, `search`, `referral` or `paid` to categorise campaign links. Mango stores the category. Hourly refusals break down by reason for the last seven days. The later-purchaser count uses qualifying orders after a contact's signup and counts the contact once within each row.

The built-in headline test assigns each pair of form views one of each headline in random order. Insights shows separate funnels and the observed difference with a confidence interval. The winner metric is completed email signups within seven days per form view. A decision requires the predeclared sample size for both headlines, the full outcome window and an interval that excludes zero. Changes to the headline wording or winner metric in a customised seed require a new experiment identifier.

The report starts recording when the feature is installed. A form view is recorded when the browser loads the email form. A fresh receipt credits its submission without a tracking cookie, including submissions after the test's outcome window. Mango admits up to 1,000 measured views per minute per installation. Additional visitors can still sign up. The form report stores coarse categories and connects successful submissions to the existing consent evidence for purchase attribution. Erasing a contact removes that link and leaves anonymous funnel counts.

## Referral rewards

After confirming an email subscription, a reader can copy their personal signup link from the confirmation page. Eligible operators can also find it on that reader's contact record. The link opens the hosted signup form. A new reader who uses a valid referral link must confirm by email, even when ordinary signup uses single opt-in. Pending signups, disposable email addresses, self-referrals, and repeat confirmations do not earn credit.

In **Audience → Referral rewards**, an Owner or Admin can add a milestone for a number of confirmed referrals. Choose a code, upload a PDF or UTF-8 text file up to 1 MB, or write instructions for a manual gift. Each reader can earn a milestone once. Codes arrive in the reward email, and file downloads use a private link that expires after 30 days. After delivering a manual gift, select **Mark gift fulfilled** to record it.

Reward email uses your company's SendGrid or Resend connection. Local development suppresses reward email. **Earned rewards** shows each handoff outcome and the fulfillment date. Mango can retry a temporary refusal for up to one hour when the provider confirms it did not accept the email. If provider acceptance cannot be established, Mango shows the uncertainty and does not send the reward a second time.

## Saved segments

In **Audience**, choose **Create segment**, give it a name and use the same audience conditions as the campaign editor. Choose **All conditions** or **Any condition**, add exclusions, and inspect the live candidates, eligible contacts and exclusion reasons for the selected preview channel. These counts use campaign review's eligibility calculation. Unsubscribed, suppressed, pending and non-subscribed contacts cannot become eligible through a segment. Commerce conditions remain unavailable without their required store evidence.

Choose **Save segment**. **Edit** lets you rename it or change its conditions. **Delete** opens a confirmation dialog. Changes and deletion affect the reusable segment only: a campaign keeps the conditions already copied into its saved revision, and approval keeps its exact snapshot.

## Merge duplicate contacts

Open a contact and choose **Merge into another contact**. Search by the email address of the contact to keep, select it and inspect the resulting Email and SMS states before choosing **Confirm merge**. The order is suppressed, unsubscribed, non-subscribed, pending, then subscribed: the more restrictive state wins independently on each channel.

Mango opens the survivor and records the merge in its history. Both records' consent evidence, source activity, import observations, suppressions and campaign history remain visible there. A paid plan, tags set by hand, referral credits and rewards, and a recorded erasure request move to the survivor too, and later Stripe events update that same plan. If both had a referral link, the survivor's link is kept and the other stops working. Existing confirmation and unsubscribe links follow the survivor and retain their consent protections. An unsubscribe stops the channel on its merged address aliases. A queued campaign recipient for the removed identity is excluded at dispatch as `contact-merged`; the merge never transfers an approval to the survivor.


## Delete a contact

Find the contact on the Audience page (set the search to **Email** to look for an address; it starts on **Name**). Open it and choose **Delete contact**. The confirmation explains the addresses, consent evidence, history, source records, delivery details and import copies that will be removed. Deletion includes known merged identities. Other contacts from an affected import keep their current consent and records, but the whole original file and its import undo history are withdrawn. Surviving records keep their filenames, capture descriptions and notes; only the deleted contact's exact address, phone, ID or IP is redacted from them.

While Mango deletes somebody, the newsletter links of all other readers keep working: article links, their choices and unsubscribe, and the public archive stays open for reading. The links of the person being deleted, sign-up, confirmation links and campaign images answer HTTP 503 until the deletion is complete. An agent that later repeats a call about that person is told `subject_erased`.

If any known channel identity has opted out or been suppressed, Mango retains an opt-out record for that identity and channel, including opted-out aliases. Its local destination hash is keyed with your installation's private contact secret. Mango also retains a mapping from that local hash to an unsalted portable SHA-256 hash of the destination with the fixed prefix `mango-audience-export-v1:`. Contacts CSV exports use that portable hash to carry the restriction to another installation, including after the contact has been deleted.

These hashes contain no readable address, but the portable hash is not anonymous: anyone with the mapping or export can hash guessed addresses or a dictionary of addresses and compare the results, without your installation secret. The same destination also has the same portable hash across installations and exports, allowing records to be linked. Treat the retained mapping and exports as sensitive personal data. A later signup, import or sync cannot use that address to bypass the opt-out. An address erased while subscribed keeps no erasure opt-out and must follow the ordinary consent process if captured again. Operator login identities serve a separate purpose and remain.

Deletion advances a source-wide restore epoch without retaining row hashes. A subscribed contact with no surviving restriction leaves no address-derived mapping or journal entry. Known local or supplied current matching source authority refuses every older archive, including archives without the erased contact. Upgrade 0044 retires legacy row journals and transfer custody; archives containing a legacy row journal are refused before staging. See [Backup and export](./backup-and-export.md#erasure-and-older-archives) for the retention limits.

The receipt shows an opaque reference, completion time, counts of removed or anonymised records by kind and retained opt-out channels. Archive and restore artifact counts include discarded snapshot/staging rows and transfer records; state-only approval or dispatch invalidation does not inflate removal counts. It never repeats the deleted address. Keep the receipt open until **Contact deleted** appears. While deletion is pending, other product writes pause. Operator sign-in remains available. Local operators use native development identity through the private `RER_OPEN` entry; no captured-mail page is exposed. If interrupted, sign in again, reopen the receipt URL and choose **Continue deletion** if prompted; completion is recorded only after the remaining data and owned transfer objects are removed.

Saved segments and campaign content may contain a contact's address, phone, ID or name. Mango redacts the exact address, phone, ID and IP wherever they appear; an address is matched whole, so deleting lee@x.test leaves ann.lee@x.test and lee@x.test.example alone. A record that names the contact by one of those exact values also loses the contact's known names and notes. A name on its own never changes anything: "Mark your calendar" or "Marketing" stay as written when Mark is deleted, and a stored file is removed only when its key, metadata or readable content holds the contact's exact ID, address or phone. A name shorter than four characters or a single word is too common to match safely: if a record that names the contact still contains it, deletion is refused and names the store holding that record; edit it, then delete again. Mango retains an anonymised audit entry for each redaction. An affected campaign approval becomes invalid: its historical digest remains as a history identifier, and queued sends stop. Review the redacted content and create a new campaign draft for a new approval. Deletion does not recall a message whose provider handoff was already authorised.

Mango controls its current installation data. Previously downloaded files, provider-held messages and events, external logs, and Cloudflare database backups are outside this operation; manage those copies separately. See [Backup and export](./backup-and-export.md) before restoring older data.

### SMS signup and compliance

SMS is optional and fails closed until every SMS configuration input is present.
Set `SMS_PROGRAMME_POLICY` to JSON containing `brand`, `programme`, `category`,
`frequency`, `jurisdiction` (`AU`), `support`, `providerAlreadyReplies`,
`policySource` (HTTPS account/provider evidence), `policyVerifiedAt` and
`policyExpiresAt` (UTC ISO timestamps). Supply `providerWindows`,
`jurisdictionWindows`, and `recipientWindows` as arrays of
`{days:[0,1,2,3,4,5,6],startMinute:540,endMinute:1200}`. Sunday is zero; endpoints
are recipient-local minutes, with the end exclusive. These are intersected with
Mango's 09:00–20:00 preference. Populate the actual applicable account, carrier
and jurisdiction constraints, including excluded days; the example is a schema
illustration, not legal advice or provider qualification. Dated policy evidence
expires after 180 days or earlier policy expiry. Recipient location evidence
expires after 30 days under Mango’s existing freshness preference.
Only Australian destinations and recorded `Australia/*` recipient zones are
supported. Never substitute the business's time zone.

`SMS_CONFIRMATION_SENDER` must be the active dedicated two-way number for that
programme. The native Subscribe page exposes SMS only when configured; it shows
programme, sender, frequency and jurisdiction and requires affirmative consent
and a recipient-provided time zone. SMS confirmation uses the production sender
and its opaque link. Opening it previews; submitting Confirm consumes it once.
It expires after 30 days. Existing email signup remains independent.

SMS service messages wait durably for permitted windows and provider pacing.
Cron resumes queued messages. An expired deadline stops delivery. Every attempt
is fenced before transport; an interrupted or ambiguous provider handoff is
visible as unconfirmed and is never automatically repeated. Operators can inspect
`GET /api/audience/sms-services`; payloads are encrypted at rest, never returned
by that endpoint, and removed after handoff. Service records are erased with the
contact. Missing configuration, sender changes and policy changes require review.

Configure the signed Mobile Message inbound webhook at
`/webhooks/sms/mobile-message`. Its documented `to`, `sender`, `message`,
`received_at`, `type`, `original_message_id`, and `original_custom_ref` fields
are checked against the configured sender. HELP/START require the exact original
recipient handoff. A valid signed STOP also works with empty original-message
fields, as the provider documents for phones without earlier outbound traffic.
An unknown originating phone receives a durable portable opt-out without creating
a contact, so later imports remain restricted. A signed STOP sent to a number you
used before is kept too, without an answering text. Forged replies and every
other reply to another number cannot update contacts. STOP,
STOPALL, END, QUIT, CANCEL, UNSUBSCRIBE, OPTOUT and REVOKE restrict immediately
before acknowledgement. HELP/INFO return programme and support details.
START/UNSTOP return the fresh signup form; neither grants consent. Durable event
and response identities prevent duplicate replies after webhook replay/restart.
Set `providerAlreadyReplies` only if verified provider automations already send
these compliance replies. No universal service quiet-window exemption was established in the reviewed
provider documentation, so confirmation and compliance replies also obey all
configured windows. No marketing bypass is exposed.

The [provider webhook schema](https://help.mobilemessage.com.au/api/setting-up-webhooks)
and [signature procedure](https://help.mobilemessage.com.au/api/verifying-webhook-signatures)
are the transport references. Its [unsubscribe documentation](https://help.mobilemessage.com.au/sending-receiving-sms/how-unsubscribes-work)
permits expected transactional messages to opted-out destinations while
marketing remains blocked. The [API specification](https://mobilemessage.com.au/api-documentation.php)
selects GSM-7 or Unicode as required; review counts extension septets and UTF-16
units. Review shows exact segment counts for up to three rendered eligible
recipient examples, including their actual personalisation, opaque tracked-link
format, and the managed compliance block. Links in previews are inactive; other
recipient values may produce different counts. Transport counts the final body
again before reserving capacity and refuses more than ten parts.

Programme frequency accepts `Daily`, `Weekly`, or `Monthly`. Marketing uses a
minimum interval of 1, 7, or 31 days respectively, intersected with Mango’s existing
72-hour SMS preference. Thus `Daily` remains limited to one message per 72 hours;
`Monthly` conservatively means at least 31 days. Other frequency descriptions are
rejected for sending; imported original consent evidence is preserved unchanged.
Approval, audience selection and final transport share this rule. A destination
can have only one marketing handoff reserved at a time across campaigns. A
proven refusal before acceptance releases that reservation; an ambiguous handoff
retains it through the send deadline plus the frequency interval. Requested
confirmation and compliance replies are service messages, outside the marketing
frequency counter, while still subject to transport pacing and quiet windows.

Mango appends the structured brand, programme, category, frequency, dedicated
sender, jurisdiction and STOP/HELP instructions to each SMS. Author text cannot
satisfy or replace these disclosures with partial word matches. Approval freezes
this policy and sender atomically with the revision. A changed policy or sender
requires a new review; queued service messages also stop on policy drift. The
final transport checks current destination consent scope and repeats the window
check after provider sender reads and after budget reservation immediately before
handoff. Service replies obey those same windows. Live credentials, dedicated sender,
webhook setup, carrier policy and account-specific reconciliation retention
remain owner/provider inputs; offline route proofs do not qualify a live account.

When the shared email transport rejects an attempt before handoff for pacing or a
provider hold, the public form keeps its generic acknowledgment. The
contact history records that no message was handed off and when Mango tries
next. The Cron sends that confirmation once, usually within a minute or two,
also after a restart. It passes the same checks as a first attempt, so a reader
who opted out while it waited gets nothing. Signing up again while it waits
sends no second email.

When the confirmation has waited for a day, or the mail provider refuses it for
good, Mango stops. The owner sees why in the contact history and a
`delivery-failed` signup refusal, and the reader can sign up again an hour after
the first try. The public answer stays the same for every outcome, so it never
reveals anything about an address. If no email arrives within an hour, it tells
the reader to check the spam folder and then write to you. It shows your reply
address, unless that is an address somebody signs in to Mango with or a
no-reply address. Then it only names your company. Ambiguous email handoffs
retain their claim and are never automatically replayed. A second signup does
not send that confirmation again, so the page no longer advises one.

One address gets at most one confirmation an hour, also when somebody who
unsubscribed earlier signs up twice at the same moment. A request that
certainly sent nothing does not count.

Your agent reads in `mango.forms.report` how many confirmations failed and how
many have an unknown outcome. To help one reader, open their contact in
Audience: the history says what happened. Then look for the email in your mail
provider's log. If it never went out and the reader asks to join, you can add
them by hand with their permission. When the provider or the relay reports
later what became of the email, Mango corrects the count and the history.

Confirmations requested through the API, by an operator or through RER's relay
are not resent by the Cron. An operator or API caller is told about the refusal.
A visitor of the relay's form already has the usual answer, so the contact
history says that no email was sent, or that its outcome is unknown.

If Mango stops between the answer and the email, the minute Cron finds it within
a few minutes and counts it as `delivery-failed`. It never says that an email
went out when it does not know.

## Shared tablets and event kiosks

In Audience → Hosted form and embed, turn on **Kiosk or event form**, name the device or event and save. Open the hosted form on the shared tablet. Configure the Turnstile site and secret keys first: a kiosk refuses signups without verification, and every person must complete a fresh challenge.

After a successful request, the form clears within two seconds. It does not remember or pre-fill a previous visitor, set an identifying cookie or store a visitor in browser storage. Every signup still needs affirmative consent and follows its capture-point opt-in mode; returning unsubscribers always need email confirmation. Returning unsubscribers use the same confirmed-only resubscribe path; other suppressions stay blocked. The kiosk has separate allowances of 300 accepted requests per network and globally per hour; ordinary forms use their separate challenged or unchallenged allowances, and confirmation requests retain the per-destination daily allowance. Insights shows confirmed subscriptions under the kiosk device label and retains their consent disclosure. Kiosk setting changes are recorded with the operator and time.

## Opt-in policy by capture point

Settings → Opt-in records `contact.opt-in.v1` separately for hosted signup, kiosk forms and manual entry. Owner and Admin changes affect later captures, appear once in Activity and never downgrade an existing subscription. Single opt-in never overrules an unsubscribe or suppression. Public resubscription still requires the recipient’s confirmation; hand entry and API capture cannot reverse an existing restriction. SMS keeps its express-written-consent and carrier-confirmation requirements.

API keys are shown at fixed double mode: a consent-bearing subscriber write creates a pending capture, sends one confirmation, and subscribes only after the recipient confirms. Identical replay sends no second message. Connected stores and move-in sources remain read-only here and are set by their connection or move-in. Landing pages use fixed double opt-in. Popup, Zapier/Crank and editable SMS modes are not built.

### Contact added by hand

Audience → Add a contact by hand records email, phone, name and properties. For each selected channel, record how and when permission was given, the wording shown and the affirmative permission declaration. The manual-entry email mode defaults to double opt-in; Owner/Admin may change future captures to single opt-in. Evidence is labeled `operator-recorded` and names the operator, including on the contact page, portable exports and source reporting. An unsubscribe or suppression is never reversed by hand entry. Support and Analyst cannot submit it.

Manual SMS also requires express written permission and recipient location evidence. Mango sends a Mobile Message confirmation asking for **YES**. A provider-signed reply must identify that exact accepted confirmation, destination, sender and current programme; its first valid reply confirms once. A link cannot confirm this manual SMS evidence, and STOP always retains precedence. Hosted SMS keeps its existing confirmation path. No real provider call or consent was used in testing. Topic-specific permissions and strict new-field enforcement for legacy email API clients remain open.
