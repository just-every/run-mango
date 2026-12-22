# Release status

Mango v0.5.3 has a release record dated 1 December 2026. Public source: https://github.com/just-every/run-mango. The record describes the release; the tag, the passing Verify run and any production deployment each have their own receipt for the exact revision.

Upgrade from 0.5.2 with matching source, D1/R2 and private-settings backups. Preserve your customizations and applied SQL (0.5.3 adds no migration), and run `rer build` before taking a fresh export. `rer import` restores a backup from an earlier Mango, also into a database Run Edit Run Platform migrated; the restore finalize route still requires the archive's `archiveHash`.

Managed RER mail sends sign-in and subscription confirmations. With a Business tool’s mail key it also sends newsletters as the company’s own domain, and to people who did not confirm through Run Edit Run once the owner turns that on. Any other installation needs a separate SendGrid or Resend marketing connection that the owner supplies, plus a verified business sender. With your own provider, one SendGrid key covers both. Without a signed Event Webhook, a hosted send shows Accepted, not Delivered.

Open release obligations include live signed provider-webhook proof, built-in hosted backup and restore, flagship scale, and every partial or missing clause in CONTRACT.md's status table. See ACCEPTANCE.md, CONTRACT.md and CHANGELOG.md.

The pinned rer prints a one-use owner grant for `rer signin`; the owner's no-printed-sign-in-link rule prohibits that recovery path. Correct hosted mail in Configure and use delivered email. Private CLI recovery awaits a Base change. Local `RER_OPEN` is a separate private development-key entry.
