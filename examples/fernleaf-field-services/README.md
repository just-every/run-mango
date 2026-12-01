# Fernleaf Field Services

Fernleaf is a fictional 40-person landscaping and grounds-maintenance company in Portland, Oregon. Its Eastside, West Hills and Commercial crews maintain residential gardens, managed properties and commercial grounds. The office uses Mango to send opt-in seasonal advice and planned service updates. Crew assignment is internal routing information. It grants no permission to email a customer.

## Try the example in a fresh local checkout

1. Install the tools in [Run it locally](../../RUN-LOCALLY.md#install-from-a-checkout). Copy `examples/fernleaf-field-services/config.ts` over `src/ext/config.ts` before setup, starting from a checkout without any owner edits in that file. If dev was running, restart it after the copy.
2. Run `rer install`, `rer setup --owner-email owner@example.test` and `rer dev`. Use the private local owner entry to complete `/setup`. Enter **Fernleaf Field Services** as the sender display name. For local-only evaluation use `newsletter@fernleaf.example.test` as the From and reply-to address and a fictional Portland postal address. The sender entered in setup supplies the name used in the signup disclosure. Open `/subscribe` on the app's local port to see the Fernleaf heading, wording and sage green accent.
3. In **Settings → Custom properties**, create a property with key `service_crew`, label **Service crew**, type **List of values**, and allowed values `Eastside; West Hills; Commercial`. Assign one crew per service contact. The existing list type allows a contact to have more than one value if a site is shared.
4. In **Audience → Add a contact by hand**, choose a Service crew and enter the customer's recorded consent details. Use fictional `.test` addresses locally. The Audience ledger displays the new value and shows a dash for contacts without an assignment. To filter, open **Search contacts**, choose **Property value**, enter `service_crew` as the key and `Eastside` as the value, and select **Find contacts**.
5. Select **Download contacts CSV** for the whole ledger, or select the matching rows, apply **Export selected contacts**, and download the completed CSV. The selection includes a `property:service_crew` column with JSON list values. The complete ledger displays the crew in `Property: service_crew` and carries the consent and opt-out evidence.
6. Start a blank newsletter and add an email step in the draft editor. Its default is Pacific time, even if the operator's personal display timezone differs. Enter a local time and inspect the resolved UTC instant. Drafts still require the usual review and approval before sending.

The source config controls the installation name, signup accent and editorial copy, which columns to expose, and the new-step timezone. The sender identity and property definition are saved per installation. Keep deployment mail credentials and settings in their ordinary private locations. Use the [adaptation guide](../../ADAPTING.md) to pick different copy, properties and timezone for another business.

## Run the example proof

With the example config copied in place, from the checkout root run:

```sh
pnpm exec playwright install chromium
pnpm exec playwright test --config examples/fernleaf-field-services/playwright.config.ts
```

In a Linux container that leaves zombie processes, run the commands from the [init-managed shell](../../RUN-LOCALLY.md#linux-containers). The proof uses isolated local Workers and migrated D1, with the test mail provider capturing the confirmation. It saves the sender identity, completes signup and confirmation, creates the example property through Settings, and checks contact entry, the ledger and property search. It also imports both CSV formats into fresh installations and verifies the campaign timezone default from a browser set to Tokyo.
