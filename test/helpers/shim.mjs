/**
 * test/helpers/shim.mjs
 *
 * Browser environment shim for running IIFE source scripts in the Node.js
 * built-in test runner.  Sets globalThis.window = globalThis, stubs
 * localStorage / CustomEvent / event bus, loads source scripts in the same
 * dependency order as src/index.html, then re-exports every function placed
 * on window by those scripts.
 *
 * The shim itself needs no npm dependencies. Tests that parse HTML (ask-form-*)
 * import test/helpers/dom.mjs, which uses the `linkedom` devDependency (`npm ci` first).
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '../../src');

// ── Global shims — must run before any source script is loaded ─────────────

// Make `window` available as a bare global (mirrors the browser environment).
globalThis.window = globalThis;

// In-memory localStorage shim (i18n.js reads saved locale at init time).
const _store = new Map();
globalThis.localStorage = {
  getItem:    (k)    => (_store.has(k) ? _store.get(k) : null),
  setItem:    (k, v) => { _store.set(k, String(v)); },
  removeItem: (k)    => { _store.delete(k); },
  clear:      ()     => { _store.clear(); },
};

// CustomEvent shim (i18n.js dispatches "i18nchange" on locale switch).
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init = {}) {
    this.type   = type;
    this.detail = init.detail ?? null;
  }
};

// Minimal event bus (window.addEventListener / dispatchEvent).
const _bus = new Map();
globalThis.addEventListener    = (t, fn) => {
  if (!_bus.has(t)) _bus.set(t, []);
  _bus.get(t).push(fn);
};
globalThis.removeEventListener = (t, fn) => {
  if (_bus.has(t)) _bus.set(t, _bus.get(t).filter(f => f !== fn));
};
globalThis.dispatchEvent       = (ev) => {
  for (const h of (_bus.get(ev.type) ?? [])) h(ev);
  return true;
};

// ── Script loader ──────────────────────────────────────────────────────────
// Reads a source file and evaluates it via new Function so it runs in the
// global scope.  Inside the IIFE, bare references like `window`, `localStorage`
// resolve to globalThis.* which we've already set up above.

function loadScript(rel) {
  const code = readFileSync(join(SRC, rel), 'utf-8');
  // eslint-disable-next-line no-new-func
  new Function(code)();
}

// ── Load scripts — same dependency order as src/index.html ────────────────
// model-names must precede adapter (window.MODEL_NAMES dependency).
loadScript('model-names.js');
loadScript('adapter.js');
loadScript('design/yaml-util.js');
loadScript('design/models-schema-check.js');
loadScript('i18n.js');
loadScript('app/chat-grouping.js');
loadScript('app/notice-bubble.js');
loadScript('app/empty-bubble.js');
loadScript('app/tool-target.js');
loadScript('app/ask-form-spans.js');
loadScript('app/ask-form-fields.js');
loadScript('app/ask-form-parse.js');
loadScript('app/ask-form-cards.js');
loadScript('app/ask-form-answer.js');
loadScript('app/ask-model.js');
loadScript('app/ask-answer.js');
loadScript('app/ask-result-mask.js');
loadScript('app/welcome-state.js');
loadScript('app/modal-stack.js');
loadScript('design/tweaks/shortcut-util.js');
loadScript('app/shortcuts.js');
loadScript('app/fuzzy.js');
loadScript('app/palette-query.js');
loadScript('app/model-groups.js');
loadScript('app/file-index.js');
loadScript('app/file-watch-match.js');
loadScript('app/refresh-gate.js');
loadScript('app/fs-activity.js');
loadScript('app/plan-stats.js');
loadScript('app/dock-layout.js');
loadScript('app/dock-state.js');
loadScript('app/undo-message.js');
loadScript('app/session-title.js');
loadScript('app/stick-scroll.js');
loadScript('app/model-prefs.js');
loadScript('app/oauth-providers.js');
loadScript('app/thinking-level.js');
loadScript('app/compaction-events.js');
loadScript('app/session-restart.js');
loadScript('app/models-config-check.js');
loadScript('app/model-probe.js');
loadScript('app/updater.js');
loadScript('app/appearance.js');
loadScript('app/lan-error-hint.js');
loadScript('app/agent-exit.js');

// ── Re-export everything placed on window by the source scripts ────────────

// adapter.js exports (via Object.assign(window, {...}))
export const {
  normalizeToolName,
  normalizeTodoPhases,
  todoStatusToDesign,
  phaseStyle,
  derivePlanPhase,
  buildKanban,
  buildPlanMeta,
  formatTokens,
  buildCtx,
  formatModelId,
  buildActivityFromLog,
  buildToolStartCard,
  finalizeToolCard,
  updateToolCard,
  adaptAgentMessages,
  extractThought,
  timeNow,
} = globalThis;

// yaml-util.js exports a namespace object (window.YamlUtil)
export const { parseModelsYaml, dumpModelsYaml, validateModelsYaml } = globalThis.YamlUtil;

// design/models-schema-check.js, app/models-config-check.js namespace objects
export const ModelsSchemaCheck = globalThis.ModelsSchemaCheck;
export const ModelsConfigCheck = globalThis.ModelsConfigCheck;

// app/model-probe.js and design/yaml-util.js namespace objects
export const ModelProbe = globalThis.ModelProbe;
export const LanErrorHint = globalThis.LanErrorHint;
export const YamlUtil = globalThis.YamlUtil;

// i18n.js exports window.I18N and window.t
export const { t, getLocale, setLocale } = globalThis.I18N;

// app/chat-grouping.js exports a namespace object (window.ChatGrouping)
export const ChatGrouping = globalThis.ChatGrouping;

// app/empty-bubble.js namespace object (window.EmptyBubble)
export const EmptyBubble = globalThis.EmptyBubble;

// app/tool-target.js namespace object (window.ToolTarget)
export const ToolTarget = globalThis.ToolTarget;

// app/welcome-state.js namespace object (window.WelcomeState)
export const WelcomeState = globalThis.WelcomeState;

// app/modal-stack.js exports a namespace object (window.ModalStack)
export const ModalStack = globalThis.ModalStack;

// app/shortcuts.js, fuzzy.js, palette-query.js, file-index.js namespace objects
export const AppShortcuts = globalThis.AppShortcuts;
export const Fuzzy = globalThis.Fuzzy;
export const PaletteQuery = globalThis.PaletteQuery;
export const FileIndex = globalThis.FileIndex;
export const FileWatchMatch = globalThis.FileWatchMatch;
export const RefreshGate = globalThis.RefreshGate;
export const FsActivity = globalThis.FsActivity;

// app/model-groups.js namespace object (window.ModelGroups)
export const ModelGroups = globalThis.ModelGroups;

// app/plan-stats.js namespace object (window.PlanStats)
export const PlanStats = globalThis.PlanStats;

// app/dock-layout.js, dock-state.js namespace objects
export const DockLayout = globalThis.DockLayout;
export const DockState = globalThis.DockState;

// app/updater.js namespace object (window.Updater)
export const Updater = globalThis.Updater;

// app/undo-message.js, session-title.js exports
export const UndoMessage = globalThis.UndoMessage;
export const SessionTitle = globalThis.SessionTitle;

// app/stick-scroll.js namespace object (window.StickScroll)
export const StickScroll = globalThis.StickScroll;

// app/oauth-providers.js, compaction-events.js namespace objects
export const OAuthProviders = globalThis.OAuthProviders;
// app/thinking-level.js namespace object (window.ThinkingLevel)
export const ThinkingLevel = globalThis.ThinkingLevel;
export const CompactionEvents = globalThis.CompactionEvents;

// app/appearance.js exports
export const {
  THEME_ACCENTS,
  getThemeAccents,
  normalizeThemeAccent,
  applyAppearance,
  loadTweaksFromStorage,
} = globalThis;
