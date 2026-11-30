/* ═════════════════════════════════════════════════════════════════════
   model-probe-modal.jsx — "Discover models" dialog, opened from a provider
   card in Manage Models.

   Fetches GET {baseUrl}/models through the Rust backend, lists what the
   gateway reports and lets the user add all or some of it. Models the
   provider already has are listed but disabled. Pure rules live in
   app/model-probe.js (window.ModelProbe).

   Props: baseUrl, apiKey, api   request parameters (snapshot at open)
          existingIds            ids already in the provider
          onAdd(models)          models.yml-shaped entries to add to the provider
          onClose
   ═════════════════════════════════════════════════════════════════════ */

function ProbeModelRow({ model, checked, onToggle }) {
  const { Icon } = window;
  const chip = { fontSize: 10, padding: "1px 5px" };
  const thinking = model.thinking?.efforts;
  return (
    <label style={{
      display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", borderRadius: 8,
      border: "1px solid var(--line)", background: "var(--bg-card)",
      cursor: model.exists ? "default" : "pointer", opacity: model.exists ? 0.55 : 1,
    }}>
      <input type="checkbox" checked={model.exists || checked} disabled={model.exists}
        onChange={() => onToggle(model.id)} />
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
        <span style={{ fontWeight: 600, fontSize: "var(--d-text-xs)", color: "var(--fg)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          title={model.name}>{model.name}</span>
        {model.name !== model.id && (
          <span className="mono" style={{ fontSize: 11, color: "var(--fg-4)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model.id}</span>
        )}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
        <span className="chip muted mono" style={chip}>ctx {Math.round(model.contextWindow / 1000)}k</span>
        {model.reasoning && (
          <span className="chip mono" style={{ ...chip, color: "var(--lilac)", borderColor: "var(--lilac)" }}
            title={thinking ? thinking.join(", ") : undefined}>
            {thinking ? `thinking (${thinking.length})` : "reasoning"}
          </span>
        )}
        {model.input.includes("image") && (
          <span className="chip mono" style={{ ...chip, color: "var(--cyan)", borderColor: "color-mix(in oklab, var(--cyan) 40%, transparent)" }}>vision</span>
        )}
        {model.exists && (
          <span className="chip mono" style={{ ...chip, color: "var(--lime)", borderColor: "var(--lime)" }}>
            <Icon name="check" size={9} /> {window.t("models.probe.exists")}
          </span>
        )}
      </div>
    </label>
  );
}

function ModelProbeModal({ baseUrl, apiKey, api, existingIds, onAdd, onClose }) {
  const { Icon, Modal, ModelProbe } = window;
  const t = window.t;
  const [status, setStatus]     = React.useState("loading"); // loading | error | ready
  const [error, setError]       = React.useState("");
  const [probed, setProbed]     = React.useState([]);
  const [query, setQuery]       = React.useState("");
  const [selected, setSelected] = React.useState(() => new Set());
  // Guards against a slow response landing after a retry or after closing.
  const reqSeq = React.useRef(0);

  const run = React.useCallback(async () => {
    const seq = ++reqSeq.current;
    setStatus("loading");
    try {
      const body = await window.OMP_BRIDGE.probeModels({ baseUrl, apiKey, api });
      if (seq !== reqSeq.current) return;
      const parsed = window.ModelProbe.parseResponse(body);
      if (!parsed.ok) {
        setError(window.t(`models.probe.error.${parsed.error}`));
        setStatus("error");
        return;
      }
      setProbed(parsed.models);
      setStatus("ready");
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setError(window.t("models.probe.fail", { error: e?.message || String(e) }));
      setStatus("error");
    }
  }, [baseUrl, apiKey, api]);

  React.useEffect(() => {
    run();
    return () => { reqSeq.current += 1; };
  }, [run]);

  const models = React.useMemo(() => ModelProbe.classify(probed, existingIds), [probed, existingIds]);
  const visible = ModelProbe.visibleModels(models, query);
  const visibleAddable = ModelProbe.addableIds(visible);
  const allAddable = ModelProbe.addableIds(models);
  // Selection survives the search box; only addable models can be chosen.
  const chosen = allAddable.filter((id) => selected.has(id));

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const selectShown = () => setSelected((prev) => new Set([...prev, ...visibleAddable]));
  const clearShown = () => setSelected((prev) => {
    const drop = new Set(visibleAddable);
    return new Set([...prev].filter((id) => !drop.has(id)));
  });
  const add = (ids) => {
    const wanted = new Set(ids);
    onAdd(models.filter((m) => wanted.has(m.id)).map(ModelProbe.toConfigModel));
  };

  // Buttons never wrap their label (long counts like "Add all (1787)" used to
  // break onto two lines) and look inactive when disabled (.btn has no such style).
  const noWrap = { whiteSpace: "nowrap", flexShrink: 0 };
  const btn = { height: 22, padding: "0 8px", fontSize: "var(--d-text-xs)", ...noWrap };
  const footBtn = { height: 28, padding: "0 14px", ...noWrap };
  const dimmed = (off) => (off ? { opacity: 0.45, cursor: "not-allowed" } : null);
  const canAddAll = status === "ready" && allAddable.length > 0;
  const canAddChosen = status === "ready" && chosen.length > 0;

  return (
    <Modal layer="nested" size="lg" placement="center" onClose={onClose}
      ariaLabel={t("models.probe.title")} panelStyle={{ maxHeight: "80vh" }}>
      <div className="bridge-input-row" style={{ padding: "10px 16px", gap: 10, borderBottom: "1px solid var(--line)" }}>
        <Icon name="cpu" size={14} color="var(--accent)" />
        <span style={{ fontWeight: 600, fontSize: "var(--d-text-md)", color: "var(--fg)" }}>{t("models.probe.title")}</span>
        <span className="mono" style={{ color: "var(--fg-4)", fontSize: "var(--d-text-xs)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={baseUrl}>{baseUrl}</span>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn icon ghost" onClick={onClose} style={{ width: 24, height: 24 }}>
          <Icon name="close" size={12} color="var(--fg-4)" />
        </button>
      </div>

      {status === "ready" && models.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 16px", borderBottom: "1px solid var(--line)", flexWrap: "wrap", fontSize: "var(--d-text-xs)" }}>
          <input className="bridge-input mono" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t("models.probe.search")}
            style={{ height: 24, maxWidth: 220, fontSize: "var(--d-text-xs)", padding: "0 8px", borderRadius: 4, border: "1px solid var(--line)" }} />
          <button type="button" className="btn ghost" style={{ ...btn, ...dimmed(visibleAddable.length === 0) }} disabled={visibleAddable.length === 0} onClick={selectShown}>{t("models.probe.selectShown")}</button>
          <button type="button" className="btn ghost" style={{ ...btn, ...dimmed(visibleAddable.length === 0) }} disabled={visibleAddable.length === 0} onClick={clearShown}>{t("models.probe.clearShown")}</button>
          <span className="mono" style={{ color: "var(--fg-4)", marginLeft: "auto" }}>
            {t("models.probe.count", { total: models.length, addable: allAddable.length })}
          </span>
        </div>
      )}

      <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 6, minHeight: 120 }}>
        {status === "loading" && (
          <div className="bridge-empty" style={{ padding: "30px 0" }}>{t("models.probe.loading")}</div>
        )}
        {status === "error" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
            <div style={{ color: "var(--rose)", fontSize: "var(--d-text-xs)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              <Icon name="warn" size={12} /> {error}
            </div>
            <button type="button" className="btn ghost outlined" style={{ height: 26, fontSize: "var(--d-text-xs)", gap: 4 }} onClick={run}>
              <Icon name="refresh" size={11} /> {t("models.probe.retry")}
            </button>
          </div>
        )}
        {status === "ready" && models.length === 0 && (
          <div className="bridge-empty" style={{ padding: "30px 0" }}>{t("models.probe.empty")}</div>
        )}
        {status === "ready" && models.length > 0 && allAddable.length === 0 && (
          <div className="mono" style={{ color: "var(--fg-3)", fontSize: "var(--d-text-xs)" }}>{t("models.probe.allAdded")}</div>
        )}
        {status === "ready" && models.length > 0 && visible.length === 0 && (
          <div className="bridge-empty" style={{ padding: "30px 0" }}>{t("models.probe.noMatch")}</div>
        )}
        {status === "ready" && visible.map((m) => (
          <ProbeModelRow key={m.id} model={m} checked={selected.has(m.id)} onToggle={toggle} />
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 16px", borderTop: "1px solid var(--line)", background: "var(--bg-surface)" }}>
        <span style={{ color: "var(--fg-4)", fontSize: "var(--d-text-xs)", lineHeight: 1.4 }}>{t("models.probe.defaultsNote")}</span>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn ghost" onClick={onClose} style={footBtn}>{t("models.probe.close")}</button>
          <button type="button" className="btn ghost outlined" style={{ ...footBtn, ...dimmed(!canAddAll) }}
            disabled={!canAddAll} onClick={() => add(allAddable)}>
            {t("models.probe.addAll", { n: allAddable.length })}
          </button>
          <button type="button" className="btn primary" style={{ ...footBtn, ...dimmed(!canAddChosen) }}
            disabled={!canAddChosen} onClick={() => add(chosen)}>
            {t("models.probe.addSelected", { n: chosen.length })}
          </button>
        </div>
      </div>
    </Modal>
  );
}

window.ModelProbeModal = ModelProbeModal;
