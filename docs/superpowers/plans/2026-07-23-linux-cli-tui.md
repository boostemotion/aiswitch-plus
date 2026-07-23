# Linux CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a headless Debian CLI that lists existing providers, reports the active provider honestly, and switches existing provider configurations for Claude Code, Codex, Grok Build, OpenCode, Hermes, and Antigravity CLI where a native configuration contract exists.

**Architecture:** Add a non-Tauri Rust CLI adapter inside the existing `cc_switch_lib` crate. It initializes only the provider inventory needed by the CLI, delegates all reads and writes to `ProviderService`, and exposes a separate `aiswitch` binary. Do not port React/Tauri UI code and do not duplicate native-config writers.

**Tech Stack:** Rust 1.95, existing `cc_switch_lib`, SQLite/rusqlite, serde/serde_json, Clap 4, existing Cargo integration-test harness.

## Global Constraints

- Work only in `/home/y/work/AIswitch+`; source, `node_modules`, and Cargo targets stay on the SSD. Finished packages go to `/srv/data/builds` only after a successful release build.
- Start from `main`, create `feat/linux-tui`, and push only to private `origin`. Never push to `upstream`.
- The CLI manages only existing provider configurations. It has no provider CRUD, account/MCP/backup UI, Claude Desktop, OpenClaw, Docker/container support, network control API, local proxy daemon, or web UI.
- Do not start, configure, or hot-switch the proxy. If proxy takeover is detected for an app, fail before any write and direct the user to disable takeover through the desktop application.
- Never print API keys, tokens, full provider settings, database contents, or live-config file contents. JSON output includes only app id, provider id, name, category, selection mode, current/active markers, and non-secret warnings.
- Tests must set `CC_SWITCH_TEST_HOME` and use temporary directories. They must never read or modify the real `~/.aiswitch`, `~/.codex`, `~/.claude`, `~/.grok`, `~/.config/opencode`, or Hermes directories.
- The current database code resolves `~/.aiswitch/ai-switch.db`; do not assume the legacy `.cc-switch` path from old documentation.
- OpenTUI is deferred. The first deliverable is command-line only; a future TUI may wrap the stable CLI JSON contract.

---

## Repository Map

| Path                                      | Responsibility in this work                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `src-tauri/src/lib.rs`                    | Re-export a new public runtime-neutral `cli` module; keep `run()` and Tauri setup unchanged.                  |
| `src-tauri/src/cli/mod.rs`                | Create `CliRuntime`, provider bootstrap, safe list/status/switch operations, and serializable response types. |
| `src-tauri/src/bin/aiswitch.rs`           | Create the `aiswitch` executable and its Clap argument parser.                                                |
| `src-tauri/src/services/provider/mod.rs`  | Reuse `ProviderService::list`, `current`, and `switch`; do not reimplement their behavior.                    |
| `src-tauri/src/services/provider/live.rs` | Reuse the existing first-run import functions for the supported apps.                                         |
| `src-tauri/src/hermes_config.rs`          | Read `HermesModelConfig.provider` to report the active Hermes provider.                                       |
| `src-tauri/src/app_config.rs`             | Add an Antigravity `AppType` only after its native config file and round-trip behavior are proven.            |
| `src-tauri/tests/support.rs`              | Reuse the isolated-home helpers and mutex.                                                                    |
| `src-tauri/tests/cli_runtime.rs`          | Add runtime-level tests for bootstrap, status, switch, and no-secret JSON.                                    |
| `src-tauri/tests/cli_binary.rs`           | Add black-box tests using `CARGO_BIN_EXE_aiswitch`.                                                           |

## CLI Contract

```text
aiswitch providers list --app <claude|codex|grokbuild|opencode|hermes|antigravity> [--json]
aiswitch providers status --app <app> [--json]
aiswitch providers switch --app <app> --id <provider-id> [--json] [--dry-run]
```

`--json` writes one JSON object to stdout and sends diagnostics only to stderr. Without `--json`, use concise Chinese terminal output. `--dry-run` validates the app and provider id, reports the native target path, and performs no database or filesystem write. Exit `0` means success, `2` means invalid arguments, unsupported app, unavailable provider, or proxy takeover, and `1` means an unexpected initialization or write error.

Use these response shapes exactly; never serialize `Provider.settings_config`:

