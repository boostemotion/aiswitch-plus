# AIswitch+

AIswitch+ is a locally maintained, private compatibility fork of [CC Switch](https://github.com/farion1231/cc-switch). It is a desktop workspace for managing local AI-tool configuration, including Claude Code, Codex, and Gemini CLI integrations.

AIswitch+ is derived from the upstream project but is **not affiliated with, endorsed by, or published by** CC Switch or its maintainers.

[简体中文](README_ZH.md) · [日本語](README_JA.md) · [Deutsch](README_DE.md)

## Included local capabilities

- Local provider and configuration management for the supported AI-tool integrations.
- Management surfaces for MCP configuration, prompts, and skills where enabled.
- A separate account catalog for accounts you own or are explicitly authorized to manage: bounded JSON, JSON5, TOML, or CSV import; redacted preview; explicit ownership attestation; encrypted local storage; and manual, one-account-at-a-time connectivity checks for approved official endpoints. It has no bulk checks, schedules, proxy rotation, or account-state inference.
- Local SQLite-backed application data and retained deep-link compatibility.

## Compatibility policy

To preserve existing local installations, these on-device identifiers intentionally remain unchanged:

| Purpose            | Retained identifier    |
| ------------------ | ---------------------- |
| Data directory     | `.cc-switch`           |
| SQLite database    | `cc-switch.db`         |
| Deep-link scheme   | `ccswitch`             |
| Desktop identifier | `com.ccswitch.desktop` |

They are compatibility details, **not** the AIswitch+ product name. Do not manually rename, migrate, or delete them to rebrand an existing installation.

## Local development

```bash
pnpm install
pnpm dev

# checks
pnpm typecheck
pnpm format:check
pnpm test:unit
```

`pnpm build` creates a local build; it does not imply that a public release exists.

## Repository and workspace layout

This is one Git project with two independent working copies, not a shared folder:

- Windows source workspace: `G:\Download_G\AIswitch+`
- Debian source workspace (SSD): `/home/y/work/AIswitch+`

Both clones contain the same tracked source and synchronize through the private GitHub remote. Each machine creates its own ignored dependencies and build cache; never copy `node_modules/`, `dist/`, `src-tauri/target/`, `.tmp/`, or `.cargo/` between them.

```text
AIswitch+/
├── src/                React/Vite renderer: components, hooks, contexts, i18n
├── src-tauri/          Rust/Tauri backend: commands, services, database, proxy
├── tests/              Vitest, Testing Library, and MSW tests
├── docs/               user manuals, Linux CLI/TUI handoff, sync policy
├── assets/             packaged images and other static assets
├── scripts/            development and release helpers
├── package.json        frontend commands and dependencies
└── AGENTS.md           contributor rules
```

On Debian, keep source, `node_modules`, and Cargo targets under `/home/y/work/AIswitch+`. The HDD at `/srv/data` holds only local, untracked operational files:

```text
/srv/data/builds/       finished packages
/srv/data/downloads/    downloaded files
/srv/data/archives/     compressed backups
```

Live AI-tool settings and databases stay outside the repository and are never committed. See the [GitHub sync policy](docs/github-sync-policy.md) and [Linux CLI/TUI handoff](docs/linux-tui-handoff.md) for the workflow and current Linux scope.

## Documentation

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [Fork and compatibility policy](FORK.md)

## Release status

The private GitHub repository is for development synchronization only. There is no public AIswitch+ repository, website, release channel, updater feed, or signing key. Do not infer official downloads, release artifacts, sponsorships, or support channels from this repository. The preserved upstream remote is provenance only and is not an AIswitch+ publishing target.

## Validation safety

Feature validation uses synthetic fixtures and project-local temporary directories. It must not read, modify, migrate, or delete real user AI-tool configuration directories or the production `cc-switch.db`.

## License and attribution

AIswitch+ retains the upstream project's MIT license. See [LICENSE](LICENSE) for the original copyright notice and terms.
