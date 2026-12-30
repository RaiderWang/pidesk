# AGENTS.md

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
- Thinking levels are RPC-driven. Cycle = `cycle_thinking_level` (response carries new level). Set = `set_thinking_level`. Valid: `off | minimal | low | medium | high | xhigh | max | persistent` (which of them a model offers comes from `get_state.thinkingLevels` on 19.6+; `auto`/`inherit` appear in that list but are never sent). Never invent fallbacks like `auto`/`extended` — RPC silently ignores them.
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

## Learned User Preferences

- Wire every new user-visible string through `window.t()` and add matching English and Chinese keys in `src/i18n.js`; do not ship hardcoded UI copy (user corrected missing i18n on history delete confirmation).
- Match the user's language in replies when they write in Chinese.
- Session branch UX: allow branching only from assistant/agent messages, not user messages; prefer per-message actions over duplicating the same flow in the bridge command menu.
- Message actions (copy as Markdown, copy as plain text, branch) should sit at the bottom-right of bubbles and use accent styling so they stay visible; use separate i18n keys (`action.copy` on user bubbles, `action.copyMarkdown` / `action.copyPlain` on assistant).
- Quick Bar UX: support multi-turn and choosing send-to-current vs new session; keep the overlay result pane on the current turn only (never flash older active-session history); keep "no project" default cwd aligned with the main window; pin the reply area to the bottom while streaming (pause if the user scrolls up); omit Esc from the shortcut hint bar (Esc still closes/aborts); use a multi-line auto-growing input (max height then scroll) with Shift+Enter for newline and Alt+Enter for send-to-new-session (not Shift+Enter new session); while thinking/streaming or mid-submit (incl. region capture), clicking outside must not dismiss—only when idle; a completed reply must return to idle so outside click and Esc close again; while waiting for reply text, show model thinking as a single scrolling preview but keep a visible "thinking" label so it is not mistaken for the final answer; after a completed turn, put escalate actions (e.g. Open in PiDesk) in a bottom action row with icon+text accent styling—not absolutely positioned over the reply body; `Ctrl/Cmd+Enter` with unsent text appends to the main composer without sending (empty input only raises the main window)—word the shortcut hint as "open main window" (`quickbar.hint.escalate`), not "send to PiDesk", and use a separate `quickbar.hint.escalateDraft` when draft exists (no longer than the idle hint).
- Settings (tweaks) panel: open anchored to the bottom-left gear control, not the bottom-right; dismiss when clicking outside the panel.
- Image upload for non-vision models: warn only, never block send or file picker — omp reads images via external tools even without native vision; do not reintroduce `composer.warn.uploadAnyway`.
- After an in-app update restart, prefer a short grace period and a “starting agent” state over an immediate `agent.processNotRunning` banner when omp is only slow to appear (usually transient).
- File tree panel: keep a persistent Activity Bar files toggle (prefer `folder` icon) for every session type so closing the panel never leaves users without a way to reopen it; standalone sessions should open the default workspace root, not hide the control behind `hasProject`; project trees should auto-refresh (OS watch, agent file-writing tools / turn end, window focus) with manual refresh as fallback—not watch-only UX.
- Chat Markdown links must not navigate the in-app WebView: local project paths and `http(s)`/`mailto` should open externally (system default app, configured external editor, or reveal in the file manager), matching user expectation for file references like `[foo.md](foo.md)` in assistant replies.
- When the user supplies structured review or design feedback (e.g. P0/P1 lists), evaluate it critically against the repo and revise the plan before implementing — do not treat every item as mandatory without verification; follow project changelog conventions (`[Unreleased]` user-facing entries in English; no entries for pure internal refactors; user-visible fixes under `Fixed`); keep touched text sources LF-normalized (no stray CRLF).
- WebView, canvas, and SVG features must be validated for both Windows (WebView2) and macOS (WKWebKit), not Chromium-only assumptions.

## Learned Workspace Facts

