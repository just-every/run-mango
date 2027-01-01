# Importing contacts

You can bring existing contacts into Mango with a CSV file. The import is built around one rule: a file can never create consent out of nothing, and it can never undo an opt-out. Open **Audience**, then **Import contacts**.

## Which formats exist

- **Generic CSV.** You map your file's columns to Mango's fields. The presets are **CSV: subscribed**, **CSV: unsubscribed**, **CSV: cleaned**, **CSV: non-subscribed**, and the status each represents applies to the file's rows.
- **Mango audience export.** A file you downloaded from Mango's own **Download contacts CSV** button. See [Backup and export](./backup-and-export.md).
- **Source exports.** Choose the matching preset for a provider's CSV or upload the Mailchimp account ZIP. The [move-in guide](./moving-in.md) gives the export and preview steps for each supported source.

## Limits and file rules

Up to 10 files, 10 MB in total, and 50,000 rows per review. Files must end in `.csv`, have a header row with no empty or duplicate headers, and every row must have as many fields as the header. Give each file a different name.

## Step by step

1. **Select files and presets.** Choose each file and its preset.
2. **Field mapping.** Map your columns to **Email** (required), **Email marketing status**, **First Name**, **Last Name**, **Occurred At** (the original opt-in time), **Capture Ip**, **Confirmed At** and **Confirmation Ip**. Mango suggests matching headers, ignoring case, spaces and underscores. It recognizes `email` or `email address`; `status`, `email_status`, `email marketing`, `marketing status` or `email marketing status`; first and last names; and the original `optin_time`, `optin_ip`, `confirm_time` and `confirm_ip` fields (or the corresponding Mango field names). Missing fields stay unmapped, and your explicit choices are retained. Record creation dates are never suggested as consent.
3. **Consent evidence.** Fill in **Brand or legal sender**, **Disclosed frequency**, **Destination jurisdiction**, **Consent version** and **Original consent text**, and choose **Message category** from this installation’s drafts and consent records (`newsletter` is always available for the hosted signup form). To add a category, save it in a draft first. These details must describe what people actually saw when they opted in.
4. Press **Preview import**. Nothing is imported yet. You see counts for created, updated, rejected, unsubscribed and suppressed rows, plus a row-by-row table with warnings.
5. For **CSV: subscribed**, review **Your statement about email permission** if it appears. Check each statement for the named file, answer it and type the source name as shown. Preview again and compare the evidence counts and warnings. Changing the files, columns or scope clears your answers.
6. Press **Start import**. If you do not want it, press **Withdraw import** instead: this review is deleted and can no longer start, and nobody is imported.

## When your agent imports

Your standalone **Look and work** agent can prepare an import. On a Business installation the agent needs `data:import` and `subscribers:read` to send files. Only you can answer on the review page.

1. Open the agent’s review link as the owner. Under **Prepared by your agent**, check the agent, file names and counts. Open **Review rows and mapping** to check the addresses, consent evidence and column choices. Ask for a new plan if the files or columns are wrong.
2. Enter the original scope, answer for each group and press **Save answers for your agent**. A standalone plan with no consent questions still needs **Allow this import**. **No**, **Not sure** and unanswered statements grant no permission. Use **Withdraw import** before it starts to delete the files.
3. Ask the agent to read the same plan again. Compare the updated counts and tell it whether to proceed. An edit to your answers requires another read. A different list or mapping needs a new review.

