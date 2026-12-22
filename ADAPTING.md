# Adapt Mango to a business

Start with the local checkout in [Run it locally](RUN-LOCALLY.md#install-from-a-checkout). The [Fernleaf Field Services example](examples/fernleaf-field-services/README.md) is a complete local recipe for an installation that uses Mango as a newsletter desk without commerce. Start a copy of Mango for the business and keep the settings you choose in its source and local data.

## Brand the installation and signup

Edit the installation-owned [product config](src/ext/config.ts). `productName` supplies the display name in the app and reader pages, `organizationName` identifies the deployment, and `landingSummary` supplies the site footer summary. Optionally set `readerSignup` for the email newsletter signup heading and intro, pre-confirmation wording, and six-digit hex accent. Use a light accent with adequate contrast against dark button text, including on hover. Check `/subscribe` and the confirmation page after the change. The seed's Mango artwork remains part of the template.

Save the real sender display name, From address, reply-to and postal address during `/setup` or in Settings. The customer sees the saved sender name in the consent disclosure, which is also stored with the permission record. Use **Audience → Hosted form and embed** to set the frequency disclosure. The run site's marketing hero is separate from the installed app and signup pages. See the [rendering guide](RENDERING.md) for their entry points.

## Add a contact property

Create the property in **Settings → Custom properties**. Pick a stable machine key such as `service_crew` and a customer-independent label. For a list, supply the choices separated by semicolons. Add the key to `audiencePropertyColumns` in the product config to show the typed control in contact entry, the matching column in the Audience ledger and both CSV exports. Define the same key in each installation. The app only shows configured keys with a saved definition. The list and search results show a dash for contacts without a value. The full CSV shows display values under `Property: <key>`. A selected export includes the typed value as JSON under `property:<key>`. Both leave unset cells empty.

Use **Audience → Search contacts → Property value** with the key and an exact value. For a list, enter one supported option to find contacts who have that option. Use **Download contacts CSV** to transfer the consent ledger or **Export selected contacts** for a spreadsheet of selected rows. To move a selection, choose **CSV: non subscribed**, review the suggested property mappings and check the warnings. While the selection includes channel statuses, it carries no original consent evidence. Use **Mango audience export** for the full CSV. Define the matching property first so you can read and search its imported history. For complete backup, including property definitions and integration profiles, use [rer export and import](OPERATIONS.md#complete-data-export-and-restore). A property never grants consent.

## Set the campaign scheduling default

The owner sets the newsletter time zone in the app, so an installation needs no source edit for it. `storeTimezone` is only the starting value until someone chooses. Change it in a copy you adapt for one region, for example to `America/Los_Angeles`. The next email step added in the campaign editor starts in the newsletter time zone. The operator can override the zone for a step, and saved steps retain their own zone and resolved instants. The viewer's display timezone is a separate preference.

The edition lock tracks configuration and documentation. In your installation's checkout, stage any new source files, review `pnpm run source:changes`, then run `pnpm run source:lock` and commit the updated `sources.lock.json` with your changes. Use `pnpm run source:check` to validate it.

Run affected journeys and `rer verify`. To run only the command-contract, source, typecheck, build and integration checks, use `node scripts/verification/run.mjs --stage static`. Install Chromium with `pnpm exec playwright install chromium` for browser proofs. Keep verification local until you have separate authorization to deploy or send mail.
