# AIswitch+ Upstream Sync Checklist

Use this checklist for every upstream CC Switch update and before every AIswitch+ release. The current AIswitch+ behavior is the product baseline; an upstream merge may add functionality but must not silently remove these customizations.

## Scope And Workflow

1. Commit or otherwise preserve the current local worktree before merging upstream.
2. Create an `upstream-sync` branch from the current AIswitch+ `main` and merge the verified upstream tag with a merge commit.
3. Resolve conflicts by taking upstream protocol, security, and compatibility fixes first, then reapply the AIswitch+ behavior listed below.
4. Compare the synchronized branch with the prior AIswitch+ release using this file, not only the merge conflict list.
5. Update this checklist whenever an AIswitch+-specific behavior is introduced, renamed, or intentionally removed.

## v3.20.0 Sync Record

- Upstream baseline: tag `v3.20.0`, release commit `0b5da510`; local backup tag `aiswitch-before-upstream-v3.20.0`; merge work is performed on `codex/sync-upstream-v3.20`.
- AIswitch+ identity remains authoritative: keep `AIswitch+`, `com.aiswitch.desktop`, custom icons, agy wording, and the no-automatic-download update policy while setting the synchronized version to `3.20.0`.
- Integrated upstream 3.20 behavior includes Pi provider/prompt/Skills/session/usage support, Codex multi-account status and reauthentication handling, Codex model reasoning metadata and 1M context support, Claude WebSearch/Codex Alpha Search routing, WSL and Windows detection fixes, backup/sync hardening, model picker filtering, and startup/route-status UI fixes.
- Conflict decisions: preserve AIswitch+ Junction and migration controls, recoverable session trash and Codex history transfer, agy Google OAuth and `gemini:antigravity` synchronization, flat Codex/agy main-page account cards with account-scoped quota, authentication-center lifecycle-only behavior, and AIswitch+ localized partner/tool copy. Upstream Pi additions are retained without restoring Gemini as the managed AIswitch+ tool.
- Upstream `tauri-plugin-updater` asset download behavior remains excluded; release checks continue to show the available version and open the release page only.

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
- [ ] Before any migration begins, show the exact absolute directory returned by the picker in the confirmation. Codex relocation must reject a selected target inside or containing the current managed directory; this prevents staging-directory recursion and preserves the existing Junction.
- [ ] Do not overwrite an already migrated Junction, npm cache, or managed CLI package during install, update, detection, or self-update flows.
- [ ] Recheck all five flows after changing `commands/misc.rs`, `settings.rs`, `claude_home.rs`, `codex_home.rs`, `agy_home.rs`, or tool lifecycle code.

## agy Google Authentication

- [ ] Keep the agy authentication card in the existing OAuth Authentication Center, with the AIswitch+ Antigravity icon and wording. Do not reintroduce a Gemini login card.
- [ ] Keep the browser-based Google authorization-code flow in `src-tauri/src/proxy/providers/antigravity_oauth_auth.rs`; it is not a device-code flow and must validate the per-login `state` and PKCE challenge.
- [ ] Keep the local callback bound to loopback only, validate the `/oauth-callback` path, cap callback/HTTP response sizes, and never expose token response bodies in user-facing errors.
- [ ] Keep refresh tokens in the operating-system credential store. The app metadata file may contain account identity and status only; it must not be changed into a plaintext token store during upstream sync.
- [ ] Keep the active/default agy account synchronized to the native `gemini:antigravity` Credential Manager entry on login, refresh, default-account changes, removal, and logout.
- [ ] Keep multi-account status, re-authentication state, retry, cancellation, and browser authorization completion visible in all four locales.
- [ ] Keep the Authentication Center focused on login and account lifecycle. Show the active Codex or agy account, direct account switching, and the current account's refreshable quota on the corresponding main provider page.
- [ ] Keep agy quota queries account-scoped: use the selected account's managed access token, read `loadCodeAssist`, `fetchAvailableModels`, and `retrieveUserQuotaSummary`, and never expose refresh tokens or alter CLI credential discovery paths.
- [ ] Preserve the agy quota categories (Gemini Pro, Flash, Flash Lite, Claude, and available 5-hour/weekly buckets) and show visible refresh/error states instead of silently hiding a failed query.

## OAuth Account Page UI

- [ ] Keep the Authentication Center free of account selection controls and quota panels. It is for login, adding accounts, removal, reauthentication, and default-account lifecycle management.
- [ ] Keep the Codex and agy main provider pages on the same account-card layout: one card per account, plus an `Add account` card. Do not restore a top-level account `<Select>` or collapse accounts into a single chooser bar.
- [ ] Each account card must show the account identity, active/default state, account-scoped quota, refresh/error state, and direct click-to-switch behavior. Clicking the already active card must not issue a redundant default-account mutation.
- [ ] Keep the card-level quota query keyed by account ID so switching Codex or agy accounts cannot display the previous account's cached quota. Preserve agy Credential Manager synchronization when the default account changes.
- [ ] Keep the four locale entries for the account-card states (`inUse`, `clickToSwitch`, `addHint`, `accountCount`, and `switchHint`) when synchronizing upstream translations.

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
- [ ] Manually verify agy Google login, browser callback completion, repeated login with a second account, default-account switching, refresh-token reauthentication, removal/logout, and the `gemini:antigravity` Credential Manager target.
- [ ] Manually verify that the Codex and agy main provider pages show account identity immediately after login, switching updates the active/default account, and the displayed quota belongs to the selected account without crossing query caches.
- [ ] Manually verify the OAuth card layout: no selector in Authentication Center, Codex and agy use matching flat account cards, `Add account` is a peer card, current-card clicks are no-ops, and non-current cards switch accounts.
- [ ] Install the newly built EXE over the prior build in a test path. Confirm user configuration, D-drive Junction targets, and existing CLI installations remain intact.

## Packaging Handoff

- [ ] Keep the version aligned in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
- [ ] Build with `pnpm.cmd tauri build`.
- [ ] Deliver both `src-tauri/target/release/bundle/nsis/AIswitch+_<version>_x64-setup.exe` and `src-tauri/target/release/bundle/msi/AIswitch+_<version>_x64_en-US.msi` when both targets are produced.
- [ ] Record the final installer paths, file sizes, SHA-256 hashes, product version, and whether installers are code-signed. Do not state that they are signed unless signing has actually completed.
