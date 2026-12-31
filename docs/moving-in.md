# Moving in from an email tool

Bring your whole list and your past letters to Mango, keep everybody who left off the list, and send the first letter to everybody it should reach. Begin with [Start here](#start-here), whichever tool you come from. Then follow the section for your tool: [Mailchimp](#move-from-mailchimp), [Kit](#move-from-kit), [beehiiv](#move-from-beehiiv), [Omnisend](#move-from-omnisend), [Customer.io](#move-from-customerio), [Brevo](#move-from-brevo), [Klaviyo](#move-from-klaviyo) or [ActiveCampaign](#move-from-activecampaign). For any other tool, use the generic CSV presets in [Importing contacts](./importing-contacts.md).

## Start here

Every move takes the same five steps in this order. A section below says only what is different for that tool.

1. **Ask the owner once** for everything only they can fetch or know: an export of every status, people who never plainly asked for this email, past letters, running automations with who is inside, what is scheduled with its date, time and zone, and every place the old sign-up form appears.
2. **Import the people**, those who left included.
3. **Bring the letters**, if they are wanted.
4. **Change over without sending twice.**
5. **Switch the old tool off** when its list of conditions is met.

### Settle these before the first letter

- **The newsletter time zone.** Mango reads every local send time in one zone and starts with its own default, not the old tool's. The owner chooses it under **Settings → Newsletter time zone**, or names it and an agent sets it with `mango.settings.time_zone`. A later change never moves a time already set.
- **Links in the letters.** Mango blocks an issue that links to a host the owner has not allowed, their own website included. The owner allows it under **Settings → Allowed link hosts**. `newsletter_links` in `mango.setup.status` tells an agent whether the website is still missing.
- **The first yes of each kind.** Where the company's policy names no rule for mail to customers, the first sign-up confirmation, address confirmation and issue an agent asks for each wait for the owner at `/agents`. Tell the owner to expect them.

### Who does what

Your standalone **Look and work** agent or a Business agent with `data:import` and `subscribers:read` can [import the CSV files](./agents.md#import-an-audience). Open its review link as the owner and check the files and scope before it continues. Signing in to the old tool, answering for consent, entering keys, DNS records and importing a ZIP are the owner's.

### What needs a person

Mango does not do these by itself. Name somebody for each before the first letter.

- **Start the agent every day.** An agent works only when somebody or something starts it. Until it runs daily, read the reply mailbox yourself: a reader can ask there to stop.
- **Record a stop that arrives by reply, phone or in person.** Open the person under **Audience** and press **Record email opt-out**. It counts from that moment, also for a letter that is still leaving.
- **Make backups** as described in [Keep Mango running](https://github.com/just-every/run-mango/blob/main/OPERATIONS.md#keep-mango-running) and keep them away from the installation.
- **Read the result of every letter.** Compare accepted with approved, and read why anybody was skipped.

### How the people come in

1. Unzip the download and keep each file separate. Choose the email contacts, not campaign reports or SMS exports.
2. Under **Audience → Import contacts** choose all the files together and give each the preset for its tool. The preset decides how Mango reads that file's consent and restrictions.
3. Fill in **Email consent evidence** and press **Preview import**. Review the suggested field mapping. Suggestions ignore case, spaces and underscores; absent fields stay unmapped.
4. Check the created, updated, rejected, unsubscribed and suppressed counts and every warning. Preview saves a plan but changes no contacts. A rejected row, such as one without a usable address, is left out and does not stop the others.
5. Press **Start import**. More than 100 rows are written in small steps: 9,000 contacts take several minutes. Repeating the same reviewed file is safe. **Undo import** reverses an import and keeps every opt-out. Undo the latest one first.

What holds for every tool:

- **Whoever left stays off.** Unsubscribed, bounced, cleaned, complained, blocked and suppressed always restrict sending, in this file and in every later one. A missing or unfamiliar status never makes anybody subscribed. Mango never reads a tag or a note as an opt-out: put people who left by phone or in person into a file of their own as **CSV: unsubscribed**.
- **The owner's word on consent.** The old tools export little or no proof of consent. Under **Source-held consent** the owner answers for sender, category, frequency, countries, wording and source, then types the source name. Preview again after answering. Answer **No** when a statement is not true and **Not sure** when you cannot tell: these, or no answer, keep those people non-subscribed. The contact shows permission held by the old tool, never a confirmation Mango collected.
- **The export time.** A file without any consent time also needs the time it was made, in UTC, such as `2026-01-31 09:00`. Mango then records the consent time as unknown. Without it, or with a time later than now, those people stay non-subscribed. When people who get your emails now would stop getting them, the preview says how many: do not start until that number is what you want.
- **Doubtful people.** Put people who never plainly asked for this email, such as a prize draw or a bought list, into one more file as **CSV: non-subscribed** and add it to **every** later import too. They stay off although the main file holds them as well.
- **People who come back.** Import before you send anybody the new sign-up form. An unsubscribed row counts from the moment it is imported, so somebody who left the old tool and has already joined again in Mango would be taken off. If that has happened, leave their row out.
- **People who left and are subscribed in the old tool.** While the old form is up, somebody who left can sign up there again. The old tool tells them that they are on the list, and Mango keeps them off. After such an import **Audience → Import contacts** names them under **People who left and are subscribed in the old tool**, and a preview you make yourself does so before you start. Your agent reads how many there are, never who. Mango writes to none of them and never puts them back. They leave the list when they confirm in Mango or when a later file has them unsubscribed. There are three groups:
  - **Signed up again in the old tool**: an earlier file of that tool had them unsubscribed and this one has them subscribed, or the file holds a sign-up time after they left. Write to them yourself, send your Mango sign-up page and ask them to confirm.
  - **Left, and still subscribed in the old tool**: most of them left in Mango and nobody took them off there. Unsubscribe them there. If a file holds no sign-up time, as with Kit, somebody who left only in Mango and then signed up again there looks the same, so the page cannot rule it out.
  - **Do not ask these people**: they complained, asked never to be written to again, were blocked or deleted, or mail to them failed. Take them off in the old tool too.

  Mango compares the files in the order you import them, so import exports in the order they were made. It knows when a file was made only if the owner gave the export time; it then ignores a file older than the day somebody left. An opt-out from a file counts from its import.
- **Tags and fields.** Tags become tags; every other column becomes a profile field. Both work in segments. Field names become lower case and values are text, so ask for `member_rating` **is** `5`, not a numeric comparison.
- **First names.** The saved name is first and last name together. To greet by first name only, the owner adds a property with the key `first_name` and the type text under **Settings → Custom properties**. It reads the imported First name, and `{{first_name | fallback: "there"}}` then works in letters. Another column works the same way: `skill_level` reads Skill Level.
- **Phones** stay a profile field unless they are in international form and belong to one person. They never carry SMS permission.
- **The year of silence.** Mango leaves out readers who did nothing for 12 months. These files hold no clicks, so for people whose permission the owner attested to, the 12 months start when the import finishes, and the first letter reaches them. A Klaviyo file with its own consent time counts from that time.
- **Later exports.** Until the old tool is off, export again and import with the same presets, the same answers and the doubtful file. New people come in, changed people are updated, unchanged rows are skipped and whoever left is taken off. When you or your agent imports a list again, Mango shows your last answers and their date. If they are still true, press **Use these answers**, type the source name, enter the export time if it is asked for, and preview again or save them for your agent. Mango knows a list by its preset and file name, apart from a date in it, so give the file the same name each time. Mailchimp puts a new code in every name.

See [Importing contacts](./importing-contacts.md) for limits, evidence, resume and undo.

### Letters from any tool

Mailchimp's account export brings its letters by itself. For another tool, lay the letters out like this, make a ZIP and choose it under **Audience → Import contacts**:

```text
emails/emails.csv                       one row per letter
emails/campaigns_content/<id>.html      the letter's own HTML
```

Give `emails.csv` the columns `id`, `title`, `subject` and `sent at`, then any figures to keep, such as `recipients`, `opens` and `clicks`. Give it no email address column. One ZIP holds up to 500 letters. They become read-only imported history with the old tool's own figures and send nothing. An agent finds one with `mango.newsletter.report` and `{"imported_only":true,"search":"reading corners"}`, and reads its message when the search matches only that letter.

### When a file has other headings

These paths are **documented formats, tested on synthetic files, not on a real export**. A tool can name its columns differently from what its help says. Look at the preview: a column Mango did not recognise as the address, status or tags stays a plain field, and people without a recognised status stay non-subscribed. Rename the heading in a copy of the file to one Mango understands. Your tool's section lists them.

## Move from Mailchimp

### Mailchimp: ask the owner once

1. **Audience export.** In Mailchimp open the audience, choose **Export Audience**, then download the ZIP. [Mailchimp's export help](https://mailchimp.com/help/view-export-contacts/) says it holds one CSV per status and stays available for 30 days. Unzip it and use the email files, never the SMS folder. This export leaves out archived contacts. [Export them separately](https://mailchimp.com/help/archive-unarchive-contacts/), so that the counts add up and nobody archived is taken for a new person.
2. **Doubtful people.** Ask which people never plainly asked for this email: a prize draw, a bought list, a customer added at the till. Export each such tag or segment on its own.
3. **Account export** with **Emails** and **Templates** ticked: **Account → Settings → Manage my data**. Mailchimp allows one every 24 hours, so ask early. Leave **Reports** out unless past clicks matter.
4. **Welcome automation.** Its emails, delays and starting trigger, copied or in screenshots. No export holds them.
5. **What is scheduled**, with its date, time and the time zone Mailchimp shows it in, and every place the old sign-up form appears: site, checkout, QR code, social profiles.

### Mailchimp: import the people

| Email contact file | Mango preset | Result |
| --- | --- | --- |
| Subscribed | Mailchimp subscribed file | Subscribed when the owner attests to the consent, otherwise non-subscribed |
| Unsubscribed | Mailchimp unsubscribed file | Unsubscribed |
| Non-subscribed | Mailchimp non-subscribed file | Non-subscribed |
| Cleaned | Mailchimp cleaned file | Suppressed |
| Archived | Mailchimp non-subscribed file | Non-subscribed. Put anybody who had asked to stop into the unsubscribed file |
| Doubtful people, by tag or segment | Mailchimp non-subscribed file | Non-subscribed, even though they are in the subscribed file too |

Without the doubtful file, the subscribed file alone would make those people subscribed.

- **Consent time.** Mailchimp exports a time and an IP address, not the wording people saw. `CONFIRM_TIME`, then `OPTIN_TIME`, then `LAST_CHANGED` gives the evidence time, so no export time is asked for unless a row holds none.
- **Tags** can hold commas. **Groups** become profile fields.

### Mailchimp: bring the letters

Import the account export ZIP next. Take the `audiences` folder out of the ZIP first: the people are already in, and that folder cannot take the doubtful file with it, so it could make those people subscribed. If Mango says the ZIP expands to too much text or has too many engagement rows, take out `reports/granular_activity` too. Letters keep their total figures without it. What is lost is who clicked what. Sent emails become imported history with Mailchimp's own result figures. An agent reads them with `mango.newsletter.report` and `{"imported_only":true,"search":"gift guide"}`, and reads one letter's message when the search matches only that letter. They are Mailchimp's counts, never Mango's results. See [Mailchimp full account export](#mailchimp-full-account-export).

### Mailchimp: change over without sending twice

1. **Link the two while both send.** After the import, the owner opens **Settings → Mailchimp restrictions** and enters the data center, audience ID and API key there, never in a chat. Mango then reads unsubscribes and bounces before approval and each handoff, and writes its own back. Without this link, import a fresh audience export before each send.
2. **People halfway through the welcome** stay in Mailchimp. Mailchimp exports neither who is waiting nor at which step. Stop new people entering the automation, but do not pause it: let it finish for those inside. Mango's welcome takes only people who confirm after it is activated, so imported people never enter it.
3. **The scheduled campaign goes out from one product.** Either let Mailchimp send it and start Mango with the next one, or cancel it in Mailchimp, see it back in drafts, and only then schedule it in Mango. Check that Mango's newsletter time zone is the one the old time was in, and compare the exact UTC time on the review. Mango cannot see or cancel a Mailchimp campaign.
4. **Replace the form everywhere it appears.** Until then the old form keeps collecting. Export the audience again and import it with the same presets, the same consent answers and the doubtful file. New people come in, changed people are updated, and unchanged rows are skipped. Somebody who left and signs up again on the old form stays off in Mango, although Mailchimp tells them that they are on the list. After each import, look at [who left and is subscribed there](#how-the-people-come-in), and send those who signed up again Mango's own form. Take the old form off first, because Mango sees them only in the next export.
5. **Give the first large letter time.** With Run Edit Run's mail, imported people did not confirm there, so at most 200 letters an hour and 1,000 a day reach them: 1,448 people take until noon of the next day. Approval stops when the deadline is too early and names a later one. Read [what that check cannot see](./approval-and-sending.md#reach-everybody-before-the-deadline).
6. **Start small from the new sender.** Finish sender and DNS checks first. Send the first letters to people who joined or clicked recently, by tag or `member_rating`, and widen while bounces and complaints stay low.

### Mailchimp: switch it off

It is safe when all of these are true:

- the welcome automation has nobody left inside;
- nothing is scheduled in Mailchimp;
- a last audience export, taken after the old form came down, has been imported;
- at least 30 days have passed since the last Mailchimp send, because its unsubscribe links must keep working;
- the owner has saved the exports and ended the link with **End parallel connection**.

### Mailchimp: go back

Keep the Mailchimp account until you are sure. To return:

1. Cancel what is scheduled in Mango and stop its welcome. Wait until no copy is leaving.
2. Export the contacts from Mango. In Mailchimp bring in the people who left **first**, then the new readers.
3. In Mailchimp archive the people you kept in Mango without permission, or set them to non-subscribed. Mailchimp still holds them as subscribed. Do not unsubscribe them while the two are linked: Mango takes that as their own stop.
4. **Compare the counts** of subscribed and unsubscribed people on both sides, and find out who makes up every difference, before Mailchimp sends anything. Somebody who came back through the old form is subscribed in one tool and not in the other; **Audience → Import contacts** names those the last import held.
5. Put the old form back, take Mango's off, and keep Mango running for 30 days. The unsubscribe links in its letters must keep working. Pass on to Mailchimp whoever still leaves there.

This move was tried with invented people and stand-ins for Mailchimp and the mail services. No real delivery was tested.

## Move from Kit

Kit was called ConvertKit. Its preset is **Kit (ConvertKit) subscriber export**; an agent names it `kit`.

### Kit: ask the owner once

1. **Subscriber export.** [Kit exports the people a filter shows](https://help.kit.com/en/articles/2502489-how-to-export-subscribers-in-kit) as a CSV and emails a link that lasts five days. Export every [status](https://help.kit.com/en/articles/2502651-the-subscriber-profile-page-and-status): Confirmed, Unconfirmed, Unsubscribed, Bounced, Complained and Blocked. A large list arrives as several files. Ask **when** each file was exported: Kit gives no consent time, so Mango needs that one. First rename any tag with a comma in its name, because the Tags column separates tags with commas.
2. **Doubtful people.** Ask which people never plainly asked for this email. Export each such tag on its own.
3. **Sequences.** Every email, its wait, what starts it, and who is inside now. No file holds them. The owner copies them or reads them through Kit's API.
4. **Past letters**, if they are wanted, read through Kit's API with a key the owner creates.
5. **What is scheduled**, with its date, time and zone, and every place a Kit form, landing page or download link appears.

### Kit: import the people

Give every file the Kit preset. The Status column decides, not the file's name:

| Status in Kit | In Mango |
| --- | --- |
| Confirmed | Subscribed when the owner attests to the consent, otherwise non-subscribed |
| Unconfirmed | Pending: no letters until the person confirms |
| Unsubscribed or cancelled | Unsubscribed |
| Bounced, complained or blocked | Suppressed |
| Missing, or any other word | Non-subscribed |

- **Consent.** Only a file with confirmed people asks for the owner's word, and it always needs the export time. **Created date and time** stays a profile field: it is not a consent time. A local time typed in New Zealand is later than now in UTC.
- **Countries.** Name every country found in the files, separated by commas. Kit estimates the location, but a person placed outside the named countries still stays non-subscribed.
- **Greetings.** Kit's `{{ subscriber.first_name }}` becomes `{{first_name | fallback: "there"}}` once the owner has added the [first_name property](#how-the-people-come-in).
- **Headings.** Kit's help names the columns without publishing their exact headings. Mango reads **Email address** or **Email**, **First name**, **Last name**, **Status** and **Tags**. If a real file uses another heading for the address, a name or the status, an agent names it under `columns` of that file, such as `{ "status": "Subscriber State" }`. On the page, rename it in a copy, as also for the tags. `status_unread` in the agent's plan names a file in which Mango read nobody's status: who left there is then unknown, so do not apply that plan.

### Kit: bring the letters

Kit has no file export for broadcasts. Its [API](https://developers.kit.com) reads each one with its content, send time and statistics. Lay out what it returns as in [Letters from any tool](#letters-from-any-tool).

### Kit: change over without sending twice

1. **The scheduled letter goes out from one product.** Let Kit send it and start Mango with the next one, or cancel it in Kit first. Mango cannot see or cancel a Kit broadcast.
2. **People halfway through a sequence** finish in Kit. Stop new people entering it, but keep it running and keep the Kit plan that runs it. Imported people never enter Mango's welcome.
3. **New readers** get Mango's [welcome series](./agents.md#manage-a-welcome-series): up to ten emails, one to seven days apart. It starts for everyone who confirms through a Mango form or page, whichever one it was. A series stops by itself after 30 days unless the owner sets more, up to 365, so ask for that before turning it on.
4. **The free download.** The owner attaches the PDF under **Audience → Signup landing pages** as a lead magnet, or under **Audience → Hosted form and embed → Signup guide**. The page a reader sees after confirming then offers it. Unlike Kit, Mango sends nothing to someone who is already subscribed, so give current readers the file another way, such as a link in a letter. See [Offer a downloadable guide](./signup-and-consent.md#offer-a-downloadable-guide).
5. **Replace every form and link.** Until then Kit keeps collecting. Mango has no live link to Kit, so before each Mango letter export every status again and import the files with the same preset and answers. New people come in, an unsubscribe made in Kit is applied, and unchanged rows are skipped. Somebody who left and signs up again on the Kit form stays off in Mango: after each import, look at [who left and is subscribed there](#how-the-people-come-in), and send those who signed up again Mango's own form. Someone Mango has but no fresh file holds changed address or was deleted in Kit: the files cannot say so, and Mango would keep writing to the old address, so look for them. Someone who leaves through Mango must also be unsubscribed in Kit while Kit still writes to them; an agent with `subscribers:read` can [list who left since a date](./agents.md#keep-another-tool-in-step).
6. **Start small from the new sender**, by tag, and widen while bounces and complaints stay low.

### Kit: switch it off

It is safe when all of these are true:

- nobody is left inside a sequence and nothing is scheduled in Kit;
- no form, landing page or download link still points to Kit;
- a last export of every status, taken after that, has been imported;
- at least 30 days have passed since Kit's last email, because its unsubscribe links must keep working;
- the owner has saved the exports and the old letters.

### Kit: go back

Keep the Kit account until you are sure. To return:

1. **End what sends in Mango.** Let the last letter finish, or cancel it. Then retire the welcome series under **Flows**: it goes on by itself when only the letters stop. Wait until no copy is leaving.
2. **Change the form.** Put Kit's form back and take Mango's off. Switch on the sequence for new readers in Kit, and test it with an address of your own.
3. **Only then read Mango.** The owner downloads the readers under **Audience → Download contacts CSV**. An agent with `subscribers:read` can [list who left](./agents.md#keep-another-tool-in-step) since the move; no tool gives it the readers' addresses.
4. **In Kit, first unsubscribe the people who left Mango.** Leave out those who signed up again on Kit's form after that: they want the letters. **Audience → Import contacts** names [the ones the last import held](#how-the-people-come-in); ask the owner about each. Also take off everybody Mango kept without permission.
5. **Then add the readers who joined in Mango** and are not in Kit. Do not put them into Kit's welcome sequence when they had Mango's.
6. **Look for old broadcasts in Kit** that are still scheduled from before the move, and delete them.
7. **Compare the counts** of subscribed people on both sides, and find out who makes up every difference, before Kit sends anything.
8. **Keep Mango running at the same address** until 30 days after its last letter, because the unsubscribe links in its letters must keep working. Before each Kit letter, unsubscribe in Kit whoever left through Mango since.

This way was tried with invented people and a stand-in for Kit. Nobody has loaded such files into a real Kit yet.

## Move from beehiiv

1. **Ask the owner once.** Besides [what every move needs](#start-here): the subscriber export, the **suppression list** as a file of its own, and when each was made.
2. **Import the people.** Give the export the preset **beehiiv CSV export** and the suppression list **CSV: cleaned**. An address on that list can still read `active` in the export, so never leave it out. `active` is subscribed when the owner attests to the consent. beehiiv calls a reader who unsubscribed `inactive`, so Mango records an opt-out for them. beehiiv does not tell those apart from readers it switched off for showing no activity: they can join again themselves. `subscription_tier` and other columns stay profile fields.
3. **Bring the letters** as in [Letters from any tool](#letters-from-any-tool).
4. **Change over without sending twice.** Mango has no live link to beehiiv and does not see who leaves there. Follow [the change-over for a tool without a live link](#change-over-from-a-tool-without-a-live-link).
5. **Switch it off** when [these conditions](#switch-off-a-tool-without-a-live-link) are met.

beehiiv's exact column names could not be checked at the source. [These headings](#headings-mango-understands) are read.

## Move from Omnisend

1. **Ask the owner once.** [What every move needs](#start-here), and when the export was made. Export contacts of every email status.
2. **Import the people** with the preset **Omnisend CSV export**. `subscribed` is subscribed when the owner attests to the consent. `unsubscribed`, `bounced` and `complained` stay off; `nonSubscribed` is non-subscribed.
3. **Bring the letters** as in [Letters from any tool](#letters-from-any-tool).
4. **Change over without sending twice** as for [a tool without a live link](#change-over-from-a-tool-without-a-live-link).
5. **Switch it off** when [these conditions](#switch-off-a-tool-without-a-live-link) are met.

[These headings](#headings-mango-understands) are read.

## Move from Customer.io

1. **Ask the owner once.** [What every move needs](#start-here), and when the export was made. Ask for a column that says who is subscribed, not only who is not.
2. **Import the people** with the preset **Customer.io CSV export**. `unsubscribed=false` alone does not say that somebody subscribed: without an explicit subscribed status the person stays non-subscribed. A true `unsubscribed`, `bounced` or `suppressed` always keeps them off.
3. **Bring the letters** as in [Letters from any tool](#letters-from-any-tool).
4. **Change over without sending twice** as for [a tool without a live link](#change-over-from-a-tool-without-a-live-link).
5. **Switch it off** when [these conditions](#switch-off-a-tool-without-a-live-link) are met.

[These headings](#headings-mango-understands) are read.

## Move from Brevo

1. **Ask the owner once.** Besides [what every move needs](#start-here), two exports and when each was made. In Brevo go to **CRM → Contacts** and choose **Add filter → Marketing → Email → Email campaigns subscriptions**. Export **Subscribed** and **Blocklisted** separately: select all matching contacts and choose **More actions → Export**. Include **EMAIL** and any attributes to keep, such as **FIRSTNAME**, **LASTNAME**, **LAST CHANGED** and custom fields. Choose comma or semicolon. [Brevo export instructions](https://help.brevo.com/hc/en-us/articles/5310065850642-Export-your-contacts-from-Brevo) · [Brevo blocklist instructions](https://help.brevo.com/hc/en-us/articles/5311015528594-View-your-blocklisted-contacts-unsubscriptions-complaints-hard-bounces)
2. **Import the people** with the Brevo preset that matches each file's filter. Blocklisted addresses are suppressed, also when they appear in the subscribed file. Brevo's last-change and creation dates remain profile fields, never consent times. The import applies the email campaign status only.
3. **Bring the letters** as in [Letters from any tool](#letters-from-any-tool).
4. **Change over without sending twice** as for [a tool without a live link](#change-over-from-a-tool-without-a-live-link).
5. **Switch it off** when [these conditions](#switch-off-a-tool-without-a-live-link) are met.

The heading **EMAIL** is required. Every other column keeps its own name.

## Move from Klaviyo

1. **Ask the owner once.** Besides [what every move needs](#start-here): in Klaviyo open **Audience → Lists & segments**, choose the list or segment, then **Manage list** or **Manage segment → Export to CSV**. Select **Email**, **First Name**, **Last Name**, **Email Marketing Consent**, **Email Marketing Consent Timestamp**, **Email Suppressions** and any profile properties to keep. Export **Audience → Profiles → View suppressed profiles** too, for people suppressed outside this list. [Klaviyo export instructions](https://help.klaviyo.com/hc/en-us/articles/115005078687) · [Klaviyo consent and suppression](https://help.klaviyo.com/hc/en-us/articles/360037101072)
2. **Import the people.** Give the suppressed profiles **CSV: cleaned** and the list **Klaviyo list or segment CSV**. Klaviyo can report a suppressed profile as subscribed, so without the suppression column subscribed rows stay non-subscribed. Klaviyo gives the original consent time, so the 12 months of silence count from then: people who agreed more than a year ago can be left out of the first letter as dormant. The campaign review says how many. SMS opt-outs stay tied to the exported phone number; SMS marketing needs its own original evidence. The file holds no segment rules, event history or other lists. For those, [read an API export](#read-an-activecampaign-or-klaviyo-api-export).
3. **Bring the letters** as in [Letters from any tool](#letters-from-any-tool). The API export brings templates.
4. **Change over without sending twice** as for [a tool without a live link](#change-over-from-a-tool-without-a-live-link).
5. **Switch it off** when [these conditions](#switch-off-a-tool-without-a-live-link) are met.

Mango reads the headings named in step 1, with or without Klaviyo's leading `$`.

## Move from ActiveCampaign

1. **Ask the owner once.** [What every move needs](#start-here), and when the export was made, or an API key for [one reviewed API export](#read-an-activecampaign-or-klaviyo-api-export).
2. **Import the people** with the preset **ActiveCampaign CSV export**. The status can be a word or ActiveCampaign's number: `1` active, `2` unsubscribed, `3` bounced, `0` unconfirmed.
3. **Bring the letters** as in [Letters from any tool](#letters-from-any-tool).
4. **Change over without sending twice** as for [a tool without a live link](#change-over-from-a-tool-without-a-live-link).
5. **Switch it off** when [these conditions](#switch-off-a-tool-without-a-live-link) are met.

[These headings](#headings-mango-understands) are read.

## Tools without a live link

Only Mailchimp has a live link. For every other tool the files keep the two in step.

### Change over from a tool without a live link

1. **The scheduled letter goes out from one product.** Let the old tool send it and start Mango with the next one, or cancel it there first. Mango cannot see or cancel it.
2. **People halfway through an automation** finish in the old tool. Stop new people entering it. Imported people never enter Mango's welcome.
3. **Replace every form and link.** Until then the old tool keeps collecting.
4. **Before each Mango letter, export and import again.** Then look at [who left and is subscribed there](#how-the-people-come-in), and send those who signed up again Mango's own form. Somebody who leaves through Mango must also be unsubscribed in the old tool while it still sends; an agent with `subscribers:read` can [list who left since a date](./agents.md#keep-another-tool-in-step). Somebody Mango has but no fresh file holds changed address or was deleted there: look for them, because the files cannot say so.
5. **Start small from the new sender**, by tag, and widen while bounces and complaints stay low.

### Switch off a tool without a live link

- nobody is left inside an automation and nothing is scheduled there;
- no form, page or link still points to it;
- a last export of every status, taken after that, has been imported;
- at least 30 days have passed since its last email, because its unsubscribe links must keep working;
- the owner has saved the exports and the old letters.

To return to such a tool, take the steps of [Kit: go back](#kit-go-back) there.

### Headings Mango understands

For beehiiv, Omnisend, Customer.io and ActiveCampaign files, ignoring case, spaces, hyphens and underscores:

| For | Headings |
| --- | --- |
| Address | `email`, `email address` |
| Status | `status`, `email status`, `email marketing status`, `subscription status`, `subscription state`, `email consent`, `email consent status` |
| Kept off when filled with a yes or a time | `unsubscribed`, `unsubscribed at`, `email unsubscribed`, `unsub time`, `bounced`, `hard bounced`, `suppressed`, `is suppressed`, `clean time` |
| Name | `first name`, `last name`, or `name`, `full name` |
| Tags | `tags`, `tag`: names separated by commas or semicolons, or a JSON list |
| Lists and segments, kept for review only | `lists`, `list name`, `segments` |
| Consent time | `consent timestamp`, `email consent timestamp`, `subscribed at`, `optin time`, `confirm time` |
| Last change | `updated at`, `last changed` |
| Country | `country`, `country code` |

Status words read as subscribed: `active`, `subscribed`. As left or blocked: `unsubscribed`, `bounced`, `hard bounced`, `cleaned`, `suppressed`, `complained`. Any other word keeps the person non-subscribed, and the preview says so. `attributes` or `properties` may hold a JSON object, which becomes profile fields.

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

For [your own CSV](./importing-contacts.md#how-consent-is-kept), enter the original sender, message category, frequency, jurisdiction, wording and version. You may attest to explicit email opt-ins with their date and method, or require a separate confirmation. Use the opt-in column only once. A capture IP or a record creation date cannot establish permission.

Across presets, status columns and duplicate rows, the most restrictive state wins: **suppressed → unsubscribed → non-subscribed → pending → subscribed**. Cleaned, bounced, hard-bounce, complained and blocked become suppressed; transactional becomes non-subscribed; unconfirmed and pending confirmation become pending. Unknown status words reject the row for review. Existing opt-outs remain opted out, including when the address has an erasure opt-out record.

Email requires permission for the original scope. Withdrawing an attestation removes the permission it supplied. Campaign review excludes opted-out contacts, and dispatch checks their status again. Importing a file or choosing a preset never grants permission to send.

When duplicate rows are joined, the reconciliation report flags rows whose profile fields stay only in the source file. Lists and segments are kept as `importedTopics` for review; membership alone grants no consent. Starting a contact import creates no campaign, flow or delivery.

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