```json
{
  "app": "codex",
  "selectionMode": "exclusive",
  "providers": [
    { "id": "relay", "name": "Relay", "category": null, "current": true }
  ]
}
```

```json
{
  "app": "hermes",
  "selectionMode": "model-default",
  "activeProviderId": "relay",
  "activeProviderName": "Relay",
  "warning": null
}
```

OpenCode is additive: normal providers may coexist. Its status must return `selectionMode: "additive"` and `activeProviderId: null` unless an OMO or OMO Slim profile is explicitly current. Do not invent a single active provider for additive configuration.

## Antigravity Decision Gate

Current source has no `AppType::Antigravity`, and `commands/misc.rs` treats `agy` only as a CLI lifecycle tool. Before adding support, prove a native provider configuration contract on Debian:

1. Run `agy --help` and inspect the installed `agy` configuration/documentation without modifying it.
2. Identify one concrete configuration path, its schema, and how a selected provider is represented.
3. Create a temporary fixture with two providers, switch it through the real CLI contract, and verify the selected provider after a fresh process starts.
4. Add Antigravity only when steps 1-3 show a stable, testable local configuration. Otherwise return an explicit `unsupported` result for `antigravity` and leave `AppType` unchanged. Do not map Antigravity to Gemini by assumption.

### Task 1: Establish the Debian Branch and Baseline

**Files:** none initially.

- [ ] **Step 1: Synchronize and branch**

```bash
cd /home/y/work/AIswitch+
git switch main
git pull --ff-only origin main
git switch -c feat/linux-tui
git status --short
```

Expected: an empty status and branch `feat/linux-tui`.

- [ ] **Step 2: Confirm the interactive build environment**

```bash
command -v pnpm cargo rustc
pnpm --version
cargo --version
rustc --version
pnpm typecheck
cd src-tauri && cargo fmt --check && cargo check
```

Expected: all commands resolve; typecheck, format check, and Cargo check finish without errors. If non-interactive SSH lacks `pnpm`, run these from the normal interactive zsh session and fix the shell PATH separately before automating builds.

- [ ] **Step 3: Commit no code in this task**

Do not create a baseline-only commit. Continue only when the working tree is clean.

### Task 2: Extract a Runtime-Neutral Provider Bootstrap

**Files:**

- Create: `src-tauri/src/cli/mod.rs`
- Modify: `src-tauri/src/lib.rs`
- Create: `src-tauri/tests/cli_runtime.rs`

**Interfaces:**

```rust
pub struct CliRuntime {
    state: crate::store::AppState,
}

impl CliRuntime {
    pub fn open() -> Result<Self, crate::AppError>;
    pub fn list(&self, app: crate::AppType) -> Result<ProviderList, crate::AppError>;
    pub fn status(&self, app: crate::AppType) -> Result<ProviderStatus, crate::AppError>;
    pub fn switch(&self, app: crate::AppType, id: &str, dry_run: bool)
        -> Result<SwitchResponse, crate::AppError>;
}
```

- [ ] **Step 1: Write the failing isolated-home bootstrap test**

In `src-tauri/tests/cli_runtime.rs`, use `support::test_mutex`, `reset_test_fs`, and `ensure_test_home`. Seed a Codex `auth.json` and `config.toml`, call `CliRuntime::open()`, then assert that `runtime.list(AppType::Codex)` includes the imported `default` provider and that the byte content of both seeded native files is unchanged.

- [ ] **Step 2: Run the test before implementation**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo test --test cli_runtime cli_runtime_bootstraps_codex_without_rewriting_live_files
```

Expected: compile failure because `CliRuntime` does not exist.

- [ ] **Step 3: Implement the minimal runtime**

Add `pub mod cli;` in `src-tauri/src/lib.rs`. In `src-tauri/src/cli/mod.rs`, construct `AppState::new(Arc::new(Database::init()?))`, then import only the required inventory:

```rust
for app in [AppType::Claude, AppType::Codex, AppType::GrokBuild] {
    if ProviderService::should_import_default_config_on_startup(&state, &app)? {
        let _ = ProviderService::import_default_config(&state, app)?;
    }
}
state.db.init_default_official_providers()?;
let _ = crate::services::provider::import_opencode_providers_from_live(&state)?;
let _ = crate::services::provider::import_hermes_providers_from_live(&state)?;
```

Do not call the Tauri startup block, MCP/prompt imports, tray setup, deep-link registration, OpenClaw import, or OMO import. The bootstrap may update AIswitch+ inventory state but must not write native live configuration files.

- [ ] **Step 4: Run the focused test and format**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo fmt --check
cargo test --test cli_runtime cli_runtime_bootstraps_codex_without_rewriting_live_files
```

