# Rivière Outfitters Mailchimp exports

These files describe a fictional outdoor retailer with two audiences. All addresses use `example.com`. No records came from a subscriber, installation, or provider account.

- `riviere-mailchimp-account-export.zip` follows Mailchimp's [account export](https://mailchimp.com/help/export-back-up-data/) and uses the [published audience fields](https://mailchimp.com/help/view-export-contacts/). Mailchimp documents the export folders and data types. The filenames and the campaign and report headers follow the shapes Mango already reads because Mailchimp's help does not publish a complete ZIP schema.
- `riviere-mailchimp-archived-contacts.csv` represents the separate [archived-contacts export](https://mailchimp.com/help/archive-unarchive-contacts/). Its two records are out of the active audience. Permanently deleted people and audiences have no rows in either download. The account ZIP has no workspace operator roster.
- `riviere-mailchimp-consent.json` is the fictional company's answer to Mango's separate audience attestations and belongs outside the Mailchimp ZIP. The live company supplies its own original consent scope and answers.

The ZIP contains 1,227 audience rows, 51 campaign index rows, 96 matched campaign body files and one unmatched HTML file, two templates, 26 granular activity rows, 48 aggregate report rows, two geography rows, one SMS row, one custom event and one gallery asset. It includes quoted multiline notes, Unicode in names and content, a time zone with a half-hour offset, an overlap between audiences, a same-file duplicate, one damaged CSV row, permission without a confirmation date, a duplicate campaign index row, two different campaigns with the same display metadata, and an HTTP link Mango cannot keep clickable.
