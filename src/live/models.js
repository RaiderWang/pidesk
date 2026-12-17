/* live/models.js — model list, current model and thinking level for the active tab.

   Owns: the set_model origin queue handling, saved-preference restore, syncing
   the current model against the merged list, the initial fetch, the models.yml
   diagnosis runner, the model/thinking RPC *response* handlers (merged into the
   dispatch tables of live/response-handlers.js) and the OMP_BRIDGE model API.
   Registers window._Live.Models; all collaborators are injected into create(). */
(function () {
  "use strict";
  window._Live = window._Live || {};

  // ── Pure helpers (exported for tests) ──────────────────────────────────────
  /** True when the active model can reason / the list offers more than "off". */
  function hasReasoning(state) {
    return Boolean(
      state.model?.reasoning ||
      state.model?.thinking ||
      (Array.isArray(state.availableThinkingLevels) && state.availableThinkingLevels.length > 1)
    );
  }

  /**
   * Levels a client-side cycle walks through: what omp reported, else the model's
   * configured efforts (after "off"), else the generic ladder. Never "auto".
   */
  function resolveValidLevels(state) {
    if (Array.isArray(state.availableThinkingLevels) && state.availableThinkingLevels.length > 1) {
      return state.availableThinkingLevels;
    }
    const efforts = state.model?.thinking?.efforts;
    if (Array.isArray(efforts) && efforts.length > 0) return ["off", ...efforts];
    return ["off", "low", "medium", "high"];
  }

  // Same id under another provider is a different model; a model without a
  // provider matches by id alone.
  function findListedModel(state) {
    if (!state.model || !Array.isArray(state.models)) return undefined;
    return state.models.find(m => m.id === state.model.id && (!state.model.provider || m.provider === state.model.provider))
      || state.models.find(m => m.id === state.model.id);
  }

  /**
   * @param {object}   ctx
   * @param {object}   ctx.state
   * @param {object}   ctx.rt
   * @param {Function} ctx.notify
   * @param {Function} ctx.send               send a command to the active omp
   * @param {Map}      ctx.sessionRegistry
   * @param {Array}    ctx.pendingSetModel    origins ("restore" | "user") of in-flight set_model, oldest first
   * @param {object}   ctx.prefs              live/prefs.js ({ loadPrefs, savePrefs, clearModelPrefs })
   * @param {object}   ctx.customModels       live/custom-models.js ({ loadFromConfig, mergeModels, buildModelEntry })
   */
  function create({ state, rt, notify, send, sessionRegistry, pendingSetModel, prefs, customModels }) {
    const { loadPrefs, savePrefs, clearModelPrefs } = prefs;
    const { buildModelEntry, mergeModels } = customModels;

    // Reads models.yml; `current` follows whatever model is active once the read lands.
    const loadCustomModelsFromConfig = () => customModels.loadFromConfig(
      id => state.rpcState?.model?.id === id || state.model?.id === id,
    );

    // ── Sending ────────────────────────────────────────────────────────────────
    // Origin of each in-flight set_model: omp answers commands in order, so each
    // response shifts one entry. A failed "restore" is silent and self-heals; a
    // failed "user" shows a notice.
    function sendSetModel(provider, modelId, origin) {
      pendingSetModel.push(origin);
      send({ type: "set_model", provider, modelId });
    }

    // Push the current thinking level to the active model (or force "off" for
    // an explicitly non-reasoning one). Shared by set_model success and the
    // rollback after a failed preference restore.
    function pushThinkingLevel() {
      if (!state.thinkingLevel || state.thinkingLevel === "off") return;
      if (state.model?.reasoning === false) {
        state.thinkingLevel = "off";
        savePrefs({ thinkingLevel: "off" });
      } else {
        send({ type: "set_thinking_level", level: state.thinkingLevel });
      }
    }

    // ── Thinking levels ────────────────────────────────────────────────────────
    // Sources and their authority are decided by app/thinking-level.js
    // (`pickAvailable`); only an authoritative list may clamp the user's level.
    const TL = window.ThinkingLevel;

    // models.yml efforts the user spelled out (marked by custom-models.js), else none.
    const customEffortsOf = m => (m?.customEfforts === true ? m.thinking?.efforts : null);

    /** Publish `pick` as the level list; clamp + persist the current level only when authoritative. */
    function adoptLevels(pick, defaultLevel) {
      state.availableThinkingLevels = pick.levels;
      rt.session.thinkingLevelsAuthoritative = pick.authoritative;
      const cur = state.thinkingLevel;
      if (!pick.authoritative || !cur || cur === "off" || pick.levels.includes(cur)) return;
      const fallback = pick.levels.length > 1
        ? (pick.levels.includes(defaultLevel) ? defaultLevel : pick.levels[1])
        : "off";
      state.thinkingLevel = fallback;
      savePrefs({ thinkingLevel: fallback });
      if (fallback !== "off") send({ type: "set_thinking_level", level: fallback });
    }

    /**
     * Adopt the levels omp reported (`get_state.thinkingLevels` or
     * `get_available_thinking_levels`). Independent of the models list, which is
     * still empty on the first get_state. `[]` means "no effort to pick" (non-reasoning).
     * @returns {boolean} whether the report was usable
     */
    function applyReportedThinkingLevels(raw) {
      // While a set_model is in flight a report may describe the model being replaced (the
      // startup requests are answered after restorePrefs queued the saved model). The
      // set_model response refetches the levels for the new model, so ignore it here.
      if (pendingSetModel.length > 0) return false;
      if (!Array.isArray(raw)) return false;
      const levels = raw.length === 0 ? ["off"] : TL.normalizeLevels(raw);
      if (!levels) return false;
      rt.session.reportedThinkingLevels = levels;
      const m = findListedModel(state) ?? state.model;
      adoptLevels(TL.pickAvailable({
        reported: levels, customEfforts: customEffortsOf(m),
        reasoning: m?.reasoning, modelEfforts: m?.thinking?.efforts,
      }), m?.thinking?.defaultLevel);
      return true;
    }

    // The reported list belongs to one model; forget it when the model changes.
    function clearReportedThinkingLevels() {
      rt.session.reportedThinkingLevels = null;
      rt.session.thinkingLevelsAuthoritative = false;
    }

    // On the first get_state of a fresh session push the user's saved model +
    // thinking level so the new omp process matches their previous choice.
    function restorePrefs() {
      const saved = loadPrefs();
      if (!saved || typeof saved !== "object") return;

      if (saved.thinkingLevel) {
        state.thinkingLevel = saved.thinkingLevel;
      }

      // Model — only override when saved preference differs from omp's default.
      // When switching models, do not push set_thinking_level to the old model first:
      // if omp's default model is non-reasoning (e.g. auto/best-free), pushing a thinking
      // level will cause omp to clamp/reset it to undefined. Instead, switch model first;
      // the set_model response handler re-pushes state.thinkingLevel to the new model.
      // Same id under another provider is a different model; a model without a
      // reported provider is compared by id only (no needless set_model).
      const sameModel = state.model?.id === saved.modelId
        && (!state.model?.provider || state.model.provider === saved.modelProvider);
      const willChangeModel = Boolean(saved.modelId && saved.modelProvider && !sameModel);
      if (willChangeModel) {
        // No pre-check against state.models: it may still hold only the models.yml
        // entries here (built-in/OAuth models arrive later). A stale model fails
        // the set_model and is healed in the set_model failure handler.
        sendSetModel(saved.modelProvider, saved.modelId, "restore");
        // The levels reported so far belong to omp's default model, not to the one being
        // restored: they must not clamp the saved level (set_model success refetches them).
        clearReportedThinkingLevels();
        // Optimistic local update to prevent the UI flashing omp's default model.
        state.model = buildModelEntry({
          id: saved.modelId,
          name: saved.modelName,
          provider: saved.modelProvider,
        });
        if (state.models.length > 0) {
          state.models = state.models.map(m => ({
            ...m, current: m.id === saved.modelId && (!m.provider || m.provider === saved.modelProvider),
          }));
        }
      } else if (saved.thinkingLevel) {
        // Model unchanged — push thinking level directly to current model.
        send({ type: "set_thinking_level", level: saved.thinkingLevel });
      }
    }

    // Copy the listed model's capabilities onto the active model and keep the
    // available thinking levels / current level consistent with them.
    function syncCurrentModel() {
      if (!state.model || !Array.isArray(state.models) || state.models.length === 0) return;
      const match = findListedModel(state);
      if (!match) return;

      const prevReasoning = Boolean(state.model.reasoning || state.model.thinking);
      const matchReasons = Boolean(match.reasoning || match.thinking);

      state.model = {
        ...state.model,
        name:          match.name || state.model.name,
        provider:      match.provider || state.model.provider,
        reasoning:     match.reasoning,
        thinking:      match.thinking,
        input:         match.input || state.model.input,
        contextWindow: match.contextWindow || state.model.contextWindow,
        maxTokens:     match.maxTokens || state.model.maxTokens,
        customEfforts: match.customEfforts,
      };

      if (!matchReasons) {
        state.availableThinkingLevels = ["off"];
        rt.session.thinkingLevelsAuthoritative = true;
        if (state.thinkingLevel && state.thinkingLevel !== "off") {
          state.thinkingLevel = "off";
          savePrefs({ thinkingLevel: "off" });
          send({ type: "set_thinking_level", level: "off" });
        }
      } else {
        // A list omp already reported for this model is never replaced by the fallback ladder.
        const pick = TL.pickAvailable({
          reported: rt.session.reportedThinkingLevels, customEfforts: customEffortsOf(match),
          reasoning: true, modelEfforts: match.thinking?.efforts,
        });
        adoptLevels(pick, match.thinking?.defaultLevel);

        if (!prevReasoning && (state.thinkingLevel === "off" || !state.thinkingLevel)) {
          // The model's own default only counts when the list actually offers it.
          const modelDefault = match.thinking?.defaultLevel;
          const defaultLevel = pick.levels.includes(modelDefault)
            ? modelDefault
            : pick.levels.find(l => l !== "off") || "off";
          state.thinkingLevel = defaultLevel;
          savePrefs({ thinkingLevel: defaultLevel });
          if (defaultLevel !== "off") {
            send({ type: "set_thinking_level", level: defaultLevel });
          }
        }
      }
    }

    // ── models.yml diagnosis ───────────────────────────────────────────────────
    // omp silently drops every custom provider when models.yml fails its schema
    // validation, while PiDesk still lists those models from the file. When
    // custom models are missing from omp's list, ask `omp models` why (it prints
    // the validation error; RPC mode does not) and surface it.
    // The runner de-duplicates per missing-set and drops results superseded by a
    // newer request or by `invalidate()` (models.yml saved while a run was in flight).
    let configCheckRunner = null;
    function modelsConfigRunner() {
      if (!configCheckRunner) {
        configCheckRunner = window.ModelsConfigCheck.createRunner(
          () => window.__TAURI__.core.invoke("check_models_config"),
          (msg) => {
            if (state.modelsConfigWarning === msg) return;
            state.modelsConfigWarning = msg;
            notify();
          },
        );
      }
      return configCheckRunner;
    }
    function checkModelsConfig(rpcModels, customData) {
      const check = window.ModelsConfigCheck;
      if (!window.__TAURI__ || !check?.createRunner) return;
      const key = check.missingKey(check.missingCustomModels(rpcModels, customData?.customModels));
      modelsConfigRunner().request(key);
    }

    // ── Initial fetch ──────────────────────────────────────────────────────────
    function initFetch() {
      send({ type: "get_state" });
      send({ type: "get_messages" });
      send({ type: "get_available_models" });
      send({ type: "get_available_thinking_levels" });
      loadCustomModelsFromConfig().then(customData => {
        if (customData.customModels.length > 0) {
          state.models = mergeModels(state.models, customData);
          syncCurrentModel();
          notify();
        }
      }).catch(() => {});
    }

    // True when the session's omp is gone and nothing is about to bring it
    // back. A grace-period start in progress must not be pre-empted by an
    // explicit start_session (the backend treats that as cancelling it).
    async function needsRestart(id) {
      if (!window.__TAURI__ || !id || rt.conn.agentStarting) return false;
      const { invoke } = window.__TAURI__.core;
      // `starting` first (same order as session-switch.js `readStatus`): it is
      // flipped off last, so a start finishing between the two reads shows up
      // as running instead of "neither" — which would kill the fresh process.
      const starting = await invoke("is_session_starting", { sessionId: id }).catch(() => false);
      if (starting) return false;
      const running = await invoke("is_session_running", { sessionId: id }).catch(() => false);
      return !running;
    }

    // ── RPC response handlers (composed by live/response-handlers.js) ─────────
    // `always`: run for success and failure; return true when fully handled.
    // `success`: (data, resp) — only reached after the generic failure early-return.
    function onSetModelFailure(resp) {
      if (resp.success) return false; // success continues to the `success` table
      console.warn("[live] set_model failed:", resp.error);
      if (pendingSetModel.shift() === "restore") {
        // Saved model no longer exists (e.g. renamed in models.yml): forget it,
        // fall back to what omp is actually running, no notice — not a user action.
        clearModelPrefs();
        const rpcModel = state.rpcState?.model;
        state.model = rpcModel ? buildModelEntry(rpcModel) : null;
        if (rpcModel) {
          // Back on omp's own model: take its levels again (the restore attempt cleared them).
          if (!applyReportedThinkingLevels(state.rpcState?.thinkingLevels)) {
            send({ type: "get_available_thinking_levels" });
          }
          syncCurrentModel();
          state.models = state.models.map(m => ({ ...m, current: m.id === rpcModel.id }));
        }
        pushThinkingLevel();
        notify();
        return true;
      }
      const errMsg = resp.error || "Failed to switch model";
      const failText = window.t
        ? window.t("agent.modelSwitchFailed", { error: errMsg })
        : `⚠️ **Model Switch Failed:** ${errMsg}`;
      state.messages = [...state.messages, window.NoticeBubble.make(failText, window.timeNow())];
      notify();
      return true;
    }

    function onGetAvailableModels(data) {
      const rpcModels = (data.models ?? []).map(m => ({
        ...buildModelEntry(m),
        current:  state.rpcState?.model?.id === m.id || state.model?.id === m.id,
      }));
      loadCustomModelsFromConfig().then(customData => {
        state.models = mergeModels(rpcModels, customData);
        syncCurrentModel();
        notify();
        console.log(`[live] models loaded (${state.models.length} total) for session '${rt.conn.activeSessionId}'`);
        checkModelsConfig(rpcModels, customData);
      }).catch(() => {
        state.models = rpcModels;
        syncCurrentModel();
        notify();
      });
    }

    function onGetAvailableThinkingLevels(data) {
      if (!Array.isArray(data?.levels)) return;
      applyReportedThinkingLevels(data.levels);
      notify();
    }

    function onSetModelSuccess(data) {
      pendingSetModel.shift();
      if (!data) return;
      clearReportedThinkingLevels(); // refetched below
      state.model  = buildModelEntry(data);
      state.models = state.models.map(m => ({ ...m, current: m.id === data.id }));
      savePrefs({ modelId: data.id, modelProvider: data.provider, modelName: data.name });
      syncCurrentModel();
      pushThinkingLevel();
      send({ type: "get_available_thinking_levels" });
      send({ type: "get_state" });
      notify();
    }

    function onCycleModel(data) {
      if (!data?.model) return;
      clearReportedThinkingLevels(); // refetched below
      state.model  = buildModelEntry(data.model);
      if (data.thinkingLevel != null) state.thinkingLevel = data.thinkingLevel;
      state.models = state.models.map(m => ({ ...m, current: m.id === data.model.id }));
      savePrefs({ modelId: data.model.id, modelProvider: data.model.provider, modelName: data.model.name });
      if (data.thinkingLevel != null) savePrefs({ thinkingLevel: data.thinkingLevel });
      send({ type: "get_available_thinking_levels" });
      notify();
    }

    // PiDesk no longer *sends* cycle_thinking_level (omp ≤ 18.x returns null, so it
    // cycles client-side — see cycleThinking). The response is still honoured, e.g. a
    // stale/other-origin reply: a valid level is adopted, anything else is clamped.
    function onCycleThinkingLevel(data) {
      if (!hasReasoning(state)) {
        state.thinkingLevel = "off";
      } else {
        const validLevels = resolveValidLevels(state);
        if (data?.level != null && validLevels.includes(data.level)) {
          state.thinkingLevel = data.level;
        } else {
          const idx = validLevels.indexOf(state.thinkingLevel);
          const next = validLevels[(idx + 1) % validLevels.length];
          state.thinkingLevel = next;
          send({ type: "set_thinking_level", level: next });
        }
      }
      savePrefs({ thinkingLevel: state.thinkingLevel });
      notify();
    }

    // ── OMP_BRIDGE model API ───────────────────────────────────────────────────
    async function setModel(model) {
      if (await needsRestart(rt.conn.activeSessionId)) {
        const entry = sessionRegistry.get(rt.conn.activeSessionId);
        const cwd = entry?.path ?? "";
        await window.__TAURI__.core
          .invoke("start_session", { sessionId: rt.conn.activeSessionId, cwd })
          .catch(() => {});
      }
      state.agentError = null;
      sendSetModel(model.provider, model.id, "user");
    }

    function cycleModel() { send({ type: "cycle_model" }); }

    function cycleThinking() {
      if (!hasReasoning(state)) {
        state.thinkingLevel = "off";
      } else {
        const levels = resolveValidLevels(state);
        const idx = levels.indexOf(state.thinkingLevel);
        const next = levels[(idx + 1) % levels.length];
        state.thinkingLevel = next;
        savePrefs({ thinkingLevel: next });
        send({ type: "set_thinking_level", level: next });
      }
      notify();
    }

    /** Hide the models.yml warning banner until the missing-model set changes. */
    function dismissModelsConfigWarning() {
      state.modelsConfigWarning = null;
      notify();
    }

    async function refreshModels() {
      configCheckRunner?.invalidate(); // models.yml changed: drop in-flight result, diagnose again
      if (await needsRestart(rt.conn.activeSessionId)) {
        const entry = sessionRegistry.get(rt.conn.activeSessionId);
        const cwd = entry?.path ?? "";
        console.log(`[live] session '${rt.conn.activeSessionId}' is not running; restarting with new models config`);
        try {
          await window.__TAURI__.core.invoke("start_session", {
            sessionId: rt.conn.activeSessionId,
            cwd,
          });
          state.agentError = null;
          const notice = window.t
            ? window.t("agent.restartedAfterModelConfig")
            : "Restarted session with new model configuration.";
          state.messages = [...state.messages, window.NoticeBubble.make(`✨ **${notice}**`, window.timeNow())];
        } catch (e) {
          console.warn("[live] failed to restart session:", e);
          state.agentError = (e && typeof e === "string") ? e : (e?.message || String(e));
        }
      }
      const customData = await loadCustomModelsFromConfig();
      // A model renamed/deleted in models.yml must not be re-pushed to the next
      // session. Judged on models.yml itself: the running omp still lists it.
      if (window.ModelPrefs?.isStaleCustomModel(loadPrefs(), customData)) {
        clearModelPrefs();
      }
      if (customData.customModels.length > 0 || customData.customProviders.size > 0) {
        state.models = mergeModels(state.models, customData);
      }
      syncCurrentModel();
      notify();
      // While omp is still starting the post-start init fetch covers this.
      if (!rt.conn.agentStarting) initFetch();
    }

    return {
      restorePrefs, syncCurrentModel, initFetch, sendSetModel, pushThinkingLevel,
      applyReportedThinkingLevels, clearReportedThinkingLevels,
      responseHandlers: {
        always: { set_model: onSetModelFailure },
        success: {
          get_available_models:          onGetAvailableModels,
          get_available_thinking_levels: onGetAvailableThinkingLevels,
          set_model:                     onSetModelSuccess,
          cycle_model:                   onCycleModel,
          cycle_thinking_level:          onCycleThinkingLevel,
        },
      },
      api: {
        setModel, cycleModel, cycleThinking, dismissModelsConfigWarning, refreshModels,
        getAvailableThinkingLevels() { return state.availableThinkingLevels; },
      },
    };
  }

  window._Live.Models = { create, hasReasoning, resolveValidLevels };
})();