Expected: PASS.

- [ ] **Step 5: Commit the runtime boundary**

```bash
git add src-tauri/src/lib.rs src-tauri/src/cli/mod.rs src-tauri/tests/cli_runtime.rs
git commit -m "feat(cli): add provider runtime bootstrap"
```

### Task 3: Add Safe Provider List, Status, and Switch Operations

**Files:**

- Modify: `src-tauri/src/cli/mod.rs`
- Modify: `src-tauri/src/hermes_config.rs` only if a public read-only helper is required
- Modify: `src-tauri/tests/cli_runtime.rs`

**Interfaces:**

```rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSummary {
    pub id: String,
    pub name: String,
    pub category: Option<String>,
    pub current: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub app: String,
    pub selection_mode: String,
    pub active_provider_id: Option<String>,
    pub active_provider_name: Option<String>,
    pub warning: Option<String>,
}
```

- [ ] **Step 1: Write failing behavior tests**

Add tests for all of the following:

```rust
// Claude/Codex/Grok Build return the database current provider.
// Hermes returns hermes_config::get_model_config()?.provider when it matches a managed provider.
// OpenCode returns selection_mode == "additive" and active_provider_id == None for normal providers.
// JSON serialization does not contain a seeded API key such as "secret-test-key".
// switch(..., true) leaves native config bytes and database current selection unchanged.
// switch to an unknown id returns Err and leaves native config bytes unchanged.
```

- [ ] **Step 2: Run the new tests before implementation**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo test --test cli_runtime
```

Expected: failures for missing response types and operations.

- [ ] **Step 3: Implement list and status without secrets**

Use `ProviderService::list` and transform only `id`, `name`, and `category` into `ProviderSummary`. For exclusive applications, obtain the current id through `ProviderService::current`. For Hermes, use `crate::hermes_config::get_model_config()?.and_then(|model| model.provider)`. For OpenCode, return additive status rather than treating any provider as globally selected.

- [ ] **Step 4: Implement switch through the existing service**

Before a real switch, validate the id against `ProviderService::list`, calculate the supported native target path, and emit the app, provider name, and path to stderr. `dry_run` stops after this validation. For real writes, call only `ProviderService::switch(&self.state, app, id)`.

Before calling that service, reject detected proxy takeover for Claude, Codex, and Grok Build. Use the same ownership signals as `ProviderService::switch`: a live backup in the database or `self.state.proxy_service.detect_takeover_in_live_config_for_app(&app)`. This prevents the CLI from entering proxy hot-switch behavior.

- [ ] **Step 5: Run focused tests and commit**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo fmt --check
cargo test --test cli_runtime
git add src-tauri/src/cli/mod.rs src-tauri/src/hermes_config.rs src-tauri/tests/cli_runtime.rs
git commit -m "feat(cli): expose safe provider operations"
```

Only stage `src-tauri/src/hermes_config.rs` when it actually changed.

### Task 4: Add the `aiswitch` Command-Line Binary

**Files:**

- Modify: `src-tauri/Cargo.toml`
- Create: `src-tauri/src/bin/aiswitch.rs`
- Create: `src-tauri/tests/cli_binary.rs`

**Interfaces:**

```rust
aiswitch providers list --app codex --json
aiswitch providers status --app hermes --json
aiswitch providers switch --app codex --id relay --dry-run --json
```

- [ ] **Step 1: Write failing black-box tests**

In `src-tauri/tests/cli_binary.rs`, run `env!("CARGO_BIN_EXE_aiswitch")` with a temporary `CC_SWITCH_TEST_HOME`. Assert that `list --app codex --json` emits parseable JSON without a seeded secret, `status --app unsupported` exits `2`, and `switch --dry-run` does not change a precomputed config-file hash.

