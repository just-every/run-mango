# Backup and export

Mango can export your contacts in a form that preserves their consent evidence and opt-outs, and a copy running on your computer can export and restore all of its data. It cannot yet back up and restore a hosted deployment. This page says exactly what exists, so you do not rely on something that is not there.

## What you can export today

Open **Audience** and choose **Download contacts CSV**. You get a file named `audience.csv` with one row per contact and these columns:

`email`, `phone`, `display_name`, `email_status`, `sms_status`, `consent_source`, `consent_timestamp`, `consent_method`, `consent_ip`, `confirmation_timestamp`, `confirmation_ip`, `ledger_json`, any property columns configured by the installation owner, `tags`, one column per profile field, and a final marker column, `__mango_csv_encoding`. Each configured property uses the column name `Property: <key>` and is empty for contacts without a value.

`tags` holds the contact's tags as they are now, each in quotation marks with commas between them. Each profile field that came with an import or a connected shop uses the column name `Field: <name>`, such as `Field: first name`, with its current value. These columns are for reading and for [taking your list to another tool](#take-your-list-to-another-tool). Mango ignores them when it reads its own export back: imported tags and fields return through `ledger_json`, and a tag added or removed in Mango does not, so set those again after a restore.

Use the **Mango audience export** preset for this file. Values in property columns describe the contact at export time. The importer restores property history from the ledger and flags any display value it cannot reproduce. Use a complete local archive to transfer the property definitions and any values held only by an integration profile.

**Export selected contacts** produces a smaller CSV for spreadsheet use. An ordinary CSV import can map the names and property values. Preview identifies skipped local contact IDs, and rows with multiple phone numbers require the full Mango audience export. The selected CSV does not include the consent ledger. Existing restrictions still apply and subscribed status alone supplies no permission.

The first eleven columns are for reading and for spreadsheets. The `ledger_json` column is the lossless part: it holds that contact's complete record, including every consent record, history entries, suppressions, and the opt-out record. Opt-outs are stored as hashes in a portable form, so your installation's secret salt is never in the file. An opt-out or suppression whose address no contact holds any more (for example after the import that created the contact was undone, or after the contact was deleted) is exported on a row of its own with no address: its `ledger_json` names the address only by that portable hash.

When a contact has email time zone evidence, the ledger carries its zone, source and original recorded time. Earlier Mango CSVs restore with no email time zone evidence.

