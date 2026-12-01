# Atlas Robotics

Atlas Robotics is a fictional 120-person Berlin startup building mobile robots
that move totes between pick stations and packing lines. Atlas Field Notes is
its monthly newsletter for warehouse operators and integration partners. The
example uses synthetic addresses and a fictitious postal address.

## Apply to an Atlas checkout

1. Copy [config.ts](config.ts) over `src/ext/config.ts` and apply the three
   [Lobby theme tokens](lobby.css) to the existing `:root` in
   `public/rer-theme.css`. These are the existing source extension points
   for the public name, browser title, timezone, run-site footer and installed
   Lobby theme.
   Keep this source customization in its own commit. Refresh the source lock
   as described in the [upgrade guide](../../ADOPTING.md).
2. Run the [local setup](../../RUN-LOCALLY.md) with
   `owner@atlas-robotics.test`. In **Set up your sender identity**, save
   **Atlas Robotics**, `field-notes@atlas-robotics.test`,
   `warehouse-team@atlas-robotics.test` and **Atlas Robotics, 1 Example
   Strasse, 10115 Berlin, Germany**. Under **Audience → Signup-form settings**,
   set the newsletter frequency to **Monthly — robot rollout notes,
   warehouse floor lessons, and maintenance updates.** Visit `/subscribe`
   signed out to see the sender and wording. The Lobby uses Atlas blue.
3. In **Settings → Custom properties**, create a **List of values** property
   labelled **Warehouse region** with key `warehouse_region`, and enter
   `DACH; Benelux; Nordics` in the options field. Under **Audience → Add a contact
   by hand**, record a synthetic contact with genuine test consent evidence
   (for example `floor-lead@example.test`), add property
   `warehouse_region` with value `DACH`, and save. Under **Search
   contacts**, choose **Property value**, enter `warehouse_region` and
   search for `DACH`. The matching contacts are listed and their detail
   pages show **Warehouse region**. The complete contacts CSV carries the
   value in `ledger_json` as a property change. The full local archive
   carries the definition and the contact's property history.
4. In **Settings → Audience exclusions**, enable **Exclude dormant contacts
   by default** and set the window to **180 days**. Atlas reviews its
   low-volume list twice a year to avoid reaching long-inactive readers.
   A new draft inherits the new policy and keeps the opt-out and consent
   checks. Check the new draft's audience review. Earlier saved revisions
   keep their own rules.
5. Rehearse the [Author handoff](../../docs/team-and-settings.md#rehearse-with-a-local-author).
   Atlas's technical writer prepares rollout notes and requests approval.
   The launch lead reviews the saved revision in the Owner session.
   Leave mail providers unconfigured for the local rehearsal.

The sender, signup wording, property definition and dormancy setting are
saved product data. They travel through the [local archive](../../docs/backup-and-export.md#export-and-restore-a-local-copy).
Keep the source customization at the corresponding Git revision. Recreate the
team's access separately. The example adds no Atlas-specific schema or core code.
