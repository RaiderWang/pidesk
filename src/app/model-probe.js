/* ═════════════════════════════════════════════════════════════════════
   app/model-probe.js — pure helpers for "probe a provider's model list".

   The Rust command `probe_models` returns the raw body of `GET {baseUrl}/models`.
   This file turns that body into models.yml-shaped entries (OpenAI standard
   `{data:[{id}]}` plus the optional capability fields common gateways add),
   and holds the list/selection/merge rules of the probe dialog.

   Window.ModelProbe:
     parseResponse(text) → { ok:true, models } | { ok:false, error, models:[] }
       error is a code: "empty" | "not_json" | "unrecognized"
     classify(models, existingIds) → models with `exists`
     visibleModels(models, query) / addableIds(models)
     toConfigModel(m) → entry for models.yml (no UI-only fields)
     mergeById(existing, incoming) → existing + incoming whose id is new
     requestFor(provider) → { blocked, baseUrl, apiKey, api } (never throws)
   ═════════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const DEFAULT_CONTEXT = 200000;
  const DEFAULT_MAX_TOKENS = 8192;
  // Same set the model editor offers as thinking levels.
  const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];

  const CONTEXT_PATHS = [
    ["context_length"], ["context_window"], ["contextWindow"], ["max_context_length"],
    ["max_model_len"], ["max_input_tokens"], ["inputTokenLimit"], ["top_provider", "context_length"],
  ];
  const MAX_TOKENS_PATHS = [
    ["max_output_tokens"], ["max_completion_tokens"],
    ["top_provider", "max_completion_tokens"], ["outputTokenLimit"],
  ];
  const REASONING_FLAGS = [
    ["reasoning"], ["supports_reasoning"], ["thinking"],
    ["capabilities", "reasoning"], ["capabilities", "thinking"],
  ];
  const REASONING_PARAMS = ["reasoning", "reasoning_effort", "include_reasoning"];
  const EFFORT_PATHS = [
    ["reasoning_efforts"], ["supported_reasoning_efforts"], ["reasoning_effort_levels"],
    ["thinking_levels"], ["capabilities", "reasoning_efforts"],
  ];
  const VISION_FLAGS = [["capabilities", "vision"], ["supports_vision"], ["vision"]];

  function at(obj, path) {
    let cur = obj;
    for (const key of path) {
      if (cur === null || typeof cur !== "object") return undefined;
      cur = cur[key];
    }
    return cur;
  }

  /** First finite positive integer found at one of `paths` (booleans/strings/0/NaN never count). */
  function firstPositiveInt(obj, paths) {
    for (const path of paths) {
      const v = at(obj, path);
      if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
    }
    return undefined;
  }

  const nonEmptyString = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");

  function efforts(raw) {
    for (const path of EFFORT_PATHS) {
      const v = at(raw, path);
      if (!Array.isArray(v)) continue;
      const out = [];
      for (const item of v) {
        const lvl = typeof item === "string" ? item.trim().toLowerCase() : "";
        if (EFFORTS.includes(lvl) && !out.includes(lvl)) out.push(lvl);
      }
      if (out.length > 0) return out;
    }
    return [];
  }

  function supportsReasoning(raw, levels) {
    if (levels.length > 0) return true;
    if (REASONING_FLAGS.some((p) => at(raw, p) === true)) return true;
    const params = raw.supported_parameters;
    return Array.isArray(params) && params.some((p) => REASONING_PARAMS.includes(p));
  }

  const mentionsImage = (v) =>
    Array.isArray(v) && v.some((x) => typeof x === "string" && x.toLowerCase() === "image");

  function supportsVision(raw) {
    if (VISION_FLAGS.some((p) => at(raw, p) === true)) return true;
    const modalities = raw.modalities;
    if (
      mentionsImage(at(raw, ["architecture", "input_modalities"])) ||
      mentionsImage(raw.input_modalities) ||
      mentionsImage(modalities) ||
      mentionsImage(modalities?.input)
    ) return true;
    // Legacy OpenRouter shape: "text+image->text" (only the input side counts).
    const legacy = at(raw, ["architecture", "modality"]);
    return typeof legacy === "string" && /\bimage\b/i.test(legacy.split("->")[0]);
  }

  /** One list entry (string or object) → models.yml-shaped model, or null when unusable. */
  function toModel(entry) {
    const raw = typeof entry === "string" ? { id: entry } : entry;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const id = nonEmptyString(raw.id);
    if (!id) return null;

    const contextWindow = firstPositiveInt(raw, CONTEXT_PATHS) ?? DEFAULT_CONTEXT;
    const maxTokens = Math.min(firstPositiveInt(raw, MAX_TOKENS_PATHS) ?? DEFAULT_MAX_TOKENS, contextWindow);
    const levels = efforts(raw);
    const model = {
      id,
      name: nonEmptyString(raw.name) || nonEmptyString(raw.display_name) || id,
      contextWindow,
      maxTokens,
      reasoning: supportsReasoning(raw, levels),
      input: supportsVision(raw) ? ["text", "image"] : ["text"],
    };
    if (model.reasoning && levels.length > 0) model.thinking = { mode: "effort", efforts: levels };
    return model;
  }

  function parseResponse(text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "empty", models: [] };
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, error: "not_json", models: [] };
    }
    const list = [json, json?.data, json?.models].find(Array.isArray);
    if (!list) return { ok: false, error: "unrecognized", models: [] };

    const seen = new Set();
    const models = [];
    for (const entry of list) {
      const model = toModel(entry);
      if (!model || seen.has(model.id)) continue;
      seen.add(model.id);
      models.push(model);
    }
    // A non-empty list without a single usable id is not a model list.
    if (models.length === 0 && list.length > 0) return { ok: false, error: "unrecognized", models: [] };
    return { ok: true, models };
  }

  function classify(models, existingIds) {
    const existing = existingIds instanceof Set ? existingIds : new Set(existingIds || []);
    return (models || []).map((m) => ({ ...m, exists: existing.has(m.id) }));
  }

  /** Models matching the search box (id or name, case-insensitive). */
  function visibleModels(models, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
  }

  const addableIds = (models) => models.filter((m) => !m.exists).map((m) => m.id);

  function toConfigModel(m) {
    const out = {
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      reasoning: m.reasoning,
      input: [...m.input],
    };
    if (m.thinking) out.thinking = { mode: m.thinking.mode, efforts: [...m.thinking.efforts] };
    return out;
  }

  function mergeById(existing, incoming) {
    const base = Array.isArray(existing) ? existing : [];
    const ids = new Set(base.map((m) => m?.id));
    const added = [];
    for (const m of incoming || []) {
      if (ids.has(m.id)) continue;
      ids.add(m.id);
      added.push(m);
    }
    return [...base, ...added];
  }

  const str = (v) => (typeof v === "string" ? v.trim() : "");

  /**
   * Probe request parameters of a models.yml provider, plus why it cannot be
   * probed (`blocked`): "gemini" (unsupported protocol) | "noUrl" |
   * "commandKey" (`!cmd` keys are never executed) | null. Runs while the
   * provider cards render, so every field may be missing or not a string
   * (hand-edited YAML: `apiKey: 123`, `baseUrl: null`). The key is only used
   * in API-key auth mode, never a stale value left over from oauth / none.
   */
  function requestFor(provider) {
    const p = provider !== null && typeof provider === "object" ? provider : {};
    const api = str(p.api) || "openai-completions";
    const baseUrl = str(p.baseUrl);
    const auth = str(p.auth);
    const apiKey = auth === "oauth" || auth === "none" ? "" : str(p.apiKey);
    let blocked = null;
    if (api === "gemini") blocked = "gemini";
    else if (!baseUrl) blocked = "noUrl";
    else if (apiKey.startsWith("!")) blocked = "commandKey";
    return { blocked, baseUrl, apiKey, api };
  }

  window.ModelProbe = {
    DEFAULT_CONTEXT,
    DEFAULT_MAX_TOKENS,
    requestFor,
    parseResponse,
    classify,
    visibleModels,
    addableIds,
    toConfigModel,
    mergeById,
  };
})();
