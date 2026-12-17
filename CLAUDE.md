# CLAUDE.md

Tauri 2 desktop shell for `omp` (oh-my-pi). React UI loaded from `src/` by Tauri's asset server. Rust backend spawns `omp --mode rpc` per tab. **No bundler** — JSX is transpiled in-browser by `@babel/standalone`.

## Commands

| Task | Command |
|---|---|
| Install Tauri CLI | `npm install` |
| Dev | `npm run dev` |
| Prod build | `npm run build` |
| Rust check (CI) | `cd src-tauri && cargo check --locked` |
| Rust fmt | `cd src-tauri && cargo fmt` |
| Rust lint (must stay clean) | `cd src-tauri && cargo +nightly clippy --all-targets --all-features -- -W clippy::pedantic -W clippy::nursery -D warnings` |
| Rust tests | `cd src-tauri && cargo test` |
| JS tests | `npm run test:js` |
| Probe omp RPC | `node test-rpc.mjs` |

`omp` must be on PATH (`%LOCALAPPDATA%\omp\omp.exe` on Win). CI = `cargo check` + `cargo test` on win/linux/mac, plus `npm ci` + `npm run test:js`.

## Architecture

Three layers:

1. **Rust (`src-tauri/src/`)** — `agent/` module:
   - `mod.rs` — `AgentBridge` public API (start/stop/send/last_error).
   - `inner.rs` — `BridgeInner` per-session: generation token, `Arc<Mutex<ChildStdin>>`, child handle.
   - `spawn.rs` — `spawn_omp` candidate resolution + Win `CREATE_NO_WINDOW`.
   - `reader.rs` — stdout/stderr threads + bounded `read_until_capped` (16 MiB).

   `AgentBridge` = `HashMap<session_id, BridgeInner>`. Per-session stdin lock so writes don't serialise through the map. Reader emits `agent://line/{id}` per stdout line, `agent://exit/{id}` (empty payload = clean, non-empty = reason) — only for the *current* incarnation (a replaced/stopped process exits silently) — and `agent://starting/{id}` when a process that died right after start without output is being respawned (`agent/startup.rs`: `decide_exit`, backoff 300/600/1200 ms, ≤3 retries/~20 s; lock order `sessions` → `starting` → `last_errors`; the frontend re-reads status in `ulExit` via `app/agent-exit.js` before trusting an exit event). Tauri commands in `lib.rs`: `start_session`, `stop_session`, `send_command`, `session_status`, `open_project`; updater commands (`check_update`, `install_update`, `restart_app`) live in `update.rs` (see MANUAL.md → "In-app updates"; `tauri build` needs `TAURI_SIGNING_PRIVATE_KEY`). `Drop` + `stop_session` + `stop_all` kill children — no orphans on hot-reload or restart.

2. **Bridge (`src/live.js`)** — listens to `agent://line/{id}` for active session only. Holds per-session live state and a `sessionRegistry` (tabs). Tab switch: snapshot → tear down listeners → restore (or reset+`initFetch`) → re-listen. Exposes `window.OMP_BRIDGE` (commands + `onUpdate`) and legacy `window.OMP_DATA`. Split-out pieces live in `src/live/` and register on `window._Live`: `defaults.js` (`DEFAULT_DATA`), `prefs.js` (localStorage model/thinking prefs), `tauri-api.js` (plain invoke wrappers spread into `OMP_BRIDGE`), `custom-models.js` (models.yml read + merge), `runtime.js` (shared `state` + `rt`, the re-assigned variables grouped by lifecycle: `rt.session` travels with a tab and is saved/restored/reset, `rt.conn` is transport/active-tab bookkeeping and never snapshotted, `rt.seq` are monotonic counters; also `save`/`restore`/`reset`/`buildSnapshot`), `todo-phases.js` (kanban + inline plan from todo phases), and the event handlers `events-ui.js` (`custom`, `extension_ui_request`, owns the ask handshake), `events-tool.js` (`tool_execution_*`), `events-message.js` (turn/message lifecycle, compaction, `prompt_result`), plus `models.js` (model list/current model/thinking level, set_model origin queue, model API), `response-handlers.js` (RPC `response` dispatch: pending id → `always` → failure drop → `success` table; `applyRpcState`), `tab-titles.js`, `session-switch.js` (`switchToSession`), `sessions.js` (open/resume/close/retry/restart + git watch), `session-branch.js` (fork) and `window-chrome.js`. They are plain factories wired in `live.js`, which stays the assembly layer (transport `_send`/`_sendWithResponse`, `handleLine`, `OMP_BRIDGE`); cross-module calls (`finalizeAsks`, `settleInFlightActions`, tab titles, `initFetch`) are injected, modules never import each other. Tests load them via `loadLive()` in `test/helpers/load-live.mjs` (`test/live-load-order.test.mjs` keeps its list in sync with `index.html`).

