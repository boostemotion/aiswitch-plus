# Linux CLI/TUI Handoff

## Goal

Build a headless Debian management path for AIswitch+. It is for interactive SSH use: inspect the active provider and switch an existing provider configuration, then exit. It is not a Tauri desktop port and it does not require a daemon.

## First Release Scope

Support these CLI applications only:

- Claude Code
- Codex
- Grok Build
- OpenCode
- Hermes
- Antigravity CLI (`agy`)

The first release needs provider listing, current-provider status, and provider switching. It must write the same native configuration files as the desktop application and report failures clearly.

## Explicitly Out of Scope

- Claude Desktop
- OpenClaw
- Docker container discovery, `docker exec`, and mounted-container configuration
- Local routing/protocol conversion and a persistent proxy daemon
- Provider creation/editing, account management, MCP management, backup UI, and a web UI
- Exposing a control API on the network

## Architecture Boundary

The current backend is Tauri-oriented: frontend actions are registered as `tauri::command` handlers, while database, provider, config, and proxy behavior lives under `src-tauri/src/services/` and related modules. The Linux path must extract or wrap the reusable Rust service layer behind a non-Tauri CLI interface. Do not duplicate provider-switch logic or edit app config files from TypeScript.

Implement a Rust CLI contract first, including machine-readable output such as `aiswitch providers list --app codex --json` and `aiswitch providers switch --app codex --id <provider-id>`. OpenTUI is then an optional interactive frontend over that contract. It requires an interactive terminal, so it is for SSH sessions rather than systemd.

## Debian Workspace

Use `~/work/AIswitch+` on the SSD for source, `node_modules`, and Cargo targets. Use `/srv/data/builds`, `/srv/data/downloads`, and `/srv/data/archives` on the HDD for finished packages and archival data. Do not transfer Windows `node_modules/`, `dist/`, `src-tauri/target/`, `.tmp/`, or `.cargo/`; recreate dependencies and target configuration on Debian.

## Safety and Verification

Treat the user's live agent configuration and database as production data. Use temporary config directories and synthetic fixtures for tests. Before switching a real provider, show the target app, provider name, and native config file that will be changed. Verify both the database selection and the generated native config after the operation.
