# Moving in from an email tool

Use **Audience → Import contacts** to review a CSV or account archive before applying it. The examples use synthetic files based on the providers' published formats. Review your own headers, statuses and original consent records before importing.

## Prepare and review

1. Export your email contacts, including opt-outs and suppressions. Unzip the download and keep each status file separate. Choose CSV files, not campaign reports or SMS exports.
2. Choose the preset listed for your export. A preset establishes how Mango reads that file's consent and restrictions.
3. Press **Preview import**. Review the suggested field mapping, change it if needed, then refresh the preview. Suggestions ignore case, spaces and underscores; absent fields stay unmapped.
4. Check the created, updated, rejected, unsubscribed and suppressed counts and every warning. Preview saves a review plan but changes no contacts. A rejected row, such as one without a usable address, is left out and does not stop the others. Correct it and preview again only if you need that person.
5. Press **Start import**. The journal shows progress and offers resume or retry after an interruption. Repeating the same reviewed file is safe. Use **Undo import** to reverse that job's changes; a later opt-out or other conflicting edit prevents undo from overwriting it.

See [Importing contacts](./importing-contacts.md) for limits, evidence requirements, resume and undo details.

## Move from Mailchimp

Follow this order to move a whole company, whether a person or an agent does the work. An agent with the `data:import` and `subscribers:read` permissions can [import the audience files itself](./agents.md#import-an-audience). Signing in to Mailchimp, answering for consent, entering the Mailchimp key, DNS records and importing the account export ZIP are the owner's.

### Ask the owner once

1. **Audience export.** In Mailchimp open the audience, choose **Export Audience**, then download the ZIP. [Mailchimp's export help](https://mailchimp.com/help/view-export-contacts/) says it holds one CSV per status and stays available for 30 days. Unzip it and use the email files, never the SMS folder.
2. **Doubtful people.** Ask which people never plainly asked for this email: a prize draw, a bought list, a customer added at the till. Export each such tag or segment on its own.
3. **Account export** with **Emails** and **Templates** ticked: **Account → Settings → Manage my data**. Mailchimp allows one every 24 hours, so ask early. Leave **Reports** out unless past clicks matter.
4. **Welcome automation.** Its emails, delays and starting trigger, copied or in screenshots. No export holds them.
5. **What is scheduled**, with its date, time and the time zone Mailchimp shows it in, and every place the old sign-up form appears: site, checkout, QR code, social profiles.
6. **The newsletter time zone.** Mango reads every local send time in one zone and starts with its own default, not Mailchimp's. The owner chooses it under **Settings → Newsletter time zone**, or names it and an agent sets it with `mango.settings.time_zone`. Settle it before anyone gives a letter a time: a later change never moves a time already set.
7. **Links in the letters.** Mango blocks an issue that links to a host the owner has not allowed, their own website included. The owner allows it under **Settings → Allowed link hosts**. `newsletter_links` in `mango.setup.status` tells an agent whether the website is still missing.
8. **The first yes of each kind.** Where the company's policy names no rule for mail to customers, the first sign-up confirmation, address confirmation and issue an agent asks for each wait for the owner at `/agents`. Tell the owner to expect them.

### Import the audience files

Choose all the files together under **Audience → Import contacts**:

| Email contact file | Mango preset | Result |
| --- | --- | --- |
| Subscribed | Mailchimp subscribed file | Subscribed when the owner attests to the consent, otherwise non-subscribed |
| Unsubscribed | Mailchimp unsubscribed file | Unsubscribed |
| Non-subscribed | Mailchimp non-subscribed file | Non-subscribed |
| Cleaned | Mailchimp cleaned file | Suppressed |
| Doubtful people, by tag or segment | Mailchimp non-subscribed file | Non-subscribed, even though they are in the subscribed file too |

Add the doubtful file to **every** later import as well. Without it, the subscribed file alone would make those people subscribed.

- **Consent.** Mailchimp exports a time and an IP address, not the wording people saw. In **Source-held consent** the owner answers for sender, category, frequency, countries, wording and source, then types the source name. **Not sure** is a valid answer: it keeps that file non-subscribed. The contact shows permission held by Mailchimp, never a confirmation Mango collected. `CONFIRM_TIME`, then `OPTIN_TIME`, then `LAST_CHANGED` gives the evidence time.
- **People who come back.** Import before you send anybody the new sign-up form. An unsubscribed row counts as an opt-out from the moment it is imported, so somebody who left in Mailchimp and has already joined again in Mango would be taken off. If that has happened, leave their row out.
- **Tags** become tags, including names with commas. **Groups and every other column** become profile fields. Both work in segments. Field names become lower case and values are text, so ask for `member_rating` **is** `5`, not a numeric comparison.
- **First names.** The saved name is first and last name together. To greet by first name only, the owner adds a property with the key `first_name` and the type text under **Settings → Custom properties**. It reads the imported First Name, and `{{first_name | fallback: "there"}}` then works in letters. Another column works the same way: `skill_level` reads Skill Level.
- **Phones** stay a profile field unless they are in international form and belong to one person. They never carry SMS permission.
- **Dormancy.** These files hold no opens or clicks. The no-history window therefore starts when the import finishes, and old sign-up dates do not make people dormant.

Preview shows every count and rejected row before anything is written. More than 100 rows are written in small steps. Keep the page open until the import says it is complete: 9,000 contacts take several minutes. When an agent imports, the owner only answers for consent: the same page shows what the agent prepared and asks the same questions.

### Bring the letters and templates

Import the account export ZIP next. Take the `audiences` folder out of the ZIP first: the people are already in, and that folder cannot take the doubtful file with it, so it could make those people subscribed. If Mango says the ZIP expands to too much text or has too many engagement rows, take out `reports/granular_activity` too. Letters keep their total figures without it. What is lost is who clicked what. Sent emails become imported history with Mailchimp's own result figures. An agent reads them with `mango.newsletter.report` and `{"imported_only":true,"search":"gift guide"}`, and reads one letter's message when the search matches only that letter. They are Mailchimp's counts, never Mango's results. See [Mailchimp full account export](#mailchimp-full-account-export).

### Change over without sending twice

1. **Link the two while both send.** After the import, the owner opens **Settings → Mailchimp restrictions** and enters the data center, audience ID and API key there, never in a chat. Mango then reads unsubscribes and bounces before approval and each handoff, and writes its own back. Without this link, import a fresh audience export before each send.
2. **People halfway through the welcome** stay in Mailchimp. Mailchimp exports neither who is waiting nor at which step. Stop new people entering the automation, but do not pause it: let it finish for those inside. Mango's welcome takes only people who confirm after it is activated, so imported people never enter it.
3. **The scheduled campaign goes out from one product.** Either let Mailchimp send it and start Mango with the next one, or cancel it in Mailchimp, see it back in drafts, and only then schedule it in Mango. Check that Mango's newsletter time zone is the one the old time was in, and compare the exact UTC time on the review. Mango cannot see or cancel a Mailchimp campaign.
4. **Replace the form everywhere it appears.** Until then the old form keeps collecting. Export the audience again and import it with the same presets, the same consent answers and the doubtful file. New people come in, changed people are updated, and unchanged rows are skipped.
5. **Start small from the new sender.** Finish sender and DNS checks first. Send the first letters to people who joined or clicked recently, by tag or `member_rating`, and widen while bounces and complaints stay low. Mango sends only as fast as the delivery provider allows, so give a large letter time before its deadline.

### Switch Mailchimp off

It is safe when all of these are true:

- the welcome automation has nobody left inside;
- nothing is scheduled in Mailchimp;
- a last audience export, taken after the old form came down, has been imported;
- at least 30 days have passed since the last Mailchimp send, because its unsubscribe links must keep working;
- the owner has saved the exports and ended the link with **End parallel connection**.

**Undo import** reverses a completed import and keeps every opt-out. Undo the latest import first. Undo does not recall mail.

These paths are a **documented format, tested on synthetic files shaped from the published help page, not on a real export**. The generic CSV presets still work for a file you have edited. They keep only mapped columns and need full consent evidence on each row.

## Move from Kit

Kit was called ConvertKit. Follow this order, whether a person or an agent does the work. Signing in to Kit, answering for consent, publishing the download and pressing **Start import** are the owner's. Mango offers no agent tool for the import itself.

### Ask the owner for these

1. **Subscriber export.** [Kit exports the people a filter shows](https://help.kit.com/en/articles/2502489-how-to-export-subscribers-in-kit) as a CSV and emails a link that lasts five days. Export every [status](https://help.kit.com/en/articles/2502651-the-subscriber-profile-page-and-status): Confirmed, Unconfirmed, Unsubscribed, Bounced, Complained and Blocked. A large list arrives as several files. Ask **when** each file was exported: Kit gives no consent time, so Mango needs that one. First rename any tag with a comma in its name, because the Tags column separates tags with commas.
2. **Doubtful people.** Ask which people never plainly asked for this email. Export each such tag on its own.
3. **Sequences.** Every email, its wait, what starts it, and who is inside now. No file holds them. The owner copies them or reads them through Kit's API.
4. **Past letters**, if they are wanted. See [below](#bring-the-letters-from-kit).
5. **What is scheduled**, with its date, time and zone, and every place a Kit form, landing page or download link appears.
6. **The newsletter time zone.** Set it with `mango.settings.time_zone` or under **Settings → Newsletter time zone** before any letter gets a time.

### Import the subscriber files

Choose all the files together under **Audience → Import contacts** and give every one the preset **Kit (ConvertKit) subscriber export**. The Status column decides, not the file's name:

| Status in Kit | In Mango |
| --- | --- |
| Confirmed | Subscribed when the owner attests to the consent, otherwise non-subscribed |
| Unconfirmed | Pending: no letters until the person confirms |
| Unsubscribed or cancelled | Unsubscribed |
| Bounced, complained or blocked | Suppressed |
| Missing, or any other word | Non-subscribed |

- **Consent.** Fill in **Email consent evidence**: sender, category `newsletter`, frequency and countries. Name every country found in the files, separated by commas. Kit estimates the location, but a person placed outside the named countries still stays non-subscribed. Press **Preview import**. Under **Source-held consent**, each file with confirmed people then asks for the typed source name, such as `Kit — confirmed.csv`, the **export creation time in UTC**, and **I attest** or **Not sure** on six statements: the sender above collected this audience; the consent covered that category; that was the disclosed frequency; it covered those countries; the consent wording you entered is the original, or Kit holds it; and the list was not purchased, rented or scraped. Preview again after answering. A time later than now, such as local time typed in New Zealand, makes everybody in that file non-subscribed. When people who get your emails now would stop getting them, the preview says how many: do not start until that number is what you want. **Not sure** is a valid answer. Use it for a doubtful file: those people stay non-subscribed even though they are in the confirmed file too.
- **What it records.** Permission held by Kit, never a confirmation Mango collected, with an unknown consent time. **Created date and time** stays a profile field. It is not a consent time.
- **Tags** become tags. Location, attribution and custom fields become profile fields. Both work in segments.
- **Greetings.** Kit's first name becomes the contact's name, and a last name stays a profile field. Kit's `{{ subscriber.first_name }}` is `{{displayName | fallback: there}}` in Mango. A reader with no name gets the fallback.
- **Dormancy.** The files hold no opens or clicks, so the no-history window starts when the import finishes. An old created date makes nobody dormant.

### Bring the letters from Kit

Kit has no file export for broadcasts. Its [API](https://developers.kit.com) reads each one with its content, send time and statistics, using a key the owner creates in Kit. Lay out what it returns as below, make a ZIP, and import it under **Audience → Import contacts**:

```text
emails/emails.csv                       one row per letter
emails/campaigns_content/<id>.html      the letter's own HTML
```

Give `emails.csv` the columns `id`, `title`, `subject` and `sent at`, then any figures to keep, such as `recipients`, `opens` and `clicks`. Give it no email address column. One ZIP holds up to 500 letters. They become read-only imported history with Kit's figures and send nothing. An agent finds one with `mango.newsletter.report` and `{"imported_only":true,"search":"reading corners"}`.

### Change over without sending anything twice

1. **The scheduled letter goes out from one product.** Let Kit send it and start Mango with the next one, or cancel it in Kit first. Mango cannot see or cancel a Kit broadcast.
2. **People halfway through a sequence** finish in Kit. Stop new people entering it, but keep it running and keep the Kit plan that runs it. Imported people never enter Mango's welcome.
3. **New readers** get Mango's [welcome series](./agents.md#manage-a-welcome-series): up to ten emails, one to seven days apart. It starts for everyone who confirms through a Mango form or page, whichever one it was. A series stops by itself after 30 days unless the owner sets more, up to 365, so ask for that before turning it on.
4. **The free download.** The owner attaches the PDF under **Audience → Signup landing pages** as a lead magnet, or under **Audience → Hosted form and embed → Signup guide**. The page a reader sees after confirming then offers it. Unlike Kit, Mango sends nothing to someone who is already subscribed, so give current readers the file another way, such as a link in a letter. See [Offer a downloadable guide](./signup-and-consent.md#offer-a-downloadable-guide).
5. **Replace every form and link.** Until then Kit keeps collecting. Mango has no live link to Kit, so before each Mango letter export every status again and import the files with the same preset and answers. New people come in, an unsubscribe made in Kit is applied, and unchanged rows are skipped. Someone Mango has but no fresh file holds changed address or was deleted in Kit: the files cannot say so, and Mango would keep writing to the old address, so look for them. Someone who leaves through Mango must also be unsubscribed in Kit while Kit still writes to them.
6. **Start small from the new sender**, by tag, and widen while bounces and complaints stay low.

### Switch Kit off

It is safe when all of these are true:

- nobody is left inside a sequence and nothing is scheduled in Kit;
- no form, landing page or download link still points to Kit;
- a last export of every status, taken after that, has been imported;
- at least 30 days have passed since Kit's last email, because its unsubscribe links must keep working;
- the owner has saved the exports and the old letters.

This is a **documented format, tested on synthetic files shaped from the published help page, not on a real export**. Kit's help names the columns without publishing their exact headings. Mango reads **Email address**, **First name**, **Status** and **Tags**. If a real file uses another heading for one of these, rename it in a copy.

## Mailchimp full account export

Mailchimp's [account export](https://mailchimp.com/help/export-back-up-data/) puts audiences, emails, templates and more into one ZIP. Mango reads that ZIP in one review: audiences by status, sent emails as imported history and templates as library templates, with a reconciliation report and an undo. This route is a **documented format, tested on synthetic files shaped from the published help page, not on a real export**. No real export has been reconciled yet.

### Request the export

In Mailchimp, open your profile, then **Account → Settings → Manage my data**. Tick the data you want, choose a time frame and press **Export Data**. Mailchimp allows one export every 24 hours and emails you when the ZIP is ready to download from the same page. Mango reads the ZIP itself, so upload a ZIP and not the loose files. To leave a folder out, delete it from a copy of the ZIP and keep the original.

### What the export holds and what Mango does with it

Mango recognises each part from its folder names, file names and CSV headers, never from the tool's name.

| In the export | In Mango |
| --- | --- |
| Audience folders: cleaned, subscribed, transactional (non-subscribed) and unsubscribed CSV files | Contacts, each file with its matching Mailchimp preset: cleaned becomes suppressed, transactional becomes non-subscribed, unsubscribed stays unsubscribed. Tags, groups and other columns stay on the contact. Subscribed rows become subscribed when the owner attests to the consent, or with the full consent evidence below. |
| Emails CSV with a `campaigns_content` folder of HTML and TXT | Read-only **imported history**: title, subject, the send time and result figures exactly as the source states them, and the content. Each has **Copy into a new draft**. |
| Templates folder of HTML | **Draft starters**: ordinary drafts you edit, check and approve like any other. |
| `reports/granular_activity` CSV files | Historical clicks and open estimates on matching contacts, linked to imported campaign history at the original times. The CSV must name `campaign_id,email,action,timestamp`; optional `url` or `link` identifies a clicked link. |
| Other reports (aggregate activity and geography) | Kept as raw source, not imported. |
| Gallery images and files | Kept as raw source, not imported, with a count. |
| SMS, custom events, appointments, ecommerce products and orders | Kept as raw source, not imported. |
| Content files with no row in the emails CSV, or anything unrecognised | Kept as raw source, not imported. |

Mailchimp's export does not contain deleted audiences, billing receipts, third-party data, or website, landing-page and ad content, so none of these can move in.

Imported history and library templates carry no schedule, approval or delivery authority. Reports and "sent" rows stay source records: they never create a delivery, acceptance, campaign count, result figure or revenue in Mango.

Imported clicks count for dormancy at their original times. Imported opens are estimates and never engagement. The contact timeline labels both as imported and names their source file. Unknown addresses, invalid times, unsupported actions, malformed rows, invalid links and missing campaign identities are counted and dropped by named reason in reconciliation. The importer never creates Mango send facts, results or attribution, and never changes consent from activity rows. The Mailchimp API activity pull and other incumbents’ history remain unimplemented. Scoring, activity segments, sunsetting and send-time optimization still owe consumption of these facts.

### Preview, import and undo

1. Under **Audience → Import contacts**, choose the ZIP. The file list shows it as a whole account export.
2. Enter the consent evidence once for the whole archive: brand or legal sender, message category, disclosed frequency, destination jurisdiction, consent version and the original consent text. Supply only what people actually saw. A subscribed row also needs its own opt-in and confirmation times (`OPTIN_TIME`, `CONFIRM_TIME`); or the owner's **Source-held consent** answers for that file. With neither, it imports as non-subscribed with the standard warning.
3. Press **Preview import**. Preview writes nothing. Per audience file it shows created, updated, duplicates in that file and across files, rejected rows with reasons, unknown consent, unsubscribed and cleaned. It also lists every content change and every folder kept as raw source, not imported.
4. Press **Import archive**. Mango keeps the original ZIP as the import's raw source, with a content hash of the archive and of every entry; the import record lists each entry with its hash. Contacts, content and engagement then advance in bounded steps (at most 50 engagement/coverage writes per continuation); **Continue import** resumes an interrupted one.
5. **Undo this import** removes the imported contacts, drafts and history records that nobody has changed. It keeps and lists, with the reason, any contact or draft edited after the import, any contact who unsubscribed or was suppressed since, any contact who existed before, and anything scheduled or sent since. It never erases an opt-out, a suppression or send history.

Undo removes the archive’s imported engagement facts and its no-history coverage, including facts on contacts it keeps. Repeating an applied archive creates no duplicate facts. Contact merges move these records to the survivor; erasure removes the erased contact’s facts; installation backup and restore carry both facts and move-in completion times.

An address in two files takes the most restrictive status, so an address that is both subscribed and unsubscribed imports as unsubscribed. An address already opted out in Mango stays opted out. A contact that was already in Mango keeps its name; the name in the export is kept on the contact's import record. Cleaned and unsubscribed contacts are never sendable. Importing the same archive with the same consent evidence a second time changes nothing; after an undo, it applies again cleanly and keeps every opt-out. The order of files inside the ZIP does not change the result.

### HTML and merge tags

All imported HTML is reduced to Mango's restricted email HTML. Document heads, scripts, styles, comments, forms, and unsupported tags and attributes are removed. Links without an HTTPS address lose the link but keep their text, and images without an HTTPS address and explicit width and height are removed. Each change is listed in Preview and on the record. Four Mailchimp merge tags (documented on its [merge tag cheat sheet](https://mailchimp.com/help/all-the-merge-tags-cheat-sheet/)) become Mango fields: `*|FNAME|*` the contact's name, `*|UNSUB|*` the unsubscribe link, and `*|LIST:ADDRESS|*` and `*|LIST:ADDRESSLINE|*` your postal address. All others are left as written. Mango does not guess their meaning: a draft that still contains one fails the personalisation check, which blocks approval until you replace the tag with a Mango field or delete it.

### Reading the reconciliation report

After an import, **Download reconciliation report** gives a Markdown file with no secrets. It opens with the application ID, the ZIP's SHA-256, the state with its started, imported and undone UTC times and, for an Owner or Admin while Mango still holds the archive, the SHA-256 of `reports/newsletter-copies-v1.json`. Importing identical bytes again creates a new application with a new ID. For each audience file, source rows equal created + updated + duplicates + rejected + skipped, and the **Adds up** column says whether they do. The emails CSV and templates follow the same rule. The report also lists the kinds kept as raw source, rows with unresolved consent, every audience row with its outcome, every rejected row with its reason, each history record and draft with its state and, after undo, every contact kept with its reason. Check that each file's source rows match the row count in your own copy of the export.

### Check outside email copies against a frozen newsletter

An Owner or Admin can make this private, read-only comparison in the signed-in
API. Use one applied ZIP from **Audience → Import contacts**. Import itself
changes the workspace. Check the preview before importing anything.

The ZIP must contain one imported history row for the outside `campaign_id`
in the emails CSV and an original `reports/newsletter-copies-v1.json`.
This is a supplementary Mango format. No provider export is assumed to
include it. Use only an authorized source record covering silent recipients.
Never construct rows from clicks, opens, send totals or current membership.

```json
["garden","spring","2026-12-20T18:00:00.000Z","2026-12-21T18:00:00.000Z",2,[
  ["c1","email","reader@example.test","2026-12-21T12:00:00Z","accepted"],
  ["c2","email","silent@example.test","2026-12-21T07:00:00-05:00","accepted"]
]]
```

The fields are source account ID, outside campaign ID, period start and end,
expected distinct copies across all dispositions, then rows. Each row gives
copy ID, `email`, original destination, occurrence with zone and disposition
(`accepted`, `rejected` or `unknown`). IDs use 1–80 letters, digits, underscores
or hyphens. Use ISO seconds with optional 1–3 fractional digits and Z or
±HH:MM. Period and query bounds require UTC milliseconds, start included
and end excluded. The period must end by upload. Limits are 1 MiB of UTF-8
JSON, 5,000 copy rows and 5,000 frozen destinations on one approved single-email
newsletter. Regular [ZIP limits](#limits-for-a-full-export) apply.

**Keep a private record when the import finishes.** Save the reconciliation
report. Its body names the application ID, ZIP digest, state, imported UTC
time and newsletter entry digest, so a renamed file still identifies the
application. A report downloaded before Mango added the application ID has
no `Application ID` line. Identify that application by the ZIP digest and
imported time, as below. The report never holds the comparison selectors.
Retain the newsletter campaign and approved revision IDs, group, source
account, outside campaign ID and exact UTC window separately.

1. **Find the original import.** Under **Audience → Import contacts**, each
   archive import shows its application ID, state and imported UTC time.
   **Show older imports** loads the next imports and restarts from the newest
   if its position expired. In the API, start with
   `GET /api/audience/archives`. The `archives` array shows up to 50 imports,
   newest first by creation time, with descending ID breaking ties. For each
   non-null `nextCursor`, pass that value URL-encoded to
   `GET /api/audience/archives?cursor=VALUE`. Follow it even after a short or
   empty page because withdrawn records can be hidden. Stop at `null`.
   Restart from the first page to see newer arrivals or if a cursor expires
   after 24 hours.
2. **Verify the application.** Read `GET /api/audience/archives/{id}` with the
   report's ID, or for an older report the unique import whose ZIP digest and
   application time match its SHA-256 and imported time. The API gives `archive.appliedAt`
   in Unix milliseconds. Require `state` of `applied` and `undoneAt` of `null`.
   Filenames can repeat, and applying identical bytes after undo gives a new
   ID with the same digest. Never substitute another import or reimport to
   recover the original. If you cannot identify it uniquely, stop.
3. **Check the newsletter.** Verify the exact approved `revision.id` in
   `GET /api/campaigns/{campaignId}` against the pair saved at approval.
   Choose `total` for the whole frozen audience.
   For a subject test, `sample` and `remainder` refer to the assignments frozen
   at approval. Neither group reconstructs who was waiting at a past decision
   or what anyone knew then.
4. From the same origin, POST JSON to
   `/api/audience/archives/{id}/newsletter-overlap` with the saved IDs and digest.
   Keep both request and answer private.

```json
{
  "campaignId": "CAMPAIGN_ID", "revisionId": "REVISION_ID", "group": "total",
  "archiveSha256": "REPLACE_WITH_ZIP_SHA256", "source": "garden", "outsideCampaignId": "spring",
  "from": "2026-12-20T18:00:00.000Z", "to": "2026-12-21T18:00:00.000Z"
}
```

Check the returned `archiveId`, `archiveSha256` and UTC `appliedAt` against
the verified import. Match `entrySha256` to the original report JSON entry
in the archive detail. Verify the campaign, revision, group, source, outside
campaign and requested `from` and `to`. Compare the file's declared `period`
with that window and check `approvedAt` and `observedAt`.

`observed` counts distinct frozen addresses with accepted copies in the
window, ignoring case. Identical copies count once. Conflicting copy IDs,
unknown dispositions, count discrepancies and period gaps leave coverage
`partial`. Even `as-declared` only describes this file. Unmatched recipients
stay unresolved. **Zero means unknown and never clears a send.**
The comparison cannot establish prior knowledge, permission or delivery.

If unavailable, check the IDs, original file and active access. Undo, Business
Stop or any contact erasure since upload blocks this read because raw reports
can include people outside the imported audience. Discard old results after
withdrawal. Recheck only with current authority and valid evidence. Never
restore erased data or retry a send from this comparison.

**Protect the original ZIP and backups.** Import undo can leave the raw
report in storage, including silent recipients. Keep archive IDs, cursors,
reports and copy data private. Block access at every ingress and origin
during recovery. Retained bytes give no authority to use a withdrawn report.

### Limits for a full export

One archive is read inside a single Worker request (128 MB memory). These limits come from measuring the reader on generated archives under a capped heap:

| Limit | Value | Why |
| --- | --- | --- |
| Uploaded ZIP | 16 MB | The ZIP is held in memory and stored as custody. A 14 MB ZIP holding 15 MB of gallery images peaked at about 31 MB. |
| Entries | 5,000 | Bounds directory checks and per-entry hashing. |
| Engagement rows per archive | 10,000 | A larger granular-activity export is refused visibly before import; request a shorter time frame. The existing 12 MB retained-text and ZIP limits also apply. |
| One expanded entry / all entries | 64 MB / 160 MB | Entries stream through inflate and hashing and are never written to disk; only text kept for review stays in memory. 124 MB of expanded reports peaked at about 115 MB of heap and buffers (70 MB of process growth), down from 193 MB before streaming. |
| Expanded text read for review | 12 MB | Audience CSVs, the emails CSV, content and templates are held as text. The worst case measured, 5,000 rows plus 600 HTML files and 11.25 MB of text, peaked at about 75 MB. |
| Audience rows | 5,000 per archive | Each reviewed row holds a snapshot: 5,000 rows peaked at about 81 MB, and 10,000 ran out of memory under a 150 MB heap. A larger audience imports as individual CSV files, up to 50,000 rows per review. |
| Compression ratio | 100 to 1 for entries over 1 MB | Refuses expansion bombs before inflating them. |
| History records / library templates | 500 / 100 per archive | Content is written in pages of 20 after the import starts; a larger export is refused with a request to export a shorter time frame. |

Mango refuses an archive, saving nothing and naming the reason, when it is not a ZIP or is truncated, split or ZIP64, or when an entry has an absolute or `..` path, a duplicate name, a symbolic link or encryption. Entries that overlap, use an unknown compression method, fail their CRC, disagree with their header or exceed a limit are refused the same way. Archives nested inside the export are never opened: they are skipped and counted as kept as raw source. A larger export gets a plain message naming what to take out: import the audience CSV files as above, then the same ZIP without its `audiences` folder, or export again with a shorter time frame and without the gallery.

The sample archive is built by `tests/move-in/archive.ts` from sample files under `tests/move-in`, which use reserved addresses only.

## Keep permission intact

A subscribed candidate needs valid original opt-in and confirmation timestamps, with confirmation at or after opt-in, and the six original scope fields: brand or legal sender, message category, disclosed frequency, destination jurisdiction, original consent text and consent version. Supply only evidence you actually hold. Capture IPs are provenance; they cannot replace timestamps or scope. Record creation dates are never suggested as consent timestamps.

Across presets, status columns and duplicate rows, the most restrictive state wins: **suppressed → unsubscribed → non-subscribed → pending → subscribed**. Cleaned, bounced, hard-bounce, complained and blocked become suppressed; transactional becomes non-subscribed; unconfirmed and pending confirmation become pending. Unknown status words reject the row for review. Existing opt-outs remain opted out, including when the address has an erasure opt-out record.

Only contacts with confirmed consent can enter a send. Campaign review excludes opted-out contacts, and dispatch checks their status again. Importing a file or choosing a preset never grants permission to send.

## beehiiv, Omnisend and Customer.io CSV exports

Under Audience → Import contacts, choose the matching source preset for each CSV.
Use the original `email` (or `Email Address`) and marketing `status`,
`subscription_status` or `emailStatus` columns. beehiiv `active` and explicit
subscribed states can carry source-held email evidence after the separate source
attestation. Customer.io's `unsubscribed=false` alone does not assert a subscription;
without an explicit subscribed state the contact stays non-subscribed.
beehiiv calls a reader who unsubscribed `inactive`, so Mango records an opt-out
for them. beehiiv does not tell those apart from readers it switched off for
showing no activity: they can join again themselves. An address on beehiiv's
suppression list can still read `active` in the export. Send that list too, as
**CSV: cleaned**. The same holds for somebody who asked to leave by phone or in
person and is marked only by a tag or a note: import those addresses as
**CSV: unsubscribed**, because Mango never reads a tag or a note as an opt-out.
Mango does not see who leaves in the old tool after the export. Before the first
issue, look there once more and import whoever has left since, the same way.

Unsubscribed, bounced, cleaned, complained and suppressed states always restrict
sending, including a separate true `unsubscribed`, `bounced` or `suppressed` flag.
Missing or unfamiliar states stay non-subscribed. A mapping cannot hide those
source restrictions. Existing Mango opt-outs and suppressions still win.

Each original attribute, including beehiiv's `subscription_tier`, is retained in the
contact profile; `attributes` or `properties` may contain a JSON object. `tags`
accepts a JSON array of names or comma/semicolon-separated names. Lists and segments
are retained as `importedTopics` for review; membership alone grants no consent.
Original `consent_timestamp`, `email_consent_timestamp`, `subscribed_at` and
`updated_at` are read as source facts. If no source time exists, explicitly supply
the export creation time in the attestation; Mango labels that evidence time unknown.
Without it those people stay non-subscribed. The Import page takes a date with a clock
time in UTC, such as 2026-01-31 09:00, and says how many people need it. An agent's
plan asks for it with the other questions.

Preview first. The source-held consent section starts unanswered and requires each
statement and the typed source name; “Not sure” keeps the source non-subscribed.
Preview again after changing answers. Preview and the downloadable reconciliation
report count incumbent-held, confirmed and absent evidence separately. Apply only
starts the reviewed contact import: it creates no campaign, flow or delivery.
These presets read CSV files; they do not pull APIs or run parallel synchronization. SMS still requires its independent original evidence and never inherits
an email subscription.

## Klaviyo list or segment CSV

In Klaviyo, open **Audience → Lists & segments**, choose the list or segment, then choose **Manage list** or **Manage segment → Export to CSV**. Select **Email**, **First Name**, **Last Name**, **Email Marketing Consent**, **Email Marketing Consent Timestamp** and **Email Suppressions**, along with any profile properties you want to keep. The suppression column matters because Klaviyo can report a suppressed profile as subscribed. To also move global suppressions outside this list, export **Audience → Profiles → View suppressed profiles** and apply that file first using **CSV: cleaned**. [Klaviyo export instructions](https://help.klaviyo.com/hc/en-us/articles/115005078687) · [Klaviyo migration instructions](https://help.klaviyo.com/hc/en-us/articles/4401830387099) · [Klaviyo consent and suppression](https://help.klaviyo.com/hc/en-us/articles/360037101072)

In Mango, open **Audience → Import contacts**, upload the list or segment file and choose **Klaviyo list or segment CSV**. Preview the contact mapping, statuses and any rejected rows. Suppression takes precedence over consent, unsubscribe stays in force and never-subscribed profiles stay non-subscribed. If you can attest to the original email consent, complete **Source-held consent** and preview again. Where the suppression column is missing, subscribed rows stay non-subscribed. Imported SMS opt-outs stay tied to the exported phone number. The list export’s SMS status and timestamp are retained for reference, and Mango requires the original SMS collection point and disclosure to enable SMS marketing.

Press **Start import** and check the reconciliation report. Imported profile properties and timestamps, including activity dates and predictive fields if exported, are kept as source profile fields. When duplicate rows are consolidated, the report flags rows whose profile fields stay only in the source file. The first campaign review uses the original consent date and may exclude dormant contacts under its inactivity policy. The separate **CSV: cleaned** import uses the address and suppression state from a global suppression export. Keep that file for its original reasons, timestamps and any unmapped fields.

A list or segment CSV carries the profiles in that export. Klaviyo does not include segment rules, complete event history or other list memberships in this file. Use the API move-in below for reviewable list and segment snapshots and supported history. The CSV path was tested with synthetic files shaped from Klaviyo’s published format.

## Read an ActiveCampaign or Klaviyo API export

The Import page can read one export using an Owner/Admin credential. Supply the
ActiveCampaign account API origin under `api-us1.com`, `api-us2.com`, `api-eu1.com`
or `activehosted.com`, or Klaviyo's `https://a.klaviyo.com`. The key goes only in
that provider's HTTPS authentication header and is cleared from the form after
the read. Mango does not retain a connection, log the key, follow redirects or
accept pagination to another origin. A refused, incomplete or over-limit read
imports nothing; there is no background retry.

The read creates a reviewable CSV bundle, not contacts. Preview its original
scope and source attestation, then explicitly start the reviewed import.
ActiveCampaign reads contacts, restrictive list statuses, list names, tags,
custom fields and automation names/statuses. Automations remain an outline;
trigger and action definitions unavailable from this API are named as such.
CSV exports can use the ActiveCampaign preset too, with the same restrictions.

Klaviyo reads profiles and their email subscription method/time, suppressions,
custom properties, list and segment membership, templates, metric-labelled
order/engagement events and flow-action outlines. Lists and segments become
explicitly named import-time review snapshots. Unsupported source conditions
remain in the report; they are not silently translated into live rules. Neither
membership nor payment grants consent. Templates go through Mango's existing
restricted HTML conversion into the library. Source history retains its original
time; opens do not count as a click or purchase. Nothing activates an abandoned
cart flow. Use **Klaviyo list or segment CSV** for a file downloaded from the Klaviyo dashboard.

Conservative SMS default: the API export preserves source SMS evidence for
review but leaves the phone non-subscribed. A missing per-row time or collection
point never becomes positive SMS consent. Positive incumbent SMS activation
remains held until carrier registration (A2P) is in place; independently complete original native SMS
confirmation columns can use the existing CSV path. Review snapshot topics do
not create additional category-specific consent. APIs read at most 5,000 records
per collection, 50 pages per collection and 100 templates per export. Each page is bounded to 2 MB, all provider reads together to 8 MB, and the reviewed template/history payload to 1 MB. These
are reviewed one-time imports, not a parallel-run synchronization.

API source reads stop at 100 requests for one reviewed export. An incomplete or oversized read is refused as a whole; it does not import a partial audience.

## Brevo email contacts

In Brevo, go to **CRM → Contacts** and choose **Add filter → Marketing → Email → Email campaigns subscriptions**. Export **Subscribed** and **Blocklisted** separately. For each nonempty filter result, select all matching contacts and choose **More actions → Export**. Include **EMAIL** and any attributes you want to keep, such as **CONTACT ID**, **FIRSTNAME**, **LASTNAME**, **LAST CHANGED**, **CREATION DATE** and custom fields. Choose comma or semicolon and download the export from Notifications. [Brevo export instructions](https://help.brevo.com/hc/en-us/articles/5310065850642-Export-your-contacts-from-Brevo) · [Brevo blocklist instructions](https://help.brevo.com/hc/en-us/articles/5311015528594-View-your-blocklisted-contacts-unsubscriptions-complaints-hard-bounces)

In Mango, upload the files in **Audience → Import contacts** and pick the Brevo preset matching each file's filter. Blocklisted addresses are suppressed, including addresses that also appear in the subscribed file. Subscribed addresses need their original consent scope, **Source-held consent** attestation and the CSV export creation time. Brevo's last-change and creation dates remain profile attributes. Mango records the original consent time as unknown. For contacts relying on Brevo consent, the no-history window begins when the import finishes.

Open an imported contact's **Properties** to see the applied row's attributes, including phone and list fields if present. This import applies email campaign status only. Mango reports rows without valid email addresses and identifies duplicate rows whose attributes stay in the source file. Review the rows, press **Start import**, then check the reconciliation report. The Brevo path is tested with synthetic exports based on the documented format.
