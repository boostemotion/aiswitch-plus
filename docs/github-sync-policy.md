# GitHub Sync Policy

## Source of Truth

The private AIswitch+ GitHub repository is the source of truth for Windows and Debian workspaces. The `upstream` remote remains read-only provenance for CC Switch. Never push AIswitch+ changes to it.

## Versioned Content

Commit source code, tests, documentation, workflow files, lockfiles, `AGENTS.md`, and `FORK.md`. These files must be sufficient to recreate a development environment on a new machine.

## Never Upload

Do not commit live agent configuration, API keys, account data, databases, backups, certificates, private keys, logs, downloaded packages, or generated build artifacts. The repository ignores `.aiswitch/`, `.cc-switch/`, `.cargo/`, `.tmp/`, `node_modules/`, `dist/`, `src-tauri/target/`, `.env*`, and common secret/database file extensions.

Before every push, run `git status --short` and review new files. Treat any file containing a real credential as a stop condition. Keep the GitHub repository private and enable GitHub secret scanning.

## Cross-Machine Workflow

Use a feature branch for coherent work. On the active machine, validate the change, commit it, and push to the private repository. On the other machine, fetch and fast-forward the same branch before editing. Do not use file shares or sync `node_modules` and Cargo targets between Windows and Debian; each machine creates them locally.

The Debian TUI work follows `docs/linux-tui-handoff.md`. Its initial scope is provider listing, status, and switching for six CLI applications. Claude Desktop, OpenClaw, Docker control, and persistent proxy operation remain out of scope.
