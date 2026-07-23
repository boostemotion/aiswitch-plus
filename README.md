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

| Purpose | Retained identifier |
| --- | --- |
| Data directory | `.cc-switch` |
| SQLite database | `cc-switch.db` |
| Deep-link scheme | `ccswitch` |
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

## Documentation

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [Fork and compatibility policy](FORK.md)

## Release status

This working copy has no configured public AIswitch+ repository, website, release channel, updater feed, or signing key. Do not infer official downloads, release artifacts, sponsorships, or support channels from this repository. The preserved upstream remote is provenance only and is not an AIswitch+ publishing target.

## Validation safety

Feature validation uses synthetic fixtures and project-local temporary directories. It must not read, modify, migrate, or delete real user AI-tool configuration directories or the production `cc-switch.db`.

## License and attribution

AIswitch+ retains the upstream project's MIT license. See [LICENSE](LICENSE) for the original copyright notice and terms.