- [ ] **Step 2: Run the binary tests before implementation**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo test --test cli_binary
```

Expected: failure because the `aiswitch` binary is absent.

- [ ] **Step 3: Add the parser and output policy**

Add `clap = { version = "4.5", features = ["derive"] }` under `[dependencies]` in `src-tauri/Cargo.toml`. Define a `providers` subcommand with `list`, `status`, and `switch`; allow only the six contract app names. Parse `grok-build` as the existing `AppType::GrokBuild` alias. Write human messages to stdout only without `--json`; with `--json`, write exactly one response object to stdout and diagnostics to stderr.

Use `std::process::ExitCode`: `SUCCESS` for completed operations, `from(2)` for user/action errors, and `from(1)` for unexpected runtime errors. Do not catch and conceal an error from `CliRuntime`.

- [ ] **Step 4: Verify command behavior**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo run --bin aiswitch -- providers list --app codex --json
cargo run --bin aiswitch -- providers status --app hermes --json
cargo run --bin aiswitch -- providers switch --app codex --id missing --dry-run --json; test $? -eq 2
cargo test --test cli_binary
```

Expected: the first two commands output one JSON object each; the third exits `2`; binary tests pass.

- [ ] **Step 5: Commit the binary**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/bin/aiswitch.rs src-tauri/tests/cli_binary.rs
git commit -m "feat(cli): add headless provider commands"
```

### Task 5: Complete or Explicitly Gate Antigravity Support

**Files:**

- Modify: `src-tauri/src/app_config.rs`, `src-tauri/src/cli/mod.rs`, and tests only if the decision gate proves a native configuration contract.
- Modify: `docs/linux-tui-handoff.md` with the observed path/schema and supported behavior in all cases.

- [ ] **Step 1: Perform the Antigravity decision gate**

Use the four required steps in the earlier "Antigravity Decision Gate" section. Record the command, discovered path, schema, and restart verification in `docs/linux-tui-handoff.md`; do not record credentials.

- [ ] **Step 2: Implement only a proven contract**

If the gate proves a provider file, add a dedicated `AppType::Antigravity`, a native read/write module, isolated round-trip tests, and the same CLI list/status/switch behavior. If the gate does not prove a provider file, leave `AppType` unchanged and make `aiswitch ... --app antigravity` exit `2` with the Chinese message `Antigravity CLI 尚未发现可安全切换的本地供应商配置。`.

- [ ] **Step 3: Verify and commit the decision**

```bash
cd /home/y/work/AIswitch+/src-tauri
cargo fmt --check
cargo test
git add src-tauri/src src-tauri/tests docs/linux-tui-handoff.md
git commit -m "feat(cli): document antigravity provider support"
```

Use `docs(cli): document antigravity provider limitation` instead when no native configuration contract exists.

### Task 6: Full Validation, Build, and Handoff

**Files:**

- Modify: `docs/linux-tui-handoff.md`

- [ ] **Step 1: Run all relevant validation**

```bash
cd /home/y/work/AIswitch+
pnpm typecheck
pnpm test:unit
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build --release --bin aiswitch
./target/release/aiswitch providers --help
```

Expected: all CLI-specific tests pass, the release binary is present at `src-tauri/target/release/aiswitch`, and help lists only the provider commands. If a pre-existing unrelated test fails, capture its exact test name and output separately; do not weaken or skip any CLI test.

- [ ] **Step 2: Update the Linux handoff**

Document the binary path, supported app names, JSON examples, OpenCode additive semantics, Hermes active-provider source, Antigravity decision, and the fact that no daemon/proxy/Docker feature exists.

- [ ] **Step 3: Push the completed feature branch**

```bash
git status --short
git push -u origin feat/linux-tui
```

Expected: only source, tests, lockfile, and documentation are committed. Do not push build artifacts, `node_modules`, Cargo targets, `.aiswitch`, `.cc-switch`, agent configuration, or secrets.

## Completion Criteria

- `aiswitch providers list`, `status`, and `switch --dry-run` work from an SSH terminal for Claude Code, Codex, Grok Build, OpenCode, and Hermes.
- Real switch delegates to `ProviderService::switch`, updates both the database selection and the correct native config, and never prints secrets.
- Proxy takeover is rejected before mutation; no daemon or local forwarding process starts.
- OpenCode is labeled additive instead of falsely reporting a single active provider; Hermes active provider comes from `model.provider`.
- Antigravity is either implemented from a proven native configuration contract with tests or explicitly rejected as unsupported with documented evidence.
- All required validation passes and the branch is pushed to private `origin`.
