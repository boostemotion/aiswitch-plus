# AIswitch+

AIswitch+ is a locally maintained compatibility fork of [CC Switch](https://github.com/farion1231/cc-switch). It is not affiliated with the upstream project or its maintainers.

## Compatibility policy

The local product name is **AIswitch+**. Existing on-device identifiers are intentionally retained so current installations can continue using their local data without migration:

- data directory: `.cc-switch`
- SQLite database: `cc-switch.db`
- deep-link scheme: `ccswitch`
- desktop identifier: `com.ccswitch.desktop`

These identifiers are compatibility details, not the AIswitch+ product name.

## Release policy

This working copy has no configured AIswitch+ GitHub owner or repository. Until those details are explicitly supplied, it must not create a remote, publish a release, configure an updater feed, add signing keys, or replace compatibility identifiers with guessed values.

The preserved `upstream` remote remains provenance only; it is not a publishing target for AIswitch+.

## Local validation policy

Changes use synthetic fixtures and project-local temporary directories. They must not read, modify, migrate, or delete real user AI-tool configuration directories or the production `cc-switch.db` while validating features.
