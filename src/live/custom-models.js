/* live/custom-models.js — pure model-list helpers: build a UI model entry from
   an RPC model, read custom models from models.yml, merge them into omp's list. */
(function () {
  "use strict";

  function buildModelEntry(m) {
    return {
      id:       m.id,
      name:     m.name ?? window.MODEL_NAMES?.[m.id] ?? window.formatModelId(m.id),
      provider: m.provider,
      note:     m.provider,
      latency:  0,
      current:  true,
      input:    m.input,
      reasoning: m.reasoning,
      thinking:  m.thinking,
    };
  }

  /**
   * Custom models declared in models.yml. `isCurrent(id)` is evaluated after the
   * file read (not at call time) so a model switch that lands while the read is
   * in flight is still reflected in `current`.
   */
  async function loadFromConfig(isCurrent = () => false) {
    if (!window.__TAURI__) return { customModels: [], customProviders: new Set() };
    try {
      const res = await window.__TAURI__.core.invoke("read_models_config");
      if (!res?.content || !window.YamlUtil?.parseModelsYaml) {
        return { customModels: [], customProviders: new Set() };
      }
      const parsed = window.YamlUtil.parseModelsYaml(res.content);
      const customModels = [];
      const providers = parsed?.providers || {};
      const customProviders = new Set(Object.keys(providers));

      for (const [providerName, pConfig] of Object.entries(providers)) {
        if (!pConfig || !Array.isArray(pConfig.models)) continue;
        for (const m of pConfig.models) {
          if (!m || !m.id) continue;
          customModels.push({
            id:            m.id,
            name:          m.name || m.id,
            provider:      providerName,
            note:          providerName,
            latency:       0,
            current:       isCurrent(m.id),
            contextWindow: m.contextWindow,
            maxTokens:     m.maxTokens,
            reasoning:     !!m.reasoning,
            thinking:      m.thinking,
            // models.yml spells out the efforts: that list is the user's explicit choice and
            // outranks what omp reports (built-in models also carry `thinking.efforts`).
            customEfforts: Array.isArray(m.thinking?.efforts) && m.thinking.efforts.length > 0,
            input:         m.input ?? (m.images ? ["text", "image"] : ["text"]),
          });
        }
      }
      return { customModels, customProviders };
    } catch (e) {
      console.warn("[live] Failed to read models.yml for custom models:", e);
      return { customModels: [], customProviders: new Set() };
    }
  }

  function mergeModels(baseList, { customModels } = {}) {
    const modelKey = m => `${m.provider || ""}/${m.id || ""}`;
    const customMap = new Map((customModels || []).map(m => [modelKey(m), m]));

    // Same id under another provider is a different model: match on provider + id only.
    const merged = (baseList || []).map(m => {
      const key = modelKey(m);
      const custom = customMap.get(key);
      if (!custom) return m;
      customMap.delete(key);
      return { ...m, ...custom };
    });
    return [...merged, ...customMap.values()];
  }

  window._Live = window._Live || {};
  window._Live.CustomModels = { buildModelEntry, loadFromConfig, mergeModels };
})();