- Saved omp sessions on disk are under `~/.omp/agent/sessions/<session_dir>/` with `.jsonl` files (shared per project directory); omp RPC always persists turns there — no Tweaks autosave switch (the old toggle was vestigial UI only). `delete_saved_session` removes only that specific session `.jsonl` file (and cleans up the parent directory if empty) after canonicalizing paths under the sessions root, preventing accidental loss of other sessions in the same project folder.
- Session fork/merge alignment: UI `state.messages` is head-trimmed (169 cap) and omp stores `toolResult` rows as `"message"` events, so never map UI indexes to the session file by position or count. `app/branch-session.js` resolves a bubble to an omp entry id (tail-aligned, strict) for `copy_session_file(untilEntryId)` (Rust: `src-tauri/src/session_copy.rs`, errors on unknown id, keeps the cut turn's tool results); `app/message-merge.js` aligns `get_messages` onto the local list. On a failed match, refuse with a `branch.fail.*` warning — never fall back to a full copy. Native save dialogs: `tauri-plugin-dialog`/`rfd` 0.16 flattens multiple filters on macOS (no format dropdown) and returns no chosen-filter index, and Linux GTK does not auto-append extensions — choose the file format in-app first, then use a single-filter dialog.
- Agent Hub (`src/design/hub/`) replaced the old Agent Activity card in the ambient rail (Compact/Tree/Summary via `hubMode`, `hubAgents`, `hubTaskId`, `hubHistory` in `live/runtime.js` + `live/events-tool.js`). Running/recent tool labels and peer `activity` strings use `app/tool-target.js` (`ToolTarget.of` for display, `ToolTarget.raw` for log dialog titles): only `path` is reduced to its file name; `command`, `pattern`, and `query` keep full text (never basename-split at `/` or `\`). Peer sessions: `src/peer-session.js` as `window.PeerSessionBridge` (**not** `PeerSession` — React component in `design/chrome/ambient-rail.jsx`), init from `live.js` (the assembly layer).
- `AssistantBubble` renders `msg.blocks` only; client-side notices use `src/app/notice-bubble.js` (`window.NoticeBubble.make`). omp start/exit failures surface only via `AgentErrorBanner` / `state.agentError`, not chat bubbles. Tool-only assistant turns leave a header-only placeholder until `turn_end`/`message_end` — `app/empty-bubble.js` (`EmptyBubble.isContentless`); `live/events-message.js` drops it when the turn ends with no text/thought/plan (keeps `errorMessage`); `message_end` on user/toolResult must not close the in-flight assistant bubble. Tool cards: `adapter.js` `toolStart` prefers omp `event.intent` for the title when set. Chat Markdown links: `app/link-target.js` + `app/link-handler.js` (capture `click`/`auxclick`, `getAttribute('href')`, sync `preventDefault`) and Rust `src-tauri/src/link_open.rs` (`open_link_path`: whitelist safe extensions for `open`, else Tweaks `externalEditor` via `open_with_editor`, else `reveal_in_explorer`; block executable/script extensions from ShellExecute). Quick Bar passes session/default cwd into the same handler.
- @ file references: pure helpers in `app/file-mention.js` (`window.FileMention`); composer chips in `design/composer-file-chips.jsx` + pub/sub in `app/composer-files.js`; send `@relativePath` in `prompt.message` (omp auto-reads via file-mentions); `@` autocomplete and file-tree “引用该文件” attach chips; user bubbles render path-like `@` tokens as chips. File tree refresh: Rust `file_watcher/` (`start_file_watch` async + per-id generation ticket so slow start vs `stop` cannot leak watchers; ignore paths relative to canonical root; debounce 250 ms / 1 s cap) emits `files://changed`; FE `use-file-tree-watch.jsx` funnels OS watch, `RefreshGate` (`app/refresh-gate.js`, 400 ms, skips while hidden), and `rt.seq.fsEpoch` from `FsActivity` on file-writing tools + `turn_end`; start failure → toast + 5 s poll (`MANUAL.md`).
- Quick Bar is a separate Tauri webview (`src/quick-bar.html`) that does **not** load `live.js`; it communicates with the main window via Tauri `emitTo` events (`quickbar://submit`, `quickbar://delta`, `quickbar://done`, `quickbar://escalate`). Host-side relay is `src/app/quickbar-host.js` (Markdown HTML for the overlay is rendered there with the main window's `marked`/hljs pipeline, then styled in Quick Bar via `md-content`); `app/quickbar-projection.js` + `app/quickbar-thought.js` add `thought` to `quickbar://delta`; `app/quickbar-tool.js` adds `tool` (`{label, target}` of the newest `snap.runningTools` entry; `window.TOOL_META` must be read at `_emitSnap` call time, not cached at load) and the overlay shows it via `quick-bar/tool-ticker.jsx` (ellipsis) ahead of the thinking line when no reply text yet; overlay `quick-bar/thought-ticker.jsx` (load before `quick-bar.jsx`; new Quick Bar Babel scripts must not use top-level `const {…} = React`—all `type="text/babel"` scripts share document scope); `app/quickbar-escalate.js` (`resolveTarget`; `draftOf` hands unsent Quick Bar text to the main composer via `composer-restore { text, focus: "polite" }` dispatched only after `show_main_window` resolves, with `ComposerInsert.fitHeight`/`canTakeFocus` guarding collapsed height and focus theft; hint `quickbar.hint.escalateDraft` must stay no longer than `quickbar.hint.escalate`) + `quick-bar/open-in-main-btn.jsx` with host `_turnSessionId` cleared at each submit start, non-blocking `activateSession`, `_detach` + tray idle on escalate, then Rust `show_main_window` (main capability `default.json` lacks `window.show` / unminimize / setFocus); `app/quickbar-failure.js` + host `_finish()` end turns that fail before streaming (no bridge, `openSession` failure, existing `agentError`, `prompt_result` error). System tray and global shortcut (`CmdOrCtrl+Shift+Space` default, `CmdOrCtrl+Alt+Space` on Linux; persisted to `quick-bar-shortcut.json` in app config dir) are in `src-tauri/src/tray.rs` and `src-tauri/src/shortcut.rs` (with `shortcut_backend.rs`, `shortcut_kglobalaccel.rs`, `shortcut_qt_key.rs` for Linux Wayland `KGlobalAccel`); the Quick Bar window is pre-created hidden at startup via `quick_bar::warm_up` so the first tray/hotkey click does not race WebView2 attach. Window uses `.shadow(false)` plus a 24px transparent gutter (`GUTTER` in `quick_bar.rs`, same value as `body` padding in `quick-bar.html`) so CSS draws the card shadow (fixes macOS grey rectangular edges on transparent windows). Focus loss auto-hide is gated by Rust `QuickBarState` (`set_quick_bar_busy`, `should_hide_on_blur`); FE `quick-bar/use-busy-report.jsx` keeps it aligned with `streaming || capturing`, and every hide path (blur, toggle, `hide_quick_bar`) resets busy. Height sync is `use-auto-height.jsx` (reports `.qb-root` content height only; Rust adds gutter via `window_size`); streaming scroll pin is `use-stick-bottom.jsx` — load both before `quick-bar.jsx`. Auto-growing input: `input-sizing.js` (`isComposingEvent` uses `nativeEvent.isComposing`, `parseMaxHeight` ceil for integer `scrollHeight`) + `use-auto-grow.jsx`. Never cap `.qb-root` with a viewport-based `max-height` tied to window size (deadlocks growth with `set_quick_bar_height`).
- "No project" omp sessions (main default tab, New Standalone, Quick Bar new session) pin cwd with `agent::workspace::default_cwd(&app)` to `<app_local_data_dir>/workspace` (created on demand, falls back to the executable's directory) — never inherit ambient process CWD (fragile across `cargo run` / install / terminal launch). Rust saved-session scan (`mark_standalone`) sets `is_standalone: true` for that workspace, the legacy exe dir (`workspace::legacy_exe_dir`) and the old cwd patterns; `live/sessions.js` `resumeSession` must pass empty `cwd` for standalone (`is_standalone` or `RecentProjects.isStandalonePath`) so history resume stays project-less (no file tree/git watch) and spawn re-pins default cwd instead of a stale debug-dir path.
- macOS close-to-tray: `src-tauri/src/main_window.rs` centralizes show/hide — hiding the main window calls `set_dock_visibility(false)`; showing (tray, single-instance relaunch, or `RunEvent::Reopen` from a Dock click) restores the icon via `set_dock_visibility(true)`. Tray and `lib.rs` close handler route through this module instead of ad-hoc `win.hide()`/`win.show()`. Quick Bar escalate and similar cross-window focus paths call the `show_main_window` command here instead of the main webview JS window APIs.
- omp `ask` tool (18.4.3 / 19.0.1+): pure logic in `app/ask-model.js` + `app/ask-answer.js`; UI in `design/chat/ask-bubble.jsx` (`ask-select.jsx`, `ask-text-input.jsx`); styles `design/layout/ask.css` via `layout/_index.css`. Adapt from `extension_ui_request` frame fields only (no omp version checks). "Other (type your own)" is a two-step handshake (`otherRow` then follow-up `input`/`editor`); clear handshake on new `select`, cancel, ask end, tab switch, or abort. OAuth login `input` still uses `window.prompt` tracked per `sessionId`. Extension `select` with `approval: true` shows an approval badge (`ask-select.jsx`); approval bubbles must not merge in `events-ui` `addBubble` and stay `orphan=false` so `hoistToolCard` does not swallow them. Source-derived frame fixtures: `test/fixtures/ask-frames-18.json`, `ask-frames-19.json` — recheck on live omp 19.0.1.
- omp RPC quirks: 18.x `get_state` omits `thinkingLevel` and `cycle_thinking_level` returns null — PiDesk cycles client-side `off → low → medium → high` via `set_thinking_level` (never `"auto"`). 19.7+ `get_state.thinkingLevels` includes `off`, `auto`, and model efforts (`xhigh` / `max` / `persistent` when supported); non-reasoning models report `[]` (PiDesk treats as `["off"]`). `app/thinking-level.js` distinguishes authoritative sources (omp report, `models.yml` `customEfforts`, non-reasoning) from fallback UI ladders — only authoritative lists may clamp saved levels, write prefs, or send `set_thinking_level`; filter `auto`/`inherit` and never send them. While `pendingSetModel` is non-empty, `live/models.js` ignores `applyReportedThinkingLevels` so stale startup/restore RPC cannot clobber saved `xhigh`/`persistent`. Compact responses include `tokensBefore` but not `tokensAfter`; snapshot pre-compact from `contextUsage` and back-fill on the next `get_state` via `rt.session.compactBackfillId` (`live/runtime.js`, back-filled in `live/response-handlers.js`). `spawn.rs` `rpc_mode()` must not cache inconclusive `omp --help` probes (binary temporarily missing) in `OnceLock` — retry on the next spawn. Custom models: omp reads `models.yml` only at process start (no RPC reload). Last-used model lives in localStorage `pidesk:prefs` — rename/delete in Manage Models can leave a stale id (`app/model-prefs.js` clears custom-only staleness; failed automatic `set_model` restore is silent via FIFO `pendingSetModel` origins in `live/models.js`). Manage Models OAuth hints use static `app/oauth-providers.js` (`OAuthProviders.BUILTIN`, incl. 19.7 `google-ai-ultra`; keep legacy ids like `google-gemini-cli` / `google-antigravity` for older omp), not `get_login_providers` (lists ~70 API-key `/login` providers too, no login-type field, and `authenticated` is true for keys from `models.yml`/env). After a real config change, offer `OMP_BRIDGE.restartActiveSession()` (`app/session-restart.js`, `design/model-restart-modal.jsx`, `YamlUtil.modelsFingerprint`); `--resume` keeps history, empty tabs restart fresh so prefs apply, resumed tabs use registry `sessionPath` until `get_state` fills `sessionFile`. Discover models: OpenAI-compatible `GET /v1/models` runs in Rust `model_probe` (`probe_models`; reqwest `rustls-no-provider` + install `ring` CryptoProvider before first client—never enable reqwest `rustls` or `aws-lc-sys` breaks `--locked`); parse/UI in `app/model-probe.js` (`requestFor` must tolerate non-string yaml fields).
- Chat/plan/Quick Bar Markdown uses vendored marked 12.0.2; `src/app/marked-math.js` (KaTeX block/inline; `katex.min.css` before `platform.css` in both `index.html` and `quick-bar.html`; `.md-content` KaTeX overflow in `platform.css`, not `design/layout/`) plus `src/app/marked-cjk.js` (loaded after `marked.min.js` in `src/index.html`) replaces `*`-delimited `emStrong` when the source contains CJK, scanning `maskedSrc` with CJK-aware flanking (fixes literal `**` and mis-nested bold next to Chinese punctuation); CJK-free text and `_` use stock marked. Assistant “copy as plain text” uses `app/markdown-plain.js` (`marked.lexer` token walk, no DOM) via `design/chat/message-copy-actions.jsx`. Tests: `test/marked-cjk.test.mjs` (`createRequire` + isolated `new Marked()`), `test/markdown-plain.test.mjs`. Mermaid: vendored `mermaid.min.js`; `app/mermaid-render.js` (serial queue, `mermaid-theme.js`, four PiDesk themes) + `markdown-segments.js` + `design/ui/mermaid-card.jsx`; `MarkdownContent` must re-parse when `streaming` ends. Save PNG: `app/mermaid-export.js` + `MermaidRender.renderForExport` (same queue, `htmlLabels:false`, not main cache); macOS WKWebView taints canvas on `foreignObject` so export uses plain-label render there; `prepareSvg` normalizes `&nbsp;`/`<br>` for strict XML; Rust `save_image_to_disk` in `image_export.rs` — only the suggested filename is sanitized, never the user-chosen path.
- Developer reference is project-root `manual.md` (English); READMEs link to it and `AGENTS.md`. Code Review: React in `src/design/review/`, pure logic in `src/review/` — follow `src/index.html` script order; enabled when `src-tauri/src/review/repo.rs` sees a git repo (no non-git baseline yet). Frontend unit tests under `test/` (`node:test`, zero npm test deps); `test/helpers/shim.mjs` loads IIFE scripts (incl. ordered `src/app/*` pure logic) with `globalThis.window = globalThis` — `test/helpers/load-live.mjs` / `LIVE_PARTS` only wire `src/live/*` + `live.js`, not `app/` or `design/`; run `npm run test:js` (PowerShell globs may not expand; Node 22 does not accept a directory path on `node --test` — use the npm script). In-app updates: `tauri-plugin-updater` via `src-tauri/src/update.rs` + `app/updater.js` / `use-updater.jsx`; `restart_app` stops all omp children; signed builds need `TAURI_SIGNING_PRIVATE_KEY` (see `MANUAL.md`). Updater writes `update-restart.flag` under app local data before relaunch; next startup consumes it in `src-tauri/src/agent/grace.rs` and uses `start_session_with_grace` (~30s spawn retries) while `live/session-switch.js` polls `is_session_starting` via `app/agent-startup-wait.js` instead of flashing `agent.processNotRunning`. On Windows, installer relaunch after update can inherit a `PATH` without user entries (e.g. `~/.bun/bin`); that surfaces as persistent `omp not found` where retry/grace in the same process cannot help — `agent/win_path.rs` merges machine/user registry `PATH` in `ensure_gui_path`, and `spawn.rs` probes known install dirs as absolute paths.

