# PiDesk Technical Manual

This document holds technical details trimmed from the [README](README.md) for developers, power users, and contributors.

---

## Table of Contents

1. [Model Management (Detailed)](#model-management-detailed)
2. [Architecture Overview](#architecture-overview)
3. [Tauri IPC Commands](#tauri-ipc-commands)
4. [RPC Protocol](#rpc-protocol)
5. [Frontend State Flow](#frontend-state-flow)
6. [Key Design Decisions](#key-design-decisions)
7. [Development Notes](#development-notes)

---

## Model Management (Detailed)

PiDesk model management has two tiers: **OAuth login models** (managed by `omp` internal auth) and **custom models** (stored in `~/.omp/agent/models.yml`).

### 1. OAuth Login Models (`omp login <provider>`)

When you log in to providers such as **Cursor**, **Anthropic**, **OpenAI Codex**, or **GitHub Copilot** using `omp login <provider>` in your terminal:

- **Credential storage**: Session credentials and refresh tokens are stored securely in SQLite at `~/.omp/agent/agent.db`.
- **Model catalogue**: The agent exposes its full catalogue of models (e.g. 100+ Cursor models, Claude 3.5/3.7 Sonnet, GPT-4o) dynamically through RPC.
- **Where to access**: All authenticated OAuth models appear directly in PiDesk’s **Switch Model** picker (click the model name in the bottom status bar, or press `Ctrl+K` / `⌘K` and select *switch model*).
- **Why they are not in `models.yml`**: OAuth models are managed by `omp`’s internal auth storage and are **not** written to `models.yml`. This keeps your custom configuration file clean and avoids upstream version drift.

### 2. Custom Models (`models.yml` / `Ctrl+M`)

PiDesk’s visual **Model Manager** (`Ctrl+M`, `/models`, or click **manage** in the model picker) is fully generic and supports **any third-party compatible model**:

- **Config path**: Reads and writes `~/.omp/agent/models.yml` (automatically backed up to `models.yml.bak` on save).
- **Dual editing**: Structured visual form view and direct raw YAML editing with syntax validation.
- **Protocols supported**: Compatible with `openai-completions` (OpenAI format), `anthropic-messages`, and `gemini` endpoints.
- **Preserved schema**: Preserves complex nested structures such as `compat`, `headers`, and `modelOverrides`.

**Example model sources:**

| Type | Examples |
|------|----------|
| Commercial APIs | DeepSeek, OpenRouter, SiliconFlow, Groq, Together |
| Self-hosted runtimes | Ollama, vLLM, LM Studio, LocalAI |
| Custom reverse proxies | Any local or remote compatible gateway |

### 3. Authentication Modes & Credential Precedence

When configuring a provider in the Model Manager, choose the appropriate **Auth Mode**:

| Auth Mode | Use Case | Key Behavior |
|-----------|----------|--------------|
| **`apiKey` (Standard)** | Commercial APIs, gateways & authenticated proxies (e.g. DeepSeek, OpenRouter) | Sends `Authorization: Bearer <key>`. Required for standard API keys. |
| **`oauth` (Login Credentials)** | Extending an OAuth provider | Reuses tokens from `~/.omp/agent/agent.db`. Suppresses `apiKey` so your login token is preserved. |
| **`none` (Keyless)** | Keyless local runtimes or open endpoints (e.g. local Ollama, vLLM, local proxies) | No authentication headers sent. |

> [!WARNING]
> **Credential shadowing precedence in `omp`**:  
> In `omp`, an explicit `apiKey` in `models.yml` takes precedence over stored OAuth tokens in `agent.db`. If you configure an OAuth provider (like `cursor` or `anthropic`) with an API key, it will shadow and override your OAuth login session. To use your login credentials, always select **`OAuth`** mode.

### 4. Base URL Configuration

- **OAuth providers (e.g. `cursor`)**: Leave **API Base URL blank** to automatically use the official endpoint (e.g. `https://api2.cursor.sh` for Cursor). Only specify a custom `baseUrl` if you are routing traffic through a dedicated local HTTP/2 proxy.
- **Third-party & compatible providers**: Specify the endpoint URL for any compatible provider or reverse proxy, for example:
  - Commercial / aggregator APIs: `https://api.deepseek.com/v1`, `https://openrouter.ai/api/v1`
  - Self-hosted / local runtimes: `http://localhost:11434/v1` (Ollama), `http://localhost:8000/v1` (vLLM)
  - Custom reverse proxies / gateways: `http://localhost:20128/v1`

### 4a. Discovering Models from a Provider

On a provider card in Manage Models, **Discover models** asks the provider which models it serves and lets you add them in bulk instead of typing each one. A new provider must be created (Add Provider → Confirm) before it can be probed; the button is disabled for the `gemini` protocol and while the provider has no Base URL.

- **Request**: `GET {baseUrl}/models` (a base URL already ending in `/models` is used as is). Anthropic-protocol providers without a path use `/v1/models?limit=1000` and send `x-api-key` + `anthropic-version` in addition to `Authorization: Bearer`; the list is not paginated beyond 1000 entries. The `gemini` protocol is not supported.
- **Why the backend**: the WebView's CSP (`connect-src 'self' ipc:`) and CORS block direct requests, so `src-tauri/src/model_probe/` (`probe_models`, reqwest + rustls/ring) performs the call and returns the raw body; `src/app/model-probe.js` parses it. reqwest is built with `rustls-no-provider`, so `model_probe` installs the `ring` provider itself before the first client is built (otherwise reqwest panics).
- **Credentials**: the key is only sent in *API Key* auth mode (a provider set to `oauth` / `none` sends none, even if an `apiKey` is still in the file). A key that looks like an environment variable name (`FOO_BAR`) is resolved from the app's environment, otherwise it is used literally; `!command` keys are refused. Redirects are followed only within the same host and port (≤ 3) and never from HTTPS to HTTP (a plain `http://:80` → `https://:443` upgrade is allowed), and error messages never include the key or URL.
- **Field mapping**: `id` is kept verbatim; name = `name` → `display_name` → `id`; context = first positive integer of `context_length` / `context_window` / `max_context_length` / `max_model_len` / `max_input_tokens` / `inputTokenLimit` / `top_provider.context_length`, default **200000**; max output = `max_output_tokens` / `max_completion_tokens` / `top_provider.max_completion_tokens` / `outputTokenLimit`, default 8192, never above the context; reasoning from `reasoning` / `supports_reasoning` / `thinking` / `capabilities.*` / `supported_parameters`; thinking levels only when the response lists them (`reasoning_efforts` and similar, restricted to `minimal…max`); vision from `architecture.input_modalities` / `modalities` / `architecture.modality` / `capabilities.vision`.
- **Not sent**: provider-level custom `headers` from `models.yml` are not forwarded to the probe request.
- **Adding**: picked models are merged into the provider in memory (by id, existing entries win; models already present are greyed out in the dialog). Nothing is written until you press **Save & Apply** in Manage Models. The probe uses the in-memory config, including edits not saved yet.

### 5. Runtime Model Reloading

`omp` agent sessions load and cache model configurations upon startup:

- Newly added or modified models in `models.yml` take effect when opening a **new tab** or restarting the session.
- If an active session cannot switch to a newly added model, PiDesk provides in-chat guidance prompting you to open a new tab.

---

## Architecture Overview

Three layers:

```
┌─────────────────────────────────────────────────────┐
│  Tauri WebView  (src/)                              │
│                                                     │
│  app-live.jsx ──► OMP_BRIDGE ──► live.js            │
│       │                │                            │
│  React state    RPC event handlers                  │
│  (messages,     (turn, message, tool,               │
│   model, ctx,    extension_ui, sparkline)           │
│   kanban…)             │                            │
│                  adapter.js (pure transforms)       │
└────────────────────────┬────────────────────────────┘
                         │  Tauri IPC (invoke / events)
┌────────────────────────▼────────────────────────────┐
│  Rust  (src-tauri/src/)                             │
│                                                     │
│  AgentBridge                                        │
│    spawn  omp --mode rpc                            │
│    stdin  ◄── send_command (JSON lines)             │
│    stdout ──► agent://line events (JSON lines)      │
│    kill   on drop / stop_session / hot-reload       │
└────────────────────────┬────────────────────────────┘
                         │  stdin / stdout pipes
┌────────────────────────▼────────────────────────────┐
│  omp  (oh-my-pi coding agent)                       │
│    JSON-line RPC protocol                           │
│    streams AgentSessionEvents to stdout             │
└─────────────────────────────────────────────────────┘
```

**Layer responsibilities:**

- **Rust (`src-tauri/src/`)** — `agent/` module: `mod.rs` (`AgentBridge` public API), `inner.rs` (`BridgeInner` per-session state), `spawn.rs` (candidate resolution + Win `CREATE_NO_WINDOW`), `reader.rs` (stdout/stderr threads + bounded `read_until_capped`, 16 MiB cap).
- **Bridge (`src/live.js`)** — Listens to `agent://line/{id}` for the active session; holds per-session live state and `sessionRegistry` (tabs). Exposes `window.OMP_BRIDGE` (commands + `onUpdate`) and legacy `window.OMP_DATA`. Split-out pieces live in `src/live/` and register on `window._Live`: `defaults.js`, `prefs.js`, `tauri-api.js` (plain invoke wrappers spread into `OMP_BRIDGE`), `custom-models.js`, `runtime.js` (shared `state` + `rt`: `rt.session` per-tab volatile vars, `rt.conn` transport bookkeeping, `rt.seq` counters), `todo-phases.js`, the event handlers `events-ui.js` / `events-tool.js` / `events-message.js`, plus `models.js`, `response-handlers.js`, `tab-titles.js`, `session-switch.js`, `sessions.js`, `session-branch.js`, `window-chrome.js` (factories wired in `live.js`, which stays the assembly layer: transport, `handleLine`, `OMP_BRIDGE`).
- **React (`src/app-live.jsx` + `src/app/` + `src/design/*/`)** — Sole React root. Uses `useBridgeSnapshot` to mirror `OMP_BRIDGE.onUpdate` into hooks.

---

## Tauri IPC Commands

The frontend calls these Rust commands via `invoke()`:

| Command | Signature | Description |
|---------|-----------|-------------|
| `start_session` | `(sessionId: String, cwd: String) → Result<()>` | Spawn omp for a new tab session (`cwd: ""` = omp default) |
| `stop_session` | `(sessionId: String) → ()` | Kill that tab’s omp process and reap it off-thread |
| `send_command` | `(sessionId: String, json: String) → Result<()>` | Write a JSON line to that session’s omp stdin |
| `session_status` | `(sessionId: String) → Option<String>` | Returns cached startup error if the last `start_session` failed |
| `open_project` | `() → Result<Option<String>>` | Native folder picker dialog |
| `list_directory` | `(path: String) → Result<Vec<FileEntry>>` | Read files & directories under path, sorted dirs first then files |
| `rename_file` | `(oldPath: String, newPath: String) → Result<()>` | Rename a file or directory |
| `delete_file_or_dir` | `(path: String) → Result<()>` | Delete a file or directory recursively |
| `open_path_default` | `(path: String) → Result<()>` | Open with OS default application |
| `open_with_editor` | `(editor: String, path: String) → Result<()>` | Open a file with the external editor command from Tweaks (`externalEditor`). `editor` is a command line (double quotes group tokens, backslashes are literal); an unquoted string that is itself an existing path is used whole. `{file}` in the args is replaced by the path, otherwise the path is appended. Windows probes `.exe/.cmd/.bat/.com` on PATH; macOS `.app` bundles go through `open -a` (extra args are forwarded after `--args`, which macOS ignores if the app is already running). An unquoted command whose leading part is an existing absolute path (e.g. `C:\Program Files\X\x.exe -g`) is split at that path. Detached: stdio nulled, child reaped on a background thread |
| `pick_editor_executable` | `() → Result<Option<String>>` | Native file picker for the editor executable (extension filter on Windows only) |
| `reveal_in_explorer` | `(path: String) → Result<()>` | Reveal and select file or directory in OS file manager (File Explorer / Finder) |
| `start_file_watch` | `async (watchId: String, path: String) → Result<()>` | Start a recursive filesystem watcher emitting `files://changed` (`{ watchId, path }`). Registration runs in `spawn_blocking`; a per-id ticket (`file_watcher/state.rs`) makes a `stop_file_watch` that overtakes a slow start win, so no watcher leaks. The root is canonicalized once and used for both the OS watch and ignore matching (`file_watcher/ignore.rs`: only the path relative to the root is checked, ignored dirs like `node_modules`/`target`/`.git` only surface their own create/remove/rename, content and metadata writes are dropped). Debounce is 250 ms quiet with a 1 s hard cap (`debounce.rs`); `Err` and rescan events always refresh |
| `stop_file_watch` | `(watchId: String) → ()` | Stop filesystem watcher, release OS directory handles and invalidate any start still in flight. The ticket is invalidated synchronously; the retired watcher is dropped on a blocking thread (dropping an `FSEvents` watcher joins its thread on macOS) |
| `capture_screen` | `() → Result<String>` | Capture primary monitor via `xcap`, downscale if >1920px, and return JPEG base64 |
| `start_region_capture` | `(target: Option<String>) → Result<()>` | Hide caller, capture screen, freeze buffer, and open fullscreen overlay window |
| `finish_region_capture` | `(x: u32, y: u32, width: u32, height: u32, scaleFactor: f64) → Result<()>` | Crop raw frozen image on Rust side and emit `main://screenshot-result` or `quickbar://region-result` |
| `finish_annotated_capture` | `(base64Data: String, width: u32, height: u32) → Result<()>` | Deliver frontend-composited annotated PNG to the active window |
| `save_screenshot_to_disk` | `(base64Data: String, defaultFilename: Option<String>) → Result<Option<String>>` | Prompt native OS file save dialog (unpinning overlay & attaching parent) and write decoded image |
| `save_markdown_export` | `(content: String, defaultName: Option<String>, title: Option<String>) → Result<Option<String>>` | `/export` → Markdown: validate (non-empty, ≤ 64 MiB) **before** showing a single-filter `.md` save dialog (parented to the main window), then write the picked path. Returns the saved path, `null` when cancelled. The frontend never supplies a destination |
| `save_html_export` | `(sourcePath: String, defaultName: Option<String>, title: Option<String>) → Result<Option<String>>` | `/export` → HTML: `sourcePath` is the file omp wrote (relative paths anchor to the "no project" workspace; must be an existing `.html`/`.htm` file). Shows a single-filter save dialog, moves the file there and removes the original. Saving onto the source itself keeps it; cancelling deletes the generated file. Returns the saved path or `null` |
| `cancel_region_capture` | `() → Result<()>` | Hide screenshot overlay and restore target window focus only if originally visible |
| `review_check_environment` | `(cwd: String) → Result<GitEnvironmentStatus>` | Inspect whether git is installed and whether cwd is inside a valid git repository |
| `review_list_branches` | `(cwd: String) → Result<Vec<String>>` | Enumerate local and remote git branches for base branch comparison |
| `review_list_commits` | `(cwd: String, count: usize) → Result<Vec<CommitSummary>>` | Retrieve recent commits with hash and subject summaries |
| `review_get_diff` | `(cwd: String, targetKind: String, targetRef: Option<String>) → Result<DiffOutput>` | Query unified git diff (uncommitted, base-branch, or commit) from the repo root, appending untracked files. stdout is read with a hard 8 MiB cap (child killed, output cut on a line boundary, `truncated: true`); output is hardened with `--no-color --no-ext-diff --no-textconv` and fixed `a/` `b/` prefixes. All four `review_*` commands are `async` + `spawn_blocking` |
| `get_screenshot_background` | `() → Option<String>` | Proactively fetch frozen background Data URL during overlay mounting |
| `check_update` | `() → Result<Option<UpdateInfo>>` | Query the updater endpoint; stores the pending `Update` in `UpdateState`. `UpdateInfo` = `{ version, currentVersion, notes, date }` |
| `install_update` | `() → Result<()>` | Download + verify (minisign) + install the pending update, emitting `update://progress` `{ downloaded, total, percent }` |
| `show_main_window` | `() → ()` | Unminimize, show and focus the main window (restores the Dock icon on macOS) via `main_window::show`. The main window's capability file grants no `window.show` / `unminimize` / `setFocus`, so the Quick Bar host relay calls this instead of the JS window API |
| `get_default_shortcuts` | `() → ShortcutConfig` | Return the platform default shortcuts (`CmdOrCtrl+Alt+Space` on Linux, `CmdOrCtrl+Shift+Space` elsewhere; `Alt+S` for region screenshot), driving the Tweaks "Reset" button |
| `open_local_network_settings` | `() → Result<()>` | macOS: open System Settings → Privacy & Security → Local Network (`/usr/bin/open` on a fixed `x-apple.systempreferences:` URL, spawned and reaped off-thread; no input from the frontend). No-op `Ok(())` elsewhere so the frontend can call it unconditionally. Used by the chat error card hint (`design/chat/error-hint.jsx`) |
| `restart_app` | `() → ()` | `AgentBridge::stop_all()` then `app.restart()` — applies an installed update without orphaning omp children |

---

## RPC Protocol

The frontend communicates with `omp` exclusively through the Tauri IPC bridge. `live.js` sends JSON commands via `invoke("send_command", { sessionId, json })`; the Rust stdout reader emits `agent://line` events.

### Commands sent (stdin → omp)

| Command | When |
|---------|------|
| `get_state` | On `ready`, after each `turn_end` |
| `get_messages` | On `ready` |
| `get_available_models` | On `ready` |
| `prompt` | User sends a message |
| `abort` | User clicks abort |
| `set_model` | User picks a model in ⌘K bridge |
| `cycle_model` | User clicks `/model` command |
| `cycle_thinking_level` | User cycles thinking in composer / `/thinking` |
| `compact` | User runs `/compact` |
| `export_html` | `/export` → HTML: omp writes the file, then `save_html_export` moves it to the user's chosen path |
| `get_entries` | Undo message — read the session entries (ids, parent chain, `leafId`); also `/export` → Markdown (the transcript is built from these entries) |
| `branch` | Undo message — roll back to before a user entry (`{ entryId }` → `{ text, cancelled }`) |
| `get_session_stats` | After each `turn_end` |
| `extension_ui_response` | Auto-cancel for interactive UI requests |

### Events received (stdout → frontend)

| Event | Handler |
|-------|---------|
| `ready` | Bootstraps initial data fetches |
| `turn_start` / `turn_end` | Streaming state, TPS calculation, cost accumulation |
| `message_start` | Creates user/assistant bubbles; stamps model name |
| `message_update` | Updates streaming bubble from accumulated content |
| `message_end` | Finalises bubble (`streaming: false`) |
| `tool_execution_start` | Creates running tool card |
| `tool_execution_end` | Finalises tool card with result/diff/output |
| `extension_ui_request` | `select`/`input`/`editor` (ask, omp ≤19.0) and `form` (ask, omp ≥19.1, see "ask `form`" below) become ask bubbles; other interactive types auto-cancelled; others ignored |
| `agent_start` / `agent_end` | Re-fetches session state |

---

## Frontend State Flow

```
omp stdout
  └─► agent://line Tauri event
        └─► handleLine(rawLine)
              ├─► responses.handleResponse(resp)   — RPC responses (live/response-handlers.js)
              │     ├── get_state         → applyRpcState() → notify()
              │     ├── get_available_models → state.models → notify()
              │     ├── set_model         → state.model + current flags → notify()
              │     └── cycle_model       → state.model + thinkingLevel → notify()
              └─► _handleEvent(ev)        — AgentSessionEvents
                    ├── turn_start/end    → isStreaming, TPS, cost
                    ├── message_*         → streamingBubble lifecycle
                    ├── tool_execution_*  → tool cards
                    └── extension_ui_request → auto-cancel interactive

notify()
  ├─► subscribers (OMP_BRIDGE.onUpdate callbacks)
  │     └─► React setState calls in app-live.jsx
  └─► window.OMP_DATA sync (for components reading globals directly)
```

---

## Key Design Decisions

### `omp --mode rpc` not `omp --rpc`

`--rpc` is not a valid flag; `omp` falls through to interactive TUI mode and outputs ANSI escape codes instead of JSON, which breaks frontend parsing entirely. Confirmed from source — the launch command must be `omp --mode rpc`.

### Blank line = skip, not EOF

The Rust stdout reader originally used `_ => break` for both empty lines and IO errors; one blank line from `omp` killed the reader thread silently.  
Fix: `Ok("") => continue`, `Err(_) => break`. Do not revert to `reader.lines()` with a blanket `_ => break`.

### `AgentBridge` kills child on drop

Stores `Child` alongside stdin. `drop`, `stop_inner`, and the beginning of `start` all call `child.kill() + child.wait()` so hot-reloads and tab closes leave no orphaned `omp` processes.

### Event delegation for window controls

`WindowChrome` is painted by React after `DOMContentLoaded`. `querySelector` at that point finds nothing. All window control clicks are caught by a single delegated listener on `document`.

### `set_model` response must be handled

Without it, `state.model` stays stale. The next `turn_start` calls `notify()` which pushes the old model back to React, reverting the display mid-turn. The response is handled and calls `notify()` immediately.

### Model list above commands in ⌘K bridge

With 8 command rows, the model section was below `max-height: 60vh` and invisible without scrolling. Models now render first.

### Client-side thinking-level cycle

omp 18.x `get_state` does not include `thinkingLevel`; `cycle_thinking_level` returns null or default omp levels. PiDesk cycles client-side through the active model's configured efforts (`off` followed by `thinking.efforts` defined in `models.yml`, falling back to `off → low → medium → high`) and pushes the choice to omp via `set_thinking_level`. **Never use `"auto"`** — it is not a valid RPC level; omp silently ignores it.

### Compact response token backfill

The omp compact response contains `tokensBefore` (may be 0 in some versions) but **not** `tokensAfter`. PiDesk snapshots pre-compact tokens from `contextUsage` at send time, then back-fills `tokensAfter` from the next `get_state` via `rt.session.compactBackfillId` (`live/runtime.js`, saved/restored with the tab snapshot; back-filled in `live/response-handlers.js`).

### Undo a sent message (omp `branch`)

Flow (`undo-bridge.js`, wired from `live.js`): `get_entries` → `UndoMessage.resolveTarget` → `branch { entryId }` → truncate `state.messages` → reset derived state → `get_state` → composer gets the text/images back (`composer-restore` event).

- **Native RPC, not file surgery.** omp's `branch` writes a *new* `.jsonl` containing everything before the chosen user entry (header `parentSession` → old file) and switches the running process to it; todo/subagents/async jobs/memory are reset by omp. The old file stays on disk as a backup (it shows up in History). No process restart, no Rust involved.
- **`get_entries`, not `get_branch_messages`.** The latter drops image-only user messages and returns text only. The `branch` response also omits the stored images, so they are taken from the UI message.
- **Tail alignment.** UI messages have no entry id, and the UI list is head-trimmed (`trimMessages` in `live/runtime.js`, 169 cap) while compaction drops old turns from `get_messages`, so "N-th user bubble from the start" does not line up with the file. The newest user bubbles always do: count from the end, then verify whitespace-insensitive text + image presence of every bubble from the target to the end. Any mismatch (e.g. a steer bubble not yet persisted) → refuse, never guess — `branch` is destructive.
- **No `get_messages` after undo.** Its merge into `state.messages` is positional and mis-aligns on a trimmed list; the locally truncated list is authoritative.
- **Tab re-binding.** The registry entry's `sessionFile/sessionPath/savedSessionId` are refreshed in `applyRpcState` (`live/response-handlers.js`) whenever omp reports a different file; otherwise History would treat the backup as "open" and allow the new file to be opened in a second tab (two omp processes on one jsonl).
- **One busy guard.** `UndoBridge.busyReason()` (exposed as `OMP_BRIDGE.undoBlocked`) returns `null | "running" | "async"` and is the single source of truth for the button (`useUndoMessage`) and the bridge. `"running"` = streaming, `rpcState.isCompacting`, or a pending compact card (manual `/compact` never sets `isCompacting`); `"async"` = `hasPendingAsyncWork` — omp's `branch()` cancels its own background jobs. `AgentSession.branch` does not refuse while busy, so the bridge re-checks before sending `branch`.
- **Tab switches wait for an in-flight undo.** `switchToSession` (`live/session-switch.js`) awaits `undoBridge.whenIdle()` first. Switching tears down the old session's `agent://line/{id}` listener, so the `get_entries`/`branch` responses would otherwise never arrive (30 s timeout, error bubble in the *new* tab, undone text lost). `whenIdle` adds one macrotask so the hook's `composer-restore` dispatch runs before the switch. Failure warnings are written only if the originating session is still active.
- **Known limitation.** If omp rewrites a prompt before persisting it (slash command / template / `@model` expansion), `message_start` echoes the expanded text and the UI shows an extra bubble; the tail check then fails safely (`undo.fail.locate`) for that message and everything before it. Fixing it needs optimistic-echo de-duplication in `live.js`.
- Finished tool cards are ephemeral (removed from `state.messages` on `tool_execution_end`), so `countAffected().tools` is ~0 in live sessions and `toolLogs` are left untouched by undo.
- Agent edits to files on disk are **not** reverted — the confirm dialog says so.

### Export (`/export`)

`/export` opens `design/export-format-modal.jsx` (Markdown / HTML); the pick calls `OMP_BRIDGE.exportSession(format)` (`export-bridge.js`, wired from `live.js` like `undo-bridge.js`).

- **Format is chosen in-app, before the save dialog.** `rfd` 0.16 flattens all filters into one `setAllowedFileTypes` list on macOS (no format dropdown), `tauri-plugin-dialog`'s `save_file` does not report which filter was picked, and Linux GTK does not append an extension. So each format has its own single-filter command (`save_markdown_export`, `save_html_export`, shared helpers in `src-tauri/src/export_common.rs`); a result without any extension gets `.md` / `.html` (`complete_picked_path`), a user-typed extension is respected. If the completed name already exists the save is refused, because GTK only confirmed an overwrite of the extension-less name. The suggested name is the tab title with `/` and `\` flattened to `_` (the Rust sanitiser otherwise keeps only the part after the last separator).
- **Markdown** = `get_entries` → `ExportMarkdown.toMarkdown(entries, leafId, labels)` (`app/export-markdown.js`). Never the UI list (head-trimmed, carries client notices). Only user and assistant text of the active branch (`leafId` back along `parentId`; unknown `leafId` → last entry; cycles terminate). Thinking, tool calls/results, `developer`/`fileMention` rows, compaction etc. are dropped; image-only user turns keep an image placeholder; assistant turns separated only by tool rows merge into one `# Assistant` section; plan-mode framing is stripped (`UndoMessage.stripPlanFraming`); role headings are `# ` with no `---` rules; a dangling code fence is closed so it cannot swallow the next heading. An export with nothing to say shows a notice and **never opens the dialog**.
- **HTML** = omp `export_html` → `save_html_export`. The old command copied then deleted the source, which destroyed the export when you saved onto the same path, and left the generated file in the project directory when you cancelled; both are fixed (and the dialog is now parented to the main window, file I/O runs in `spawn_blocking`).
- **Known limit.** `get_entries` is a single stdout line and `agent/reader.rs` drops lines over 16 MiB, so a huge (image-laden) session times out; the Markdown path then reports a timeout and suggests retrying or the HTML export. Undo shares this limit. `exportSession` fails fast when `state.agentError` is set (a dead omp never answers, and the pending RPC would hold the tab-switch gate for the whole 30 s); `_send` swallows send failures, so a process that dies *during* an export still times out.
- The exported HTML loads its viewer from a CDN in release builds of omp (needs internet to render); Markdown does not.
- **Tab switches wait for an in-flight export** (`_export.whenIdle()` via `awaitBridgesIdle` in `live/session-switch.js`); notices are written only to the tab the export started in. Overlapping exports are ignored (`busy`).

### In-app updates

Built on `tauri-plugin-updater`; the JS side never imports the plugin (no bundler) — `src-tauri/src/update.rs` wraps it in three commands (`check_update`, `install_update`, `restart_app`, see the IPC table) and the plugin's own IPC is deliberately **not** exposed to the webview (no `updater:default` capability): the Rust side calls the plugin through `UpdaterExt`, which needs no capability, so a compromised page cannot pass its own `proxy` / `headers` / `allowDowngrades` to `plugin:updater|check`.

- **Endpoint / artifacts.** `tauri.conf.json` → `plugins.updater.endpoints` points at `releases/latest/download/latest.json`; `bundle.createUpdaterArtifacts: true` makes `tauri-action` upload that file plus a `.sig` per installer. Pre-releases never become `latest`, so they are not offered.
- **Signing (one-time setup).** `npx tauri signer generate -w ~/.tauri/pidesk.key` → put the private key + password in the repo secrets `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` and the public key into `plugins.updater.pubkey` (already configured in `tauri.conf.json`; the repo secrets must still be set before a release is cut). `tauri build` now **requires** the private key env var. Back the key up — losing it strands installed copies. Builds older than the first updater-enabled release must be upgraded manually once.
- **Frontend.** `app/updater.js` is the pure state machine (`idle → checking → available → downloading → ready`, plus `uptodate`/`error` with `source: "check" | "install"`; tested in `test/updater.test.mjs`). `app/use-updater.jsx` binds it to the commands and the `update://progress` event, runs a silent check 5 s after boot and every 24 h (Tweaks → "check for updates automatically", `autoUpdate`, default on). UI: `design/chrome/update-banner.jsx` and the version row `design/tweaks/update-control.jsx`. "Later" only sets `dismissed` (hides the banner; `phase`/`info` stay, so Settings still offers install / restart and a finished install is never re-downloaded); silent checks never disturb an `available` update or a retryable install error, and `Updater.canCheck` / `canInstall` (used by the hook together with in-flight refs, and by Rust's `installing` flag) stop duplicate requests. "Skip this version" (`ignore`) is stored in `localStorage` (`pidesk.update.ignored`); a manual check still shows an ignored version. The banner's release notes come from `latest.json` `notes` (= the generated release body), so `summarizeNotes` cuts at the first `---` and drops the `##` title / "What's Changed" heading and inline Markdown.
- **Platform notes.** On Windows the installer (`installMode: passive`) ends the process itself via `std::process::exit(0)`, so the `ready` state is mostly seen on macOS/Linux and `restart_app` / `Drop` never run there; `check_update` therefore builds the updater with `on_before_exit` (which **replaces** the plugin's default hook, so it calls `AgentBridge::stop_all()` *and* `cleanup_before_exit()`) to avoid orphaned omp children. `restart_app` is `async` + `spawn_blocking` so killing children never blocks the main thread. Linux can only self-update an AppImage; for `.deb` installs `install_update` fails and the banner offers "Download manually" (opens the Releases page via `open_url_external`). Homebrew-cask installs update in place, so the cask's recorded version may lag until the next `brew upgrade`.

### ask `form` (omp ≥19.1)

omp ≥19.1 sends one `extension_ui_request { method: "form", html }` per `ask` call; the old `select`/`input`/`editor` path is untouched. Pipeline: `app/ask-form-parse.js` (+ `ask-form-fields.js`, `ask-form-spans.js`; `DOMParser` on an inert document, only a plain AST survives — `<a>` flattened, remote images dropped) → `AskModel.buildFromForm` → bubble `mode:"form"` → `design/chat/ask-form*.jsx` → `app/ask-form-answer.js` (`validate`, `buildData`, `planForm`) → `{type:"extension_ui_response", id, data}` or `{cancelled:true}`.

- omp does **not** enforce `required`/`min`/`max`/`pattern`; the client does (structured errors `{code, params}`, text via `ask.form.error.*`). Hidden inputs are merged by omp — never echoed. Array answers only for multi-choice groups with >1 option (a lone checkbox is a string). "Other" is derived (radio/checkbox group, ≥2 options, none starting with "Other") and sent as the typed text (deduped; omp rejects duplicates).
- Submit puts the bubble in `pending` with a masked summary (password never reaches `state.messages`/snapshots); `finalize({aborted})` turns it into answered/cancelled. Forms with no named field *and* no named card are unanswerable: `{cancelled:true}` + a notice (`ask.form.unsupported`). Parse failure behaves the same.
- `<booldeck>` cards (omp 19.7): `app/ask-form-cards.js` + `design/chat/ask-form-deck.jsx`. The draft carries `cards: { [cardIdx]: true | false | null }` (index into `form.cards`, `null` = skipped); `buildData` adds `{ [name]: boolean }` for answered named cards and **omits** skipped ones — omp's `parseFormDialogResponse` throws on `null`. Unnamed cards are ignored everywhere (omp's `deckProblems` rejects them, and also a deck beside named controls, so real forms are cards-only). Always spread the previous draft when updating it (`setField`/`setCard`), or one kind of edit wipes the other.
- Timeout: omp enforces the deadline itself (`ev.timeout` ms; none in plan mode). It sends a `cancel` frame with no timeout marker, submits `defaultFormData` (never includes cards) and ends the tool cleanly with `result.details.timedOut`. `events-tool.js` passes that to `finalizeAsks({ timedOutDetails })` (not on `isError`); `events-ui.js` runs `AskModel.settleTimedOut` *before* `finalize` closes the bubble: state `timedOut`, `submitted` = `details.answers` non-empty (empty = a required field stayed unanswered), summary built locally from `defaultDraft` (password stays masked). The open bubble only shows a static "times out after N s" hint — no countdown, omp owns the clock.
- Known limits: mermaid/svg/remote images degrade to placeholders; table-of-controls labels are simplified; the draft lives in React state only, so it is lost on tab switch. Confirmed against real 19.7.0 frames: omp echoes the submitted JSON — **passwords included** — in `tool_execution_end.result.content[0].text` (and in `details.answers`), so `events-tool.js` masks the values of the form's password fields (`app/ask-result-mask.js`, names from the newest `form` bubble) before writing `state.toolLogs`; the chat card is removed at tool end and never shows the text. Control-level `disabled` (`<input disabled>`, `<select disabled>`, `<fieldset disabled>`, `<optgroup disabled>`) is not parsed (only `<option disabled>` is). A `<option disabled selected>` placeholder is shown as "nothing chosen" (draft `null`, rendered with value `""`), not auto-replaced by the first enabled option. `test/fixtures/ask-form-19.7.json` is hand-written (kept for branches no model run reaches: images, tables, validation attributes); the real 19.7.0 sessions in `test/fixtures/captured/ask-19.7.0-form-*.jsonl` are replayed by `test/ask-captured.test.mjs`.
- Verified against real omp 19.7.0 captures: a timed-out `<booldeck>` reports `details.answers` with **one empty answer per card** (`answer: ""`) and result text `{}` → bubble "submitted", every card "(skipped)"; a timed-out ordinary form reports the preselected values; the `ui_request` carries `timeout` (ms) only when `ask.timeout` is set; a cancelled form ends the tool with `isError: true` ("Ask tool was cancelled by the user"); a `type="number"` answer is sent as a string and echoed by omp as a number.
- **Recording real `ask` sessions**: `node test/tools/capture-ask.mjs --scenario form-single|form-multi-other|form-text|form-select|form-password|form-booldeck|form-cancel|form-timeout|form-booldeck-timeout` (stops after one completed ask; weak models often repeat it). `test/tools/capture-form.mjs` builds a legal answer from the parsed form (index-addressed tokens `field:N=opt:K`, `field:N=other:TEXT`, `field:N=text:V`, `deck:N=yes|no|skip`, `form:cancel`, `form:timeout`); the recording keeps `tool_execution_end.result` (text capped at 4 KB). The `*-timeout` scenarios need `ask.timeout: 15` in `~/.omp/agent/config.yml` (default 0 = off; append on its own line — the file may lack a trailing newline) and **must be restored afterwards**. Replay: `test/ask-captured.test.mjs` re-derives the draft from the recorded `data` (`test/helpers/form-draft.mjs`), sends it through `answerAsk` and compares the wire frame including `data`. Use fake secrets only (`dummy-pw-123`).
- Phase 4 real-device checks: macOS WKWebKit renders `.ask-form-select { appearance: auto }` as the system Aqua control and may ignore the custom `background`/`border` (dark themes); check the dropdown there, plus the "Other" row (text box beside, not inside, its `<label>`) and column-flex control heights.

### Math (KaTeX)

Replies may contain LaTeX. `app/marked-math.js` adds a `blockMath` and an `inlineMath` extension to the shared `marked` and renders them with the vendored KaTeX (`src/katex/`, v0.19.1). The Quick Bar gets finished HTML from the main window (`quickbar-host.js`), so it only links `katex/katex.min.css`; that link must stay **before** `platform.css` (the `.katex-display` overflow rules live there, in the file both windows load).

- Syntax: block `$$…$$` / `\[…\]` on their own line(s), never across a blank line; inline `$$…$$`, `\[…\]`, `\(…\)`, and pandoc-style `$…$` (no space after the opener or before the closer, closer not followed by a digit, `\$` allowed inside). Token contract: TeX source in `tok.text`, delimiters in `tok.raw`, `tok.display`.
- The block `start()` anchors on `\n`: marked calls it on `src.slice(1)` and cuts paragraphs before it sees code spans, so an unanchored `$$` would split `` `$$x$$` ``. Mid-line and list-item display math is handled by the inline extension.
- KaTeX options: `output: "html"` (the hidden MathML twin would be selected by `.selectable *` and doubles the Quick Bar IPC payload), `trust: false`, `strict: "ignore"`, `maxSize: 10`, `errorColor: var(--rose)`. Results are cached per `(display, tex)`; without KaTeX the escaped source is emitted.
- Known limit: marked extensions are not masked from `emStrong`, so a `**` *inside* a formula can be taken by emphasis (`**a $x**y$ b**`). Covered in `test/marked-math.test.mjs`.
- Upgrading KaTeX: `npm pack katex`, copy `dist/katex.min.js`, `dist/katex.min.css` and `dist/fonts/*.woff2` into `src/katex/`, then strip the `.woff` / `.ttf` sources from every `@font-face` in the CSS (only `woff2` is shipped; both WebView2 and WKWebView support it): `s/,url\([^)]*\.woff\) format\("woff"\),url\([^)]*\.ttf\) format\("truetype"\)//g`. Update the version above.

### Quick Bar delta projection (`quickbar://delta`)

`quickbar-host.js` emits `{ html, markdown, thought, tool, cwd }` per relay frame. While the reply has no text yet the overlay shows, in priority order: the **tool row** (`tool`, from `app/quickbar-tool.js` → newest entry of `snap.runningTools`; `quick-bar/tool-ticker.jsx`, target ellipsised), the **thinking ticker** (`thought`, `app/quickbar-thought.js`; `thought-ticker.jsx`, tail scrolls), then the static "thinking…". Reply text always wins. `tool.label` comes from `window.TOOL_META`, which `quickbar-host.js` must read at `_emitSnap` call time (icons.jsx is a Babel script and loads after it). Known limit: when a message has intro text *before* its tool call, the projection already has reply text, so no tool row is shown for that wait.

### Quick Bar "open in PiDesk" (escalate)

The result pane's action row (`quick-bar/open-in-main-btn.jsx`, shown once the turn is over — also for tool-only or failed turns) and `Ctrl/Cmd+Enter` share `handleEscalate` in `quick-bar.jsx`: it reads `fromTurn = submittedRef.current` **before** resetting local state, emits `quickbar://escalate { text, fromTurn }` to the main window and hides the bar. `quickbar-host.js` then:

- calls `_detach()` and resets the tray activity to `idle` (the relay is the only driver of it, otherwise the tray stays on "streaming" while no frames are relayed any more);
- picks the tab via `QuickBarEscalate.resolveTarget` (`app/quickbar-escalate.js`): only with `fromTurn`, using `_turnSessionId` (the tab the last prompt went to; cleared at every `submit` entry and set in `sendPrompt`, so a still-opening new-session tab never falls back to the previous turn's tab), and only if that tab still exists and is not already active;
- fires `activateSession(id)` **without awaiting** (`switchToSession` waits for in-flight undo/export; that must never keep the window from appearing) and then `invoke("show_main_window")`.

Window raising goes through Rust because the `main` capability has no `core:window:allow-show` / `allow-unminimize` / `allow-set-focus` — the former JS `win.show()` calls were silently rejected.

**Draft hand-off.** A non-empty `text` (`QuickBarEscalate.draftOf`: trimmed, whitespace-only → none) is appended to the main composer, never sent. The host calls `show_main_window` first and dispatches the `composer-restore` event `{ text, focus: "polite" }` in its `finally` — a minimized/hidden webview has no layout, so filling it earlier would collapse a multi-line draft. `Composer`'s height effect uses `ComposerInsert.fitHeight` (leaves the height alone while `scrollHeight` is 0) and `composer-restore.jsx` re-fits in `requestAnimationFrame`. `focus: "polite"` focuses the textarea only if `ComposerInsert.canTakeFocus` allows (no `ModalStack` layer, focus not inside a `[role=dialog]` or another editable control such as the command palette input); the draft is written regardless. Known limit: the Review drawer is not in `ModalStack`, so if its focus sits on a non-editable control the composer may still take focus. Undo (`use-undo-message.jsx`) sends no `focus` and keeps the unconditional focus. The Open in PiDesk button shares `handleEscalate`, so a follow-up typed after the reply also moves over; screenshots/region thumbnails are not carried. The Quick Bar input is cleared after hand-off and its hint reads `quickbar.hint.escalateDraft` (kept no longer than `quickbar.hint.escalate`, otherwise the hint bar wraps on the first keystroke and the window jumps via `set_quick_bar_height`).

### Global shortcuts (Linux Wayland & overlay focus)

On Linux Wayland sessions where `org.kde.kglobalaccel` is already owned on the session bus (checked via `org.freedesktop.DBus.NameHasOwner` so `kglobalaccel5` is never D-Bus-activated on non-KDE desktops), `src-tauri/src/shortcut_kglobalaccel.rs` registers both `quick_bar` and `screenshot` natively via KF5 `KGlobalAccel` (`SetPresent | NoAutoloading`, `flags = 6`) instead of the X11 `global-hotkey` plugin (whose `XGrabKey` state machine drops `KeyRelease` when focus changes).

- **Default hotkey.** Linux defaults to `CmdOrCtrl+Alt+Space` (`Ctrl+Alt+Space`) to avoid fcitx's `Ctrl+Shift` input-method switch; Windows and macOS keep `CmdOrCtrl+Shift+Space`. Existing `quick-bar-shortcut.json` files are preserved.
- **Fallback and conflicts.** D-Bus, protocol (e.g. Plasma 6 / KF6), key-parse, or listener errors roll back registered entries and fall back wholesale to `tauri-plugin-global-shortcut`. A single-key conflict at startup (`setShortcut` returning `[0]`) unregisters only the conflicting action and keeps `KGlobalAccel` active for the other; re-trying the same key in Tweaks works once the conflict clears because unbound actions skip the no-op check. Rebinding checks both actions for equivalence (platform-aware `CmdOrCtrl`) and rejects duplicates / conflicts with localized error codes (`tweaks.shortcut.err.{conflict,duplicate,invalid}`).
- **Cleanup and known limit.** Registered actions are unregistered on `RunEvent::Exit`, `KGlobalAccelClient::drop`, and updater `on_before_exit`. Only actions registered by this process are removed, so a second instance exiting during single-instance handoff never touches the running instance. If the process is killed (`SIGKILL`) or crashes, KF5 keeps the entries in `~/.config/kglobalshortcutsrc` until PiDesk restarts or the user logs out and back in.
- **GTK3 threading and focus.** `quick_bar::reposition` calls `primary_monitor()`, which reads `_NET_WORKAREA` via GDK on the calling thread; `toggle_quick_bar` therefore dispatches via `run_on_main_thread`, and `set_quick_bar_height` must stay a synchronous command. Because GTK3 clears the focused child widget on `hide()`, both `quick_bar.rs` and `screenshot.rs` re-focus the child `Webview` (`as_ref().set_focus()`) on Linux `WindowEvent::Focused(true)` so the first keystroke (`Esc`, etc.) after re-show is not swallowed. `quick-bar.jsx` also handles `Escape` at the `window` level.

### macOS code signing and Local Network permission

macOS only lets an app reach LAN addresses (`192.168.x.x`, `10.x.x.x`, …) after the user allows it under *Privacy & Security → Local Network*, and it identifies the app by its code signature. An app that only carries the linker's signature (`flags=adhoc,linker-signed`, `Identifier=pidesk`, `Info.plist=not bound`) gets a synthetic `pidesk-<hash>` identity with no bundle id or display name; the permission check then stalls for ~15 s and the omp child (a descendant of PiDesk) fails with Bun's `Was there a typo in the url or port?` — even with the switch on. Terminals work because they have their own grant.

- `src-tauri/Info.plist` (merged by Tauri on macOS) declares `NSLocalNetworkUsageDescription`; `src-tauri/infoplist/{en,zh-Hans}.lproj/InfoPlist.strings` localise the prompt. `src-tauri/tauri.macos.conf.json` (merged only into macOS builds) ships them (`bundle.resources` with one explicit `source → en.lproj/InfoPlist.strings` entry per language: a bare `infoplist/**` glob matches no files and fails `cargo build`/`test`, and `infoplist/**/*` flattens both same-named files into one `Resources/InfoPlist.strings`) and sets `bundle.macOS.signingIdentity` to `"-"`, so the bundler ad-hoc signs the whole `.app` with `--options runtime` (hardened runtime stays at its default `true`). That gives `Identifier=com.raiderwang.pidesk`, bound `Info.plist` and sealed resources. `APPLE_SIGNING_IDENTITY` overrides `"-"`.
- **Ad-hoc limits.** The designated requirement is the cdhash, so grants (Local Network, Screen Recording) are tied to one build. After the identity changes — first build with this signing, and every update — the Screen Recording list can keep a stale `pidesk` entry that cannot be re-enabled: quit PiDesk, run `tccutil reset ScreenCapture com.raiderwang.pidesk`, relaunch and allow again. A Developer ID certificate would make the identity stable (see `release.yml`).
- **Local build without the updater key**: `npx tauri build --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'`. Check with `codesign -dvvv PiDesk.app` (`Identifier=com.raiderwang.pidesk`, `Info.plist entries=…`), and that the strings land at `Contents/Resources/{en,zh-Hans}.lproj/InfoPlist.strings`.
- **UI hint.** `app/lan-error-hint.js` (`shouldHint`: macOS, no `httpStatus`, message matches Bun's connect failures / `No route to host` / `EHOSTUNREACH`) drives `design/chat/error-hint.jsx` under the error card in `assistant-bubble.jsx`, worded conditionally because a plain offline error looks the same. Main window only: the Quick Bar does not project `msg.error`.

### Single instance lifecycle

PiDesk enforces single-instance execution via `tauri-plugin-single-instance`. When a secondary process is launched, it detects the running primary instance, notifies it, and terminates immediately. The primary instance's callback locates the `"main"` window, unminimizes it if minimized, makes it visible if hidden, and brings it to the foreground (`set_focus()`).

### High-DPI Offscreen Canvas Annotation & Compositing

Screenshot annotations (shapes, streamlined notched arrows, freehand lines, mosaic blur, and text) are rendered and composited entirely on an offscreen HTML5 Canvas matching the physical pixel dimensions (`logical bounds × DPR`).  
**Why not Rust-side `imageproc`?**
- Eliminates cross-platform font rendering inconsistencies and missing Chinese/system font fallbacks across Windows, macOS, and Linux.
- Zero extra heavy dependencies: avoids adding font loaders or heavy drawing crates.
- 100% WYSIWYG antialiasing matching the user's interactive preview.

### Native Dialog Parenting & Always-on-top Unpinning on Save

The screenshot overlay runs in a fullscreen, frameless, `always_on_top(true)` Webview window. On Windows, launching an OS file save dialog while the caller window is permanently pinned topmost causes the Desktop Window Manager (DWM) to render the non-topmost common dialog *underneath* the fullscreen overlay, leaving the UI seemingly unresponsive.  
**Solution in `save_screenshot_to_disk`**:
1. Temporarily unpin the overlay: `win.set_always_on_top(false)`.
2. Attach the overlay as the modal dialog parent: `builder.set_parent(&win)`.
3. After the dialog completes or cancels, re-pin and restore focus: `win.set_always_on_top(true)` and `win.set_focus()`.
4. Keep the overlay open after copying or saving so users can continue their workflow uninterrupted.

---

## Development Notes

### Debugging the RPC protocol

**`test-rpc.mjs`** — Standalone Bun/Node script that spawns `omp --mode rpc` directly and exercises the protocol without the full UI.

```bash
node test-rpc.mjs
```

### Frontend load order

Script order in `src/index.html` **is** the dependency graph — Babel has no module resolver:

1. Vendored libs: React, ReactDOM, Babel, `marked.min.js`, `highlight.min.js` → `app/marked-cjk.js` → `katex/katex.min.js` → `app/marked-math.js`
2. Tweaks: `tweaks/style.js`, `tweaks/use-tweaks.js` → `tweaks/panel.jsx`, `tweaks/controls.jsx`
3. UI primitives: `ui/icons.jsx` → `ui/sparks.jsx` → `ui/markdown.jsx` → `ui/plan-annotations.jsx`
4. Chat: `chat/user-bubble.jsx` → `chat/eval-cell.jsx` → `chat/assistant-bubble.jsx` → `chat/tool-card.jsx` → `chat/chat-view.jsx` → `chat/undo-confirm-modal.jsx`
5. `design/composer-restore.jsx` → `design/composer.jsx` → `design/palette/*` (command palette) → `design/file-tree-panel.jsx` → `design/chrome/*` (window-chrome, tab-bar, status-bar, ambient-rail, agent-error-banner, update-banner) → `design/plan/*` → `design/dock/*`
6. Live data: `model-names.js` → `adapter.js` → `peer-session.js` → `undo-bridge.js` → `export-bridge.js` → `live/*` (`defaults`, `prefs`, `tauri-api`, `custom-models`, `runtime`, `todo-phases`, `tab-titles`, `events-ui`, `events-tool`, `events-message`, `models`, `response-handlers`, `session-switch`, `sessions`, `session-branch`, `window-chrome`) → `live.js`
7. App helpers: `app/constants.js` → `app/use-bridge-snapshot.jsx` → `app/use-global-shortcuts.jsx` → `app/use-dock-state.jsx` → `app/use-undo-message.jsx` → `app/use-updater.jsx`
8. `app-live.jsx` (last)

Pure-logic plain scripts (loaded before the Babel files, unit-tested under `test/`): `app/chat-grouping.js`, `app/modal-stack.js`, `app/shortcuts.js`, `app/fuzzy.js`, `app/palette-query.js`, `app/file-index.js`, `app/plan-stats.js`, `app/dock-layout.js`, `app/dock-state.js`, `app/undo-message.js`, `app/updater.js`.

When adding a file, insert it at the correct point — wrong order does not fail at build time; it causes runtime reference errors.

### UI shell: Activity Bar, Dock, palette, modals

- **Stage grid** — `app/dock-layout.js` (`DockLayout.resolveStageLayout` / `buildStageColumns`) decides which columns exist (`activity · files · session · split · dock`) and sets `grid-template-columns` inline on `.stage`. Below 900 px the file tree and dock auto-hide; below 1100 px the dock/split shrink. There are no `with-files` / `with-rail` CSS combinations any more.
- **Persistence** — `app/dock-state.js` stores `pidesk:dock-state` (`filesOpen`, `filesWidth`, `dockOpen`, `dockTab`, `dockWidth`) and migrates the legacy `pidesk:files-panel-*` keys. `use-dock-state.jsx` is the React glue. `tweaks.layout = "focus"` still hides the dock; any entry that opens the dock switches `focus` → `rail`.
- **Activity Bar / Dock** — `design/dock/activity-bar.jsx` is the entry point for files, plan, review, overview, history, models and settings (tooltips show the shortcut from `app/shortcuts.js`). `dock-panel.jsx` hosts the tabs (`overview` = ambient rail, `plan` = `design/plan/plan-dock-view.jsx`). The kanban modal (`plan/plan-kanban.jsx`) opens only from the Plan tab's "board" button. Plan statistics are shared via `app/plan-stats.js`.
- **File tree auto-refresh** — `design/use-file-tree-watch.jsx` funnels every source through one `RefreshGate` (`app/refresh-gate.js`: 400 ms cooldown that merges into a trailing run, paused while `document.hidden`): the OS watcher (`files://changed`, matched by `app/file-watch-match.js` on directory boundaries), window focus / visibility, and `refreshSignal` = `rt.seq.fsEpoch` from the bridge snapshot. `fsEpoch` bumps when a tool that may write files ends (`app/fs-activity.js` lists the read-only ones; unknown tools count) and on every `turn_end`, so the tree still updates when the OS reports nothing (sync folders, network drives). If `startFilesWatch` resolves `{ ok:false, error }` the panel toasts once and polls every 5 s; `{ ok:false, unavailable:true }` (no Tauri) stays silent. `FileTreePanel` is keyed by project path so expanded/rename state never leaks across projects.
- **Shortcuts** — all global shortcuts are in the `AppShortcuts.REGISTRY`; `use-global-shortcuts.jsx` dispatches them to handlers through a ref (no stale closures). `Ctrl+/` opens the cheat sheet.
- **Command palette** — `design/palette/command-palette.jsx`. Prefixes: `/` commands, `#` open + saved sessions, `@` project files (bounded BFS index via `app/file-index.js`, inserts `@path` into the composer), `?` shortcut list. Fuzzy matching in `app/fuzzy.js`, grouping/ranking in `app/palette-query.js`.
- **Modals** — everything uses `design/ui/modal.jsx` (portal, focus trap, `layer` base/nested). `app/modal-stack.js` makes Escape close only the topmost modal.
- **Tool grouping** — `app/chat-grouping.js` folds runs of ≥ 3 finished tool calls into `chat/tool-group.jsx` (Tweaks → `groupTools`).

### IIFE rule

Plain `<script>` tags share document top-level scope. Every plain script declaring top-level `const` / `function` / `class` **must** be wrapped in an IIFE and exported via `window.X`:

```js
(function () {
  const FOO = 42;
  window.FOO = FOO;
})();
```

Babel-transformed files (`type="text/babel"`) do not need wrapping.

### Design prototype vs `src/design/`

`src/design/` is the live, bridge-wired copy committed to the repo. Root-level `design/` is a read-only prototype reference excluded by `.gitignore`. **Do not** regenerate `src/design/` from `design/` — that overwrites bridge wiring.

### Platform notes

- **WebView2 version**: Uses `color-mix(in oklab, …)` — requires WebView2 ≥ 101 (Windows 11 default).
- **Frameless window**: `decorations: false` relies on DWM for corner rounding.
- **Strict CSP**: `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; …`. Asset protocol disabled; do not add CDN tags or use `convertFileSrc()` without revisiting CSP.

### Rust development

```bash
# Format
cd src-tauri && cargo fmt

# Lint (must stay clean)
cd src-tauri && cargo +nightly clippy --all-targets --all-features -- -W clippy::pedantic -W clippy::nursery -D warnings

# Tests
cd src-tauri && cargo test
```

Module-level `#![allow(clippy::needless_pass_by_value)]` in `lib.rs` is intentional — Tauri `#[command]` requires owned types.

### Frontend tests

```bash
npm ci            # once: installs the Tauri CLI and `linkedom` (devDependency)
npm run test:js   # node:test; CI runs the same after `npm ci`
```

`linkedom` provides `DOMParser` / a DOM for the ask-form parser and component tests (`test/helpers/dom.mjs`, `test/helpers/react-env.mjs`, which boots the vendored React + Babel in a linkedom document). linkedom quirks the helpers paper over: `select.value` has no setter (`env.choose`), attribute names are not lower-cased (`autoComplete`), and React needs `'oninput' in document` or it falls back to the IE9 change polyfill.
