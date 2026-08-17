# AIswitch+ Upstream Sync Checklist

Use this checklist for every upstream CC Switch update and before every AIswitch+ release. The current AIswitch+ behavior is the product baseline; an upstream merge may add functionality but must not silently remove these customizations.

## Scope And Workflow

1. Commit or otherwise preserve the current local worktree before merging upstream.
2. Create an `upstream-sync` branch from the current AIswitch+ `main` and merge the verified upstream tag with a merge commit.
3. Resolve conflicts by taking upstream protocol, security, and compatibility fixes first, then reapply the AIswitch+ behavior listed below.
4. Compare the synchronized branch with the prior AIswitch+ release using this file, not only the merge conflict list.
5. Update this checklist whenever an AIswitch+-specific behavior is introduced, renamed, or intentionally removed.

## Product Identity

- [ ] Keep the product name `AIswitch+`, application identifier `com.aiswitch.desktop`, custom icons, and installer metadata. Do not restore CC Switch branding from upstream.
- [ ] Keep the Windows taskbar icon behavior in `src-tauri/src/lib.rs`, including the explicit window icon assignment and matching AppUserModelID.
- [ ] Keep AIswitch+ wording and artwork in the about page, app title, installer, and release outputs.
- [ ] Preserve the AIswitch+ tool presentation: agy replaces Gemini in AIswitch+-specific home, tool-management, update, and icon surfaces. Do not reintroduce Gemini as the AIswitch+ managed-tool card by accident when accepting upstream UI changes.

## Updates And Navigation

- [ ] Upstream release checks may show the available version and open the release page only. Do not enable in-app asset download, R2 download, or automatic updater installation.
- [ ] Keep the usage statistics entry on the homepage. It must remain discoverable without relying on a removed settings-only entry.
- [ ] After navigation, home-card, or settings refactors, verify that AIswitch+ labels, tool icons, and routes still point to the intended AIswitch+ tools.

## Windows Managed Directories And Junctions

- [ ] Keep permanent migration controls for Claude Code, Grok, OpenCode, Codex CLI data, and agy. A completed migration must not hide the control; users can select a new target and migrate again.
- [ ] Keep the default target convention `D:\AI\<tool>`, while allowing the user to select any absolute target directory.
- [ ] The original Windows path must remain a Junction after migration. Verify the target is correct and clean up the old physical directory only after the Junction is verified.
- [ ] Codex Store App binaries are not migrated. Only the shared `.codex` data directory used by the Store App and Codex CLI is managed.
- [ ] Block Claude Code, Codex, and agy migrations while their processes are running.
- [ ] Do not overwrite an already migrated Junction, npm cache, or managed CLI package during install, update, detection, or self-update flows.
- [ ] Recheck all five flows after changing `commands/misc.rs`, `settings.rs`, `claude_home.rs`, `codex_home.rs`, `agy_home.rs`, or tool lifecycle code.

## Codex History Reliability

- [ ] Keep the explicit "restore Codex session visibility" action. It must rewrite only provider metadata needed for visibility, back up changed data first, and never touch credentials or conversation content.
- [ ] Keep portable Codex history export/import in `src-tauri/src/codex_history_transfer.rs` and `CodexHistoryTransferActions`.
- [ ] Keep clearly labelled `Export Codex history` and `Import Codex history` commands at the top of Session Manager, above the session list. Do not hide them in Settings or in the crowded list toolbar. `CodexAuthSettings` is reserved for unified history and visibility repair.
- [ ] After a successful import, refresh the Session Manager list so imported Codex sessions are visible without manual navigation.
- [ ] Export packages may contain only `sessions/**/*.jsonl`, `archived_sessions/**/*.jsonl`, matching `session_index.jsonl` rows, and `manifest.json`. Never export `auth.json`, `config.toml`, API keys, OAuth material, or `state_*.sqlite`.
- [ ] Import must validate ZIP paths, entry counts, sizes, and SHA-256 hashes; reject unsafe paths; never overwrite a local matching session ID; and back up a changed local `session_index.jsonl`.
- [ ] Import must assign imported session metadata to the current `config.toml` provider and rebuild local Codex thread metadata through `codex app-server`. If rebuilding cannot run, retain the imported sessions and tell the user a Codex restart is needed.
- [ ] Import requires Codex to be closed. A provider change can make an old encrypted session non-resumable even when it is visible; never promise otherwise.

## Required Verification

- [ ] `pnpm.cmd typecheck`
- [ ] `pnpm.cmd vitest run`
- [ ] `cargo fmt --check`
- [ ] `cargo clippy --lib -- -D warnings`
- [ ] `cargo test --lib`
- [ ] Manually verify the five Junction controls: first move, repeat move, selected target conflict, running-process block, and tool upgrade after migration.
- [ ] Manually verify Session Manager exposes Codex history export/import, then verify visibility repair plus a cross-machine transfer using a non-production test history. Confirm the ZIP contains no credential or config files.
- [ ] Check homepage usage entry, AIswitch+ branding, agy icon placement, settings update presentation, and Windows taskbar icon.
- [ ] Install the newly built EXE over the prior build in a test path. Confirm user configuration, D-drive Junction targets, and existing CLI installations remain intact.

## Packaging Handoff

- [ ] Keep the version aligned in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
- [ ] Build with `pnpm.cmd tauri build`.
- [ ] Deliver both `src-tauri/target/release/bundle/nsis/AIswitch+_<version>_x64-setup.exe` and `src-tauri/target/release/bundle/msi/AIswitch+_<version>_x64_en-US.msi` when both targets are produced.
- [ ] Record the final installer paths, file sizes, SHA-256 hashes, product version, and whether installers are code-signed. Do not state that they are signed unless signing has actually completed.