3. **React (`src/app-live.jsx` + `src/app/` + `src/design/*/`)** — sole React root. Uses `useBridgeSnapshot` (in `src/app/use-bridge-snapshot.jsx`) to mirror `OMP_BRIDGE.onUpdate` into hooks. Theme-on-`<html>` lives there; global shortcuts are in `app/shortcuts.js` + `app/use-global-shortcuts.jsx`; the stage grid / Activity Bar / Dock in `app/dock-layout.js` + `design/dock/`. Constants/framing strings in `src/app/constants.js`. Pure RPC↔UI shape transforms in `src/adapter.js` (no side effects, depends on `model-names.js`).

## Session model

One tab = one omp process. `default` session started in `lib.rs::setup`; new tabs via `OMP_BRIDGE.openSession(cwd)` → `start_session`. Tab switch preserves in-flight bubbles via `sessionSnapshots`; after re-listen, `get_messages` is called and the `get_messages` handler (`live/response-handlers.js`) merges persisted turns with cached `streamingBubble` (omp doesn't persist incomplete turns).

## Frontend load order (`src/index.html`)

Script order **is** the dependency graph:

1. Vendored libs: React, ReactDOM, Babel, `marked.min.js`, `highlight.min.js` + marked-wiring inline, `app/marked-cjk.js`, then `katex/katex.min.js` → `app/marked-math.js` (KaTeX must load first; `katex/katex.min.css` is linked before `platform.css` in both `index.html` and `quick-bar.html`).
2. Tweaks: `tweaks/style.js`, `tweaks/use-tweaks.js` (plain, IIFE) → `tweaks/panel.jsx`, `tweaks/controls.jsx` (Babel; controls depends on panel).
3. UI primitives: `ui/icons.jsx` (defines `Icon`, `TOOL_META`) → `ui/sparks.jsx` → `ui/markdown.jsx` → `ui/plan-annotations.jsx`.
4. Chat: `chat/user-bubble.jsx` → `chat/eval-cell.jsx` → `chat/assistant-bubble.jsx` → `chat/tool-card.jsx` → `chat/chat-view.jsx`.
5. `design/composer.jsx` → `design/palette/*` → `design/file-tree-panel.jsx` → `design/chrome/*` (window-chrome, tab-bar, status-bar, ambient-rail, agent-error-banner, update-banner) → `design/plan/*` → `design/dock/*`.
6. Live data: `model-names.js` → `adapter.js` → `peer-session.js` → `undo-bridge.js` → `export-bridge.js` → `live/*` (`defaults`, `prefs`, `tauri-api`, `custom-models`, `runtime`, `todo-phases`, `tab-titles`, `events-ui`, `events-tool`, `events-message`, `models`, `response-handlers`, `session-switch`, `sessions`, `session-branch`, `window-chrome`) → `live.js`.
7. App helpers: `app/constants.js` (plain, IIFE) → `app/use-bridge-snapshot.jsx` → `app/use-global-shortcuts.jsx` → `app/use-dock-state.jsx` → `app/use-updater.jsx`. Pure-logic plain scripts (`app/chat-grouping.js`, `modal-stack.js`, `shortcuts.js`, `fuzzy.js`, `palette-query.js`, `file-index.js`, `plan-stats.js`, `dock-layout.js`, `dock-state.js`, `updater.js`) load earlier and are covered by `test/`.
8. `app-live.jsx` last.

When adding a file, insert at the correct point — there is no resolver to catch ordering bugs.

### IIFE rule

Plain `<script>` tags share document top-level scope; Babel `type="text/babel"` scripts intersect with it via destructures. Every plain script declaring top-level `const`/`function`/`class` **MUST** be `(function(){ …; window.X = X; })();` — see `app/constants.js`, `tweaks/style.js`, `tweaks/use-tweaks.js`. Bare `window.X = {…}` assignments are fine (`model-names.js`). Babel-transformed files do not need wrapping.

## Authoritative source

`src/design/` is the live-wired copy. Root-level `design/` is a gitignored read-only prototype reference. **Never** regenerate `src/design/` from `design/` — it overwrites bridge wiring. Edit `src/design/` directly.

## God-file prevention

Soft caps:

| Kind | Cap |
|---|---|
| `.jsx` | ~250 lines |
| `.js` | ~400 lines |
| `.rs` | ~250 lines |
| `.css` | ~300 lines |

Guidelines, not hard limits. Cohesion matters more than count.

Rules:
1. Split by responsibility, not symbol count. Group component families (e.g. `chat/`); never alphabetic splits.
2. One component per file when it has its own non-trivial state/effects (e.g. `EvalCell`, `ScrubbableDiff`, `AnnotablePlan`).
3. Co-locate primitives only when one is a private helper of the other (`InlinePlan` with `AssistantBubble`).
4. CSS splits by visual layer, not component. Don't sub-split `chat.css` unless a layer exceeds ~150 lines.
5. Rust modules split by concern when there are multiple `pub` surfaces or a long private helper section.
6. After splitting, update `src/index.html` script order in dependency order — never append.
7. Don't extract for symmetry. Tightly-related layers (e.g. `chrome/tab-bar.jsx` + its dropdown) stay together.

Trigger: 6th major component in one file, or 4th unrelated concern in one Rust module → split before further growth.

## Things easy to break

- `omp --mode rpc`, **not** `omp --rpc` (latter falls through to TUI, floods stdout with ANSI).
- Blank-line stdout: `agent/reader.rs` distinguishes EOF (`(0,_)`) from blank lines and strips CR/LF. Don't revert to `reader.lines()` with blanket `_ => break` — silently kills reader on first blank line.
- Window controls use document-level click delegation (React mounts after `DOMContentLoaded`); `querySelector` in `WindowChrome.setup` (`live/window-chrome.js`) would miss it.
- `set_model` response **must** call `notify()` immediately, else next `turn_start` re-emits stale `state.model` and UI reverts.
- RPC `response` dispatch (`live/response-handlers.js` `handleResponse`) order is load-bearing: (1) `pendingResponses` id correlation first (resolve/reject), (2) `always` handlers (compact, set_model failure), (3) generic `!success` drop, (4) `success` table. Moving a branch across these steps hangs `_sendWithResponse` until its timeout or loses compact/`set_model` failure handling. Tables use own-key lookup (`command` comes off the wire).
- Frameless window via DWM: `decorations: false` + `platform.css` strips outer padding/shadow under `.tauri-native`. CSS uses `color-mix(in oklab, …)` — needs WebView2 ≥ 101.
- Strict CSP: `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; …`. Asset protocol disabled. `tauri-plugin-shell` deliberately removed. Don't add CDN tags or `convertFileSrc()` without revisiting both.
- Thinking levels are RPC-driven. Cycle = `cycle_thinking_level` (response carries new level). Set = `set_thinking_level`. Valid: `off | minimal | low | medium | high | xhigh`. Never invent fallbacks like `auto`/`extended` — RPC silently ignores them.
- No CDN dependencies. React/ReactDOM/Babel/marked/hljs are vendored. App must work offline.

## Code style

**General:**
- Follow existing architectural patterns before introducing new ones. Optimize for clarity first, then allocation efficiency.
- Run fmt + lint locally before finalizing any change. Don't ship code that fails fmt or clippy.
- Only format files you actually modified. Never do bulk formatting-only rewrites.
- Prefer surgical `edit` over full-file `write` when the file already exists. Full rewrites only when (a) creating a new file, (b) >~70% of lines genuinely change, or (c) restructuring would require so many anchors that `edit` becomes brittle. Never rewrite a file just to change a few lines — it loses formatting, drops invariants you didn't notice, and bloats diffs.

**Rust:**
- `cargo fmt` (stable) before commit; nightly clippy `pedantic`+`nursery` clean, `-D warnings`.
- No `unwrap`/`expect` in production paths unless failure is provably unrecoverable.
- Prefer borrowing (`&str`, `&[T]`) over owned. `&str` for params unless ownership required. No needless `String`↔`&str` conversions.
- No `.clone()` to bypass borrowck unless duplication is intentional.
- No unnecessary `Arc`/`Mutex`/async primitives. Keep lifetimes simple and idiomatic — no complex lifetime abstractions without clear benefit.
- Iterators/slices over intermediate `Vec` collections. `Cow` only when it meaningfully reduces allocations.
- Minimize temporary allocations in hot paths (reader loop, per-line dispatch, IPC payload construction).
- Idiomatic Rust over clever abstractions. Preserve existing module/naming conventions.
- Module-level `#![allow(clippy::needless_pass_by_value)]` in `lib.rs` is intentional — Tauri `#[command]` requires owned types.

**Frontend:**
- Prettier for JS/TS; respect any present ESLint config. Use repo-configured npm scripts (`npm run test:js`; no JS lint pipeline).
- Don't reformat unrelated files. Preserve existing import ordering/style.
- Prefer TS types over `any` (when TS is present; this repo is JSX).

**Tauri:**
- Keep FE/BE boundaries explicit. Don't expose unnecessary commands.
- Validate/sanitise all inputs crossing the IPC boundary. Strongly typed payloads.
- No blocking ops inside async commands. Off-thread `kill+wait` (see `start_session`/`stop_session`).
- Isolate platform-specific logic (e.g. `CREATE_NO_WINDOW` lives in `agent/spawn.rs`).

**Disallowed unless justified:** clone-heavy ownership; owned `String`/`Vec` params where borrows suffice; collecting only to iterate once; unneeded boxing; async tasks without lifecycle justification; large formatting-only rewrites; formatting unrelated files.

## Tests

All non-trivial code **must** have test coverage before committing. This is not optional.

**Rust:**
- Every pure/logic function gets a `#[cfg(test)] mod tests` block in the same file.
- Integration behaviour (spawn, IPC, reader) gets at least one test verifying the happy path and one for the main failure mode.
- Run `cargo test` before every commit. A commit that adds logic without tests is rejected.

**Frontend (JS/JSX):**
- Pure state-transformation functions (message mapping, event handlers, bridge methods) are extracted so they can be tested in isolation.
- Use the `eval` kernel (`===== js =====` cells) to exercise logic inline when no test framework is wired.
- Non-trivial `live.js` additions (new event handlers, new bridge methods) must be accompanied by a notebook-style proof-of-correctness cell or a note explaining why the function is too side-effectful to test directly.

**What counts:**
- A test that imports the function and asserts on its output counts.
- A test that only verifies the function doesn't throw does not count.
- Snapshot tests and "it renders" checks do not count as logic coverage.

## CI / release

- `.github/workflows/ci.yml` — `cargo check --locked` + `cargo test --locked` on win/linux/mac for `src-tauri/**`, `src/**`, or workflow changes.
- `.github/workflows/release.yml` — bundles via `tauri build`.

## Changelog workflow

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

**During development:** every user-facing change goes into the `[Unreleased]` section at the top, grouped under `### Added`, `### Fixed`, or `### Changed`.

**On release** (triggered by the user saying "release X.Y.Z"):
1. Rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` (today's date).
2. Insert a new empty `## [Unreleased]` section above it.
3. Bump `version` in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` to `X.Y.Z`.
4. Update `src-tauri/Cargo.lock`: `cargo update --manifest-path src-tauri/Cargo.toml --package pidesk`.
5. Commit: `git add CHANGELOG.md src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/Cargo.lock && git commit -m "chore: release vX.Y.Z"`.
6. Tag: `git tag vX.Y.Z`.
7. Push: `git push origin master --tags`.