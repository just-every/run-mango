# Adapt and upgrade your Mango fork

Choose a tagged seed version, keep the seed's Git history and record its tag
and commit with your installation notes. [Atlas Robotics](examples/atlas-robotics/README.md)
shows how an owner can keep source customizations separate from sender,
contact and campaign settings saved in the app.

## Know what to carry forward

- Keep source changes in small commits. `src/ext/config.ts` has the public
  name, organization, timezone and footer description. `public/rer-theme.css`
  holds the installed Lobby's visual tokens. Review customizations to core
  source and migrations individually.
- Sender identity, signup disclosures, contact property definitions and
  campaign defaults set in Settings live in D1. The local archive carries
  those settings, marketing records and R2 assets. Operator access and
  provider credentials have separate recovery steps.
- Keep your matching private settings, exact source revision and a verified
  [local backup](docs/backup-and-export.md#export-and-restore-a-local-copy).
  For a hosted installation, preserve the owned resources, deploy receipt
  and private inputs. Mango's complete hosted backup and restore is still
  an open release gate.

## Rehearse an update away from the running installation

Fetch the new tag from the seed repository. For a fork, add the seed repository
as `upstream` once and keep `origin` pointed at your own fork. Replace
`v0.5.3` below with the version you are evaluating and use an unused worktree path
and branch name.

```sh
git remote add upstream https://github.com/just-every/run-mango.git
git fetch upstream tag v0.5.3
git show v0.5.3:RELEASE.json
git worktree add -b mango-upgrade ../mango-upgrade HEAD
cd ../mango-upgrade
git merge --no-ff --no-commit v0.5.3
```

Review `RELEASE.json` and any intervening notes in `release-history/`.
Run `git status --short` and resolve the candidate's conflicts before
committing. `git merge --abort` discards the candidate merge if the update
needs more investigation. Leave the running installation and its data in
place during the rehearsal.

- Carry forward your source customizations and take upstream improvements in
  the same files. Compare the base, upstream and fork changes for any
  overlapping configuration, theme or core edits. Preserve applied SQL
  filenames and bytes. If an upstream migration collides with one already
  applied by the fork, stop and design a forward migration against the
  installation's actual ledger. Test it against a restored copy.
- Resolve package manifests and the dependency lock together. Use the
  checkout's declared rer, Node and pnpm pins, then run `rer install`.
- Resolve source and contract changes before generated files. If
  `CONTRACT.md` changed, run `node src/base/contract-docs.mjs write` and
  `node src/base/contract-docs.mjs check`. Regenerate a conflicting
  `sources.lock.json`: take the incoming file as a starting point with
  `git checkout --theirs -- sources.lock.json` during the merge, stage
  resolved and newly added source, then run
  `node scripts/edition-authoring/cli.mjs lock >/dev/null` and stage the
  regenerated lock. Do the same lock refresh after ordinary customization
  commits. Run `rer run source:check`.
- Run `rer build`. Rehearse with a backup restored into this empty worktree
  using the [restore guide](docs/backup-and-export.md#export-and-restore-a-local-copy).
  Verify the business's branded page, contact search and export, default
  audience policy, and an Author's draft-to-approval handoff. Start with
  local-only inputs and no production provider connections. Stop the app and
  run `rer run verify:managed` and any focused tests, then `rer verify`.
- Commit the verified merge. Retain the approved candidate commit and the
  pre-upgrade source/data pair before promoting through your normal release
  process. Rollback after a migration starts with restoring the matching
  source and data together.

### Example release rehearsal

Between `v0.5.2` and `v0.5.3`, upstream changed mail input handling, upgraded
rer and refreshed the bundled agent door. The release has no new migrations.
The Atlas product configuration and Lobby CSS merged cleanly in this
rehearsal. Both sides updated different source lock entries, and the
automatic merge passed the lock check before
regeneration. Shared edits to a locked file can still conflict. Use the
resolution steps above when they do. Rehearse recovery on the same source
revision first if the update also changes schema.