If an older detached opt-out or suppression has no portable mapping, Mango refuses the entire CSV and shows the reason on Audience. It never silently omits that restriction or downloads the error as a CSV. Use the [complete local archive](#export-and-restore-a-local-copy) instead, with `dev` stopped and the matching `.dev.vars` authority retained. This recovery path supports a local copy only; there is no complete hosted backup command.

The local opt-out destination hash is keyed with the installation's private contact secret. Mango also retains `audience_portable_hashes`, a mapping from that local hash to an unsalted SHA-256 hash of the destination with the fixed prefix `mango-audience-export-v1:`. That mapping survives deletion of an opted-out contact so CSV exports can carry surviving restrictions across installations. Erasing a subscribed contact with no surviving opt-out removes its mapping, including prior imported mappings under other installation hashes or the portable identity. The complete local archive also carries the retained mapping.

Portable hashes are not anonymous. Anyone holding the mapping or an export can hash guessed addresses or a dictionary of addresses and compare the results without knowing the installation secret. The same destination produces the same portable hash across installations and exports, so those records can be linked. A row without a readable address still exposes this comparison risk; protect these files and mappings as sensitive personal data.

To keep spreadsheets from running cell contents as formulas, any value that starts with `=`, `+`, `-`, `@`, a tab, a return or an apostrophe gets a leading apostrophe, and the marker column records that. Mango removes those apostrophes when it reads its own export. Other tools will show them.

## Take your list to another tool

You can leave with your people, their tags, their fields and every opt-out. An Owner or Admin downloads the file. A person or an agent can prepare it from there.

1. Open **Audience** and choose **Download contacts CSV**. Keep the untouched file: `ledger_json` is your proof of consent, and other tools cannot read it.
2. In a copy, where a row's `__mango_csv_encoding` is `mango-apostrophe-v1`, take one leading apostrophe off every value that starts with one. Then remove `ledger_json` and `__mango_csv_encoding`.
3. Split the copy by `email_status`, because most tools take one status per file:

| `email_status` | Where it goes |
| --- | --- |
| `unsubscribed`, `suppressed` | The new tool's unsubscribed or suppression import, **before any other file** |
| `subscribed` | Subscribed, with `consent_timestamp`, `consent_ip` and `confirmation_timestamp` as the sign-up record. For permission held from an earlier tool, `consent_timestamp` is that tool's own time and `confirmation_timestamp` stays empty; every time the tool gave is in `ledger_json` |
| `pending`, `non-subscribed` | Contacts without permission, or leave them out |

4. Rename `tags` and the `Field:` columns to what the new tool expects. `Field: first name` and `Field: last name` hold names that came in as separate columns.

A row with no address is an opt-out or suppression whose address Mango no longer holds. No other tool can apply it, so count those rows and keep the original file.

Stop sending from Mango before the new tool sends, and download the CSV again after the last Mango letter so that late opt-outs go too. Keep Mango running for at least 30 days after that letter, because its unsubscribe links must keep working. Opt-outs that arrive in that time belong in the new tool as well.

If you go back to Mailchimp while it is still connected, the connection carries those opt-outs for you. Until you press **End parallel connection**, it also unsubscribes anyone who left in Mango and then joins again on the Mailchimp form.

Letters, welcome emails and segments have no export file on a hosted installation. A connected agent can read each sent letter with `mango.issues.review` and its `campaign_id`, and save the text for you. The original account export from the tool you used before still holds the letters sent there.

## Campaigns CSV

On **Campaigns**, Owners and Admins can choose **Export campaigns CSV**. The `campaigns.csv` file contains every saved campaign revision, including drafts with no scheduled steps, with columns `campaign_id`, `name`, `revision`, `state`, `subject` and `updated` (UTC). Revision and state describe the saved revision; saving an existing editable draft updates that revision, while a replacement revision gets its own row. The export includes all campaigns, regardless of the screen filters. An empty export contains only the header.

Cells beginning with `=`, `+`, `-`, `@`, a tab or a return get a leading apostrophe so spreadsheets treat them as text. Commas, quotes and line breaks are quoted as CSV. The export refuses more than 50,000 revisions or 10 MB (10,000,000 bytes), displays the reason and downloads no partial file. Use the complete local archive for larger backups. This CSV contains campaign names and subjects, not message bodies, assets, schedules, approvals or delivery results, and is not a campaign restore format. Activity records successful campaign exports with the revision count and shows the current saved revision name for draft saves, without copying names or body text into audit custody. If erasure redacts the revision, Activity reflects that redaction.

## Restoring from an export

On **Audience**, open **Import contacts**, choose your file, and select the preset **Mango audience export**. Mango reads the `ledger_json` column and restores each contact with its consent evidence and opt-outs. Rows with no address restore their opt-outs and suppressions as they are, before any contact is written, and undoing the import leaves them in place: when that address reaches Mango later, through a file, a signup or a consent capture, it is unsubscribed or suppressed, so the restored installation cannot mail it. See [Importing contacts](./importing-contacts.md) for the preview, start and undo steps.

Restoration has rules:

- A row restores only into an installation where that address does not already exist. If the address is there, the row is rejected with "Lossless Mango restoration requires an empty destination for each imported identity."
- A row without a valid `ledger_json` column is rejected.
- Opt-outs and suppressions already recorded on the receiving installation still apply, and restoring never reverses them.
- The usual import limits apply: up to 50,000 rows per review and 10 MB in total.

## What the contacts CSV does not include

The Audience CSV contains contacts only. It does not include:

- saved segments, campaigns, drafts, approved revisions or schedules;
- delivery results and provider facts;
- sender and signup settings, or the list of operators;
- anything else stored in your D1 database, R2 bucket or Queue.

## Export and restore a local copy

With `dev` stopped, `rer export --output exports/mango.jsonl` writes a new private archive of a local copy. It holds every record in the database and every original file with its metadata: contacts, consent, opt-outs, saved segments, campaigns and their revisions, campaign images as their original files, approvals, delivery outcomes, settings, audit and import history. Operators appear only as names on that history and carry no sign-in. Sessions and sign-in links, the development outbox, secrets, provider credentials and installation-local scheduler observations are not in it. Neither are the connections to a sending account, Stripe, WooCommerce and reviews, operator roles, agent access and allowed link hosts: set those up again after a restore. A restored new installation must observe its own first scheduler tick. The steps in order, with the proof that a copy works, are in [Back up and restore](https://github.com/just-every/run-mango/blob/main/OPERATIONS.md#back-up-and-restore).

Campaign approval settings, last editors and approval request history are restored. The manifest lists approval notification jobs among its exclusions. After a restore, request approval again to notify reviewers at that installation.

Imports an agent prepared are in the archive too, with the files of one that still waits, so it can hold addresses of people who are not contacts yet. The restored copy has a new owner sign-in. That owner does not see the earlier agent imports, and a lasting yes given before does not count: the next send to customers asks again, unless company policy decides it.

To restore, use the latest archive by itself. Copy it and your matching `.dev.vars` into a new, empty local copy with nothing running, then run `rer import --input exports/mango.jsonl --yes`. The archive is bound to the keys in that `.dev.vars` and cannot recover them. An archive from an earlier Mango version restores into a newer one: import replays the destination's own migration files to place the archive in their history, and the migrations since then may only add tables, columns with a default or indexes, or backfills that import replays. A copy whose database Run Edit Run Platform migrated (its `rer_migrations` ledger) restores in place without Wrangler: every migration file must match that ledger by SHA-256, and import refuses with `migration_ledger:unapplied:<file>` until Platform has applied it. Import refuses an archive from an unrelated or newer schema, a damaged archive, mismatched keys or a destination that already has data, and a refused import writes nothing. After a restore, sign in again with a fresh link. Sender evidence is tied to the installation's public address, provider credentials and keys, and every approval and send checks the provider and DNS again; a restored copy with a different address or provider key cannot send until it passes its own sender check. Opt-outs and suppressions do carry over, and provider events that arrive again after the move add no second fact. Restore runs with the ordinary app stopped: its maintenance mode refuses contact deletion, while the ordinary app refuses archive import and finalisation. Do not run separately configured app instances against the same data during a restore.

## Erasure and older archives

An archive you downloaded before deletion still contains the old personal data. Mango cannot change that file or a provider's backup. Delete or restrict those external copies under your retention policy.

The active installation records a source-wide erasure epoch, with no per-row journal hashes. Restore refuses the entire archive if its epoch is below the destination's known source floor or the current matching source authority supplied to the authenticated HTTP restore interface. This deliberately also refuses older archives that happen not to contain the erased contact. The local import enforces the source floors already held by its destination. A new installation with only an old archive and matching keys cannot discover what was decided after that archive was created: people deleted since are back, people who unsubscribed since are subscribed again, and integration credentials revoked since work again until you revoke them. The import says which moment it restored.

So restore the latest archive by itself: it already holds those decisions. Go back to an older one only when the latest can be read but what it holds is spoiled, for example letters lost by mistake. Then give the later archive of the same installation along, to keep its decisions:

```sh
rer import --input exports/old.jsonl --journal exports/later.jsonl --yes
```

Mango restores the old archive, deletes everyone again whom the later archive no longer holds, and carries over its opt-outs, suppressions, stops, pauses, topic choices and revoked integration credentials. It never makes anyone reachable whom the old archive had stopped. Afterwards the copy refuses every archive older than the later one. The import refuses before it writes if the later archive comes from another installation, is not later, was made with other private settings, is damaged, or lacks more contacts than it records deletions. It also refuses if, since the older archive, a permission was taken back, a reader changed address or a merged reader stopped. Restore the later archive by itself then: `rer import --input exports/later.jsonl --yes`. If it cannot finish, it says so and names each contact that still has to be deleted by hand.

### What a later backup keeps

Every row below is about something that happened after the older backup was made.

| What happened | With `--journal` |
| --- | --- |
| Unsubscribe link, preferences page, spam complaint | Kept, with its latest time |
| Stop recorded by the owner, the team or an agent, "never write again" included | Kept, with its latest time and who recorded a "never write again" |
| Stop said to another tool of the company or to its mail relay | Kept, with its latest time and where it was said. Somebody Mango did not know at the time of the older backup comes back with their address, stopped, so the other tools can still be told |
| Stop by text message | Kept |
| Hard bounce, failed mail, block by the company or an integration | Kept |
| Topic turned off, pause, slower pace | Kept for everybody the older backup holds |
| Somebody erased | Erased again |
| Somebody who stopped before the older backup and signed up again since | Stays stopped. They can sign up again |
| Integration credential revoked | Stays revoked |
| Agent stopped at `/agents`, own key stopped or not | Stays stopped. No backup holds an own key, so make a new one for each agent that should work |
| Reader changed address while subscribed | Refused |
| Reader merged with another, who then stopped at one address, left a topic or paused | Refused |
| Permission for a list, a customer reason or a shop permission taken back | Refused |
| Somebody signed up | Not added |

A refusal comes before anything is written and asks for the later backup alone.

Upgrade 0044 raises every known source floor above its old accepted epoch, clears legacy row journals and invalidates all prior transfer jobs, parts and manifests. The first application request or native transfer finishes the idempotent retirement of dynamic snapshot/staging tables and unfinished transfer objects before proceeding. Restart a transfer using a fresh export after upgrade. Archives or supplied authority with a nonempty legacy row journal are explicitly refused before import staging; they cannot be used as recovery inputs for this version. Keep a current post-upgrade export with matching private settings. Surviving opt-out mappings remain sensitive personal data as described above; subscribed-contact erasure retains no address-derived mapping in the journal.

Export again after deletion and retain the latest private authority with your recovery materials. Current exports omit erasure progress/receipt tables, authentication custody and temporary transfer snapshots; retained audit references contain no readable contact details. Ordinary export snapshots stay in D1 and are invalidated by erasure. Accumulated archives are cleared in bounded resumable pages; the erasure receipt remains pending until those copies and transfer metadata are removed. A previously downloaded archive or response already released to a reader cannot be recalled. Erasure removes matching stored object keys, metadata and readable literal payloads; it does not infer a person from arbitrary image pixels or encrypted binary data. These local guarantees do not certify hosted restoration or Cloudflare backup retention.

## What does not exist yet

There is no command or screen in Mango for a complete backup or restore of a hosted deployment: export and import work on a local copy, and a remote target fails. Complete deployment backup and restore is a separate release gate that is still open. A deployment can be put into restore mode, which pauses everything except sign-in, `/health` and the transfer routes: set `"MANGO_RESTORE_MODE": "1"` under `vars` in `deploy.json`, deploy, and set it back to `"0"` and deploy again afterwards. That switch is checked locally against a production build; a restore into a hosted deployment has not been run. Your data lives in the Cloudflare resources that `deploy` created in your own account, so Cloudflare's tooling for those resources is your responsibility; Mango does not verify it. Make a hosted backup at a quiet hour: Mango does not answer at all while its database is copied, about five seconds with a small store and longer with a larger one. A health check in that time fails and needs no repair.

If you run Mango locally, keep your `.dev.vars` file together with a backup of the matching local database. The contact hash salt in that file is needed to reproduce the installation-keyed hashes and restore the complete local archive. Portable CSV hashes do not require that secret; they preserve restrictions across installations and carry the address-comparison risk described above.

> **Tip:** Download a contacts CSV on a schedule that suits you and keep it somewhere private. It holds personal data, consent evidence and IP addresses.