The agent sees counts, reasons and row numbers. Only the owner’s page names people who left and appear subscribed in these files. Once the import starts you can follow or undo it under **Imports**. See [Import an audience](./agents.md#import-an-audience).

## How consent is kept

Use **CSV: subscribed** for your own permissioned list. Enter the six original consent details above. Review separate lists for different scopes or wording. Where the file includes these details, a different value keeps that row from granting permission.

- **Owner-attested opt-in** requires an affirmative email status such as `subscribed` or `yes`, the original opt-in date in **Occurred At**, the original **Capture Method** and your statement. Mango records the original event and your later statement separately. The confirmation time stays empty.
- **Separate confirmation** uses a distinct **Confirmed At** column with a recorded event at or after opt-in. Mapping the opt-in column twice gives one event. Choose **Require a separate confirmation** if you only want to accept opt-ins with both records. No confirmation message is sent.
- A preset, an address or a date alone grants no permission. A confirmation before opt-in rejects the row. Times without a zone are read as UTC.

For example, a shop might have this record in its own file.

```csv
email,status,optin_time,capture_method,consent_text,consent_version
guest@example.test,subscribed,2026-01-08T10:30:00Z,store form,Email me the weekly Orchard newsletter.,v1
```

For a [named export](./moving-in.md), Mango can show your last answers. They count only after you press **Use these answers**, type the source name and preview again.

Match the **Brand or legal sender** to your Settings sender name and the **Message category** to the category in your drafts (`newsletter` by default), including case. If any eligible contact's consent was recorded for a different sender or category, approval names the required and recorded scopes. Correct the draft only if the recorded category describes the email; otherwise narrow the audience or obtain confirmed consent for that sender and category. Never relabel historical consent to pass approval.

Open a contact’s **Consent evidence** to see the recorded method, file, row, opt-in time and wording. Withdrawing an attestation removes permission that depended on it.

### Check a list imported before 0.5.62

Earlier versions accepted the opt-in column as the confirmation too. Updating leaves those contacts as they are. To find them, open a few contacts from each list you imported as **CSV: subscribed**. Under **Consent evidence**, look for a source that starts with “CSV import:” and the same time under **Captured** and **Confirmed**. Unless your file really held two equal times, one date was used twice. Your [contacts export](./backup-and-export.md) holds both times too.

1. On the **Imports** list, choose **Undo import** for that list and confirm. Opt-outs and suppressions stay.
2. Preview the same file again, leave **Confirmed At** on **Do not map**, answer the statement and start. The contacts now show **Owner-attested opt-in** and no confirmation.
3. If a contact has changed since, undo refuses and changes nothing. Import those people as **CSV: non-subscribed** to take them off the list, then ask them to sign up. Answering the statement over the old record adds your statement but leaves the wrong confirmation beside it.

## How opt-outs are kept

### Columns in your own list that say stop

In a **CSV: subscribed**, **CSV: unsubscribed**, **CSV: cleaned** or **CSV: non-subscribed** file Mango also reads the other columns. A filled cell wins over “subscribed” in the same row, whatever you mapped.

| Column, for example | The person comes in as |
| --- | --- |
| `opt_out_date`, `unsubscribed_on`, `has_opted_out`, `withdrawn_at`, `do_not_email` | Unsubscribed |
| `bounced_at`, `hard_bounce`, `complaint`, `suppressed_date`, `blocked` | Suppressed |
| `accepts_marketing`, `newsletter_opt_in` or `is_subscribed` with `no` or `false` | Not subscribed |

An empty cell, `no`, `false` or `0` under the first two rows states nothing. Neither does an unsubscribe link or a column about SMS. Mango cannot read a stop in a notes column, or under a heading it does not know. Put those people in a separate **CSV: unsubscribed** file in the same import.


Suppression and opt-out rows are applied before subscription data. Statuses `unsubscribed`, `suppressed`, `cleaned`, `bounced`, `hard-bounce`, `complained` and `blocked` all restrict the row. `transactional` becomes non-subscribed; `unconfirmed` and `pending confirmation` become pending; `confirmed` is treated as subscribed subject to the full consent-evidence requirement. `pending`, `non-subscribed` and `subscribed` are also accepted. For your own file, a refusal such as `no` or `declined` gives no permission. A withdrawal, opt-out or stop counts as unsubscribed. [Columns that say stop](#columns-in-your-own-list-that-say-stop) count too. A status word Mango does not know rejects that line, and no other line in your own list subscribes the same address until you correct it. In a **CSV: unsubscribed**, **CSV: cleaned** or **CSV: non-subscribed** file an unknown status, such as another tool's `active`, does not reject it: the row keeps the state of the file and the preview says so. If a file has several status columns, or the same address appears twice, the most restrictive value wins, even if you chose "CSV: subscribed". A row that does not opt the person out never lowers a contact whose consent they confirmed in Mango (through a confirmation link). An address that is already unsubscribed or suppressed stays that way, and an address that already has a recorded opt-out is imported as unsubscribed, unless the person has since confirmed new consent in Mango (through a confirmation link) that is newer than every opt-out for the address: then their consent stands and Preview shows the row as "Kept: newer consent on" that date. When a file calls somebody subscribed who left, the opt-out stays and the import page [names the person](./moving-in.md#how-the-people-come-in), so that you can ask those who signed up again to confirm in Mango. Consent evidence in a file never outranks an opt-out, and an unsubscribe the person made after their consent always stands. A file's own unsubscribed or cleaned row is a new opt-out and always applies: it records an opt-out of its own (as does any row an import makes unsubscribed or suppressed), so undoing or abandoning that file, or any other, never makes the contact mailable again. A contact an earlier import still holds keeps everything else Mango has for it: an unsubscribed or cleaned row still opts it out or suppresses it, and any other row for it is skipped. Preview's warning names why it is held: the earlier import is still in progress, was undone, or was abandoned, an opt-out or suppression was applied to the contact after the earlier import, or the contact changed in Mango after it.

## Dormant contacts

Mango excludes contacts with no click, order or consent change in the last 12 months. For an imported contact the opt-in time counts, so a list whose opt-ins are older than a year shows up as excluded "dormant" in campaign checks. Mailchimp, Kit, beehiiv, Omnisend, Customer.io, Brevo and ActiveCampaign files are the exception: they hold no activity, so for people whose permission the owner attested to, the 12 months start when the import finishes.

## Progress, resume and undo

The **Imports** list shows each import's state and rows processed. A started import keeps writing on its own, step by step, until it completes; an import of more than 100 rows shows its progress in small steps. Press **Stop** to pause it after the current step (leaving the page also stops it, and a step that fails stops it with the reason). Use **Resume import**, **Retry incomplete import** or **Continue undo** when an import stops partway, and **Undo import** (then **Confirm undo**) to reverse a completed one.

To drop an import that stopped partway instead of finishing it, use **Abandon import** (then **Confirm abandon**). Mango rolls back exactly what that import wrote: contacts it created are removed and contacts that were already here get their earlier details back. Opt-outs and suppressions stay, including any another file applied to its contacts while it was stopped, and its contacts are no longer held, so the same file can be previewed and imported again. The Imports list shows who abandoned it and when; **Continue abandoning** finishes a large one. A contact a person changed since the import wrote it (they unsubscribed or confirmed consent, or an operator edited it) is kept as it is now and is no longer held by the import; everything else rolls back, so Abandon always finishes, even when someone changes a contact between its steps. When it finishes, the page says how many rows were rolled back and how many were kept because people changed them.

Undo puts back each contact's other details and removes the contacts the import created, but it never lifts an opt-out or suppression: one the import applied or found stays, and so does the contact's unsubscribed or suppressed status. Undo first checks every contact the import wrote: if a person changed one since (they unsubscribed or confirmed consent, or an operator edited it), Undo changes nothing, the import stays completed, and the page explains the conflict. Once an undo has started, a contact someone changes between its steps is kept as it is now and the undo finishes. Later opt-outs and suppressions stay in place. An opt-out or suppression alone does not count as a change: after a later unsubscribe or cleaned list is undone, the earlier import can be undone too, and every restriction stays. After an undo, the same file can be previewed and imported again. A row with no name leaves the contact's name as it is. While an import is still running, another file's unsubscribed or cleaned row for a contact it has not written yet records the opt-out at once, and the running import then writes that contact unsubscribed or suppressed; any other row for it is skipped with a warning.

Deleting a contact withdraws every affected original file and its import custody, including duplicate and rejected source rows. Its import can no longer be resumed or undone; other imported contacts keep their current records and consent. Larger reviewed files use bounded normalized import pages, while Mango keeps the exact original file in its reviewed-plan chunks until withdrawal.

> **Tip:** Import a small file of your own addresses first, and open one contact to confirm that its consent evidence reads the way you expect before you import the full list.

### Names retained for erasure

Changing a contact name through capture, sync or import keeps the previous name in contact history. Merging also keeps the merged contact’s name there. Deleting the survivor uses those known names to redact saved rules and campaign content that also hold one of the contact's exact addresses, phones or IDs, then removes the history. A name alone never changes unrelated text. Affected approved content requires a new reviewed approval; its original approval digest, time and operator remain historical attribution.

Older installations may already have discarded names during a rename or merge. Mango cannot infer who an unlinked historical name refers to. Review saved literals you know belong to that person explicitly. If a merge is in progress, deletion asks you to retry after it finishes.

### Independent SMS columns

The native CSV importer accepts `phone` (E.164), alone or with `email`. Map
`sms_status` separately; an email preset or email consent never opts a phone in.
Subscribed SMS rows require all original fields: `sms_brand`, `sms_program`,
`sms_category`, `sms_frequency`, `sms_jurisdiction`, `sms_consent_text`,
`sms_consent_version`, `sms_capture_method`, `sms_capture_source`,
`sms_occurred_at`, and `sms_confirmed_at`. Missing evidence leaves SMS
non-subscribed. Confirmation must follow capture and neither may be in the future.
The importer never substitutes the import time for either event.

Map `sms_time_zone`, `sms_location_source`, and `sms_location_recorded_at` to
retain recipient location evidence for sending. Preview shows each channel's
status. A phone/email combination that points at different people is rejected as
a whole; resolve it explicitly in contact merge before importing again. A held
contact retains its existing details; independently mapped email and SMS
opt-outs and suppressions still apply outside the reversible import.
Undo retains SMS opt-outs and suppressions; lossless Mango CSV export carries the
separate SMS ledger for restoration.
