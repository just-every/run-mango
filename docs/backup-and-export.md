# Backup and export

Mango can export your contacts in a form that preserves their consent evidence and opt-outs, and a copy running on your computer can export and restore all of its data. It cannot yet back up and restore a hosted deployment. This page says exactly what exists, so you do not rely on something that is not there.

## What you can export today

Open **Audience** and choose **Download contacts CSV**. You get a file named `audience.csv` with one row per contact and these columns:

`email`, `phone`, `display_name`, `email_status`, `sms_status`, `consent_source`, `consent_timestamp`, `consent_method`, `consent_ip`, `confirmation_timestamp`, `confirmation_ip`, `ledger_json`, and a final marker column, `__mango_csv_encoding`.

The first eleven columns are for reading and for spreadsheets. The `ledger_json` column is the lossless part: it holds that contact's complete record, including every consent record, history entries, suppressions, and the opt-out record. Opt-outs are stored as hashes in a portable form, so your installation's secret salt is never in the file. An opt-out or suppression whose address no contact holds any more (for example after the import that created the contact was undone, or after the contact was deleted) is exported on a row of its own with no address: its `ledger_json` names the address only by that portable hash.

If an older detached opt-out or suppression has no portable mapping, Mango refuses the entire CSV and shows the reason on Audience. It never silently omits that restriction or downloads the error as a CSV. Use the [complete local archive](#export-and-restore-a-local-copy) instead, with `dev` stopped and the matching `.dev.vars` authority retained. This recovery path supports a local copy only; there is no complete hosted backup command.

The local opt-out destination hash is keyed with the installation's private contact secret. Mango also retains `audience_portable_hashes`, a mapping from that local hash to an unsalted SHA-256 hash of the destination with the fixed prefix `mango-audience-export-v1:`. That mapping survives deletion of an opted-out contact so CSV exports can carry surviving restrictions across installations. Erasing a subscribed contact with no surviving opt-out removes its mapping, including prior imported mappings under other installation hashes or the portable identity. The complete local archive also carries the retained mapping.

Portable hashes are not anonymous. Anyone holding the mapping or an export can hash guessed addresses or a dictionary of addresses and compare the results without knowing the installation secret. The same destination produces the same portable hash across installations and exports, so those records can be linked. A row without a readable address still exposes this comparison risk; protect these files and mappings as sensitive personal data.

To keep spreadsheets from running cell contents as formulas, any value that starts with `=`, `+`, `-`, `@`, a tab, a return or an apostrophe gets a leading apostrophe, and the marker column records that. Mango removes those apostrophes when it reads its own export. Other tools will show them.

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

With `dev` stopped, `rer export --output exports/mango.rer` writes a new private
archive of a local copy. It holds the product records and original files with
their metadata, including contacts, consent, opt-outs, saved segments,
campaigns and revisions, campaign images, approvals, delivery outcomes,
settings, audit and import history. Operators appear as historical
attribution. Operator roles and credentials, provider connections and
credentials, queue transport envelopes, and local scheduler observations
are excluded. A restored installation observes its own first scheduler tick.

1. Stop all writers, including `rer dev --stop` and `rer preview --stop`.
   Run `rer build` for this source revision before exporting, particularly
   after an update.
2. Run `rer export --output exports/mango.rer`, then
   `npm run backup:check -- exports/mango.rer`. The check reads the whole
   archive and verifies the records, binary assets and integrity receipt.
   Its report shows counts and the content hash. Store the archive, exact source
   revision and matching private `.dev.vars` securely. Keep the private settings
   separately protected with mode 0600. The archive cannot recover the contact
   and signing authority tied to those settings.
3. In a fresh checkout of the **same source revision**, run `rer install`
   and `rer build`. Place the archive in its `exports/` directory and restore
   the matching `.dev.vars`. Leave D1/R2 empty and the app stopped. Run
   `rer import --input exports/mango.rer --yes` before ordinary setup.
4. Before opening the app, run `rer export --output exports/restored.rer`
   and `npm run backup:check -- exports/mango.rer exports/restored.rer`.
   For a same-schema restore the content hashes should match even if archive
   metadata differs. A difference exits 1. An unreadable or damaged archive
   exits 2. If you are rehearsing an upgrade, compare the restored records and
   assets you rely on after migration. Schema or backfill changes can change
   the content hash.
5. Run `rer setup --owner-email OWNER_EMAIL` using the owner email saved in the
   local settings. Start with
   `rer dev` and use its new private sign-in. Check the sender settings, a known
   contact with consent and an opt-out, and a campaign with an original image.
   Re-establish teammate access and provider connections separately. Sender
   evidence must pass at the restored address before sending.

For a restore directly onto newer source, import uses the archived migration
ledger to find the matching point in the destination's history and replay
supported forward changes. Preserve the original migration files. A
Platform-migrated database must already have every destination migration
recorded by SHA-256 in `rer_migrations`; pending migrations cause
`migration_ledger:unapplied:<file>`. Import rejects an unrelated or newer
schema, damaged archive, mismatched authority or a destination with product
data. Some older archives include platform bookkeeping tables. Import reports
those tables when it skips them. Keep other app processes away from the data
throughout restoration.

## Erasure and older archives

An archive you downloaded before deletion still contains the old personal data. Mango cannot change that file or a provider's backup. Delete or restrict those external copies under your retention policy.

The active installation records a source-wide erasure epoch, with no per-row journal hashes. Restore refuses the entire archive if its epoch is below the destination's known source floor or the current matching source authority supplied to the authenticated HTTP restore interface. This deliberately also refuses older archives that happen not to contain the erased contact. The current CLI has no journal-file option; it enforces source floors already held by its local destination. A new offline installation with only an old archive and matching keys cannot discover erasures recorded after that archive was created. Do not treat restoring such a copy as preserving current erasure decisions.

Upgrade 0044 raises every known source floor above its old accepted epoch, clears legacy row journals and invalidates all prior transfer jobs, parts and manifests. The first application request or native transfer finishes the idempotent retirement of dynamic snapshot/staging tables and unfinished transfer objects before proceeding. Restart a transfer using a fresh export after upgrade. Archives or supplied authority with a nonempty legacy row journal are explicitly refused before import staging; they cannot be used as recovery inputs for this version. Keep a current post-upgrade export with matching private settings. Surviving opt-out mappings remain sensitive personal data as described above; subscribed-contact erasure retains no address-derived mapping in the journal.

Export again after deletion and retain the latest private authority with your recovery materials. Current exports omit erasure progress/receipt tables, authentication custody and temporary transfer snapshots; retained audit references contain no readable contact details. Ordinary export snapshots stay in D1 and are invalidated by erasure. Accumulated archives are cleared in bounded resumable pages; the erasure receipt remains pending until those copies and transfer metadata are removed. A previously downloaded archive or response already released to a reader cannot be recalled. Erasure removes matching stored object keys, metadata and readable literal payloads; it does not infer a person from arbitrary image pixels or encrypted binary data. These local guarantees do not certify hosted restoration or Cloudflare backup retention.

## What does not exist yet

There is no command or screen in Mango for a complete backup or restore of a hosted deployment: export and import work on a local copy, and a remote target fails. Complete deployment backup and restore is a separate release gate that is still open. A deployment can be put into restore mode, which pauses everything except sign-in, `/health` and the transfer routes: set `"MANGO_RESTORE_MODE": "1"` under `vars` in `deploy.json`, deploy, and set it back to `"0"` and deploy again afterwards. That switch is checked locally against a production build; a restore into a hosted deployment has not been run. Your data lives in the Cloudflare resources that `deploy` created in your own account, so Cloudflare's tooling for those resources is your responsibility; Mango does not verify it.

If you run Mango locally, keep your `.dev.vars` file together with a backup of the matching local database. The contact hash salt in that file is needed to reproduce the installation-keyed hashes and restore the complete local archive. Portable CSV hashes do not require that secret; they preserve restrictions across installations and carry the address-comparison risk described above.

> **Tip:** Download a contacts CSV on a schedule that suits you and keep it somewhere private. It holds personal data, consent evidence and IP addresses.
