/* ═════════════════════════════════════════════════════════════════════
   model-provider-modal.jsx — Add / edit a provider of models.yml.

   Props: item { key, isNew, provider }, onClose,
          onSave(key, provider, isNew, oldKey)
   ═════════════════════════════════════════════════════════════════════ */

function EditProviderModal({ item, onClose, onSave }) {
  const { Icon, Modal } = window;
  const t = window.t;
  const [key, setKey]         = React.useState(item.key || "");
  const [baseUrl, setBaseUrl] = React.useState(item.provider?.baseUrl || "");
  const [apiKey, setApiKey]   = React.useState(item.provider?.apiKey || "");
  const initialAuth = item.provider?.auth
    || (item.provider?.apiKey ? "apiKey" : (window.OAuthProviders.isOAuth(item.key) ? "oauth" : "apiKey"));
  const [auth, setAuth]       = React.useState(initialAuth);
  const [api, setApi]         = React.useState(item.provider?.api || "openai-completions");
  const [err, setErr]         = React.useState("");

  const isKnownOAuth = window.OAuthProviders.isOAuth(key);

  const handleKeyChange = (val) => {
    setKey(val);
    const trimmed = val.trim().toLowerCase();
    if (item.isNew && window.OAuthProviders.isOAuth(trimmed) && !apiKey.trim()) {
      setAuth("oauth");
      setBaseUrl("");
    }
  };

  const handleAuthChange = (newAuth) => {
    setAuth(newAuth);
    if (newAuth === "oauth") {
      setBaseUrl("");
    }
  };

  const handleSubmit = (e) => {
    e?.preventDefault();
    if (!key.trim()) { setErr("Provider ID is required"); return; }
    const provData = {
      ...item.provider,
      baseUrl: baseUrl.trim(),
      api: api.trim() || "openai-completions",
    };
    if (auth === "oauth") {
      provData.auth = "oauth";
      delete provData.apiKey;
    } else if (auth === "none") {
      provData.auth = "none";
      delete provData.apiKey;
    } else {
      provData.apiKey = apiKey.trim();
      delete provData.auth;
    }
    onSave(key.trim(), provData, item.isNew, item.key);
  };

  const title = item.isNew
    ? t("models.addProvider", null, "Add Provider")
    : t("models.editProvider", null, "Edit Provider");

  return (
    <Modal layer="nested" size="sm" placement="center" onClose={onClose} ariaLabel={title} panelStyle={{ "--modal-w": "480px" }}>
      <div className="modal-pad">
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: "var(--d-text-md)" }}>
          <Icon name="cpu" size={14} color="var(--accent)" />
          {title}
        </div>

        {err && <div style={{ color: "var(--rose)", fontSize: "var(--d-text-xs)" }}>{err}</div>}

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--d-text-xs)", color: "var(--fg-3)" }}>
            Provider ID (e.g. custom-proxy, cursor, anthropic):
            <input className="bridge-input mono" value={key} onChange={e => handleKeyChange(e.target.value)} required placeholder="e.g. custom-proxy, cursor" />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--d-text-xs)", color: "var(--fg-3)" }}>
            Auth Mode:
            <select
              value={auth}
              onChange={e => handleAuthChange(e.target.value)}
              className="bridge-input mono"
              style={{ height: 28, padding: "0 8px", background: "var(--bg-surface)", border: "1px solid var(--line)", borderRadius: 4, color: "var(--fg)" }}>
              <option value="apiKey">API Key (Standard)</option>
              <option value="oauth">OAuth (Use omp login credentials)</option>
              <option value="none">None (Keyless / Local Proxy)</option>
            </select>
          </label>

          {auth === "oauth" ? (
            <div style={{ padding: "8px 10px", background: "color-mix(in oklab, var(--cyan) 10%, var(--bg-surface))", border: "1px solid color-mix(in oklab, var(--cyan) 30%, transparent)", borderRadius: 6, color: "var(--fg-2)", fontSize: "var(--d-text-xs)", lineHeight: 1.4 }}>
              ℹ️ Using OAuth authentication. omp will automatically load session tokens from <span className="mono">~/.omp/agent/agent.db</span>. No API Key is needed.
            </div>
          ) : auth === "none" ? (
            <div style={{ padding: "8px 10px", background: "var(--bg-surface)", border: "1px solid var(--line)", borderRadius: 6, color: "var(--fg-3)", fontSize: "var(--d-text-xs)", lineHeight: 1.4 }}>
              ℹ️ No authentication headers will be sent (useful for local models or unauthenticated endpoints).
            </div>
          ) : (
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--d-text-xs)", color: "var(--fg-3)" }}>
              API Key (optional):
              <input type="password" className="bridge-input mono" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="sk-..." />
            </label>
          )}

          {isKnownOAuth && auth === "apiKey" && apiKey.trim() && (
            <div style={{ padding: "8px 10px", background: "color-mix(in oklab, var(--amber) 15%, var(--bg-surface))", border: "1px solid var(--amber)", borderRadius: 6, color: "var(--amber)", fontSize: "var(--d-text-xs)", lineHeight: 1.4 }}>
              ⚠️ <strong>{key.trim()}</strong> is a built-in OAuth provider in <span className="mono">omp</span>.
              In omp, an API Key has higher priority and will shadow your OAuth login token in <span className="mono">agent.db</span>.
              To use your login credentials instead, switch Auth Mode to <strong>OAuth</strong>.
            </div>
          )}

          {isKnownOAuth && auth === "apiKey" && !apiKey.trim() && (
            <div style={{ padding: "8px 10px", background: "color-mix(in oklab, var(--cyan) 10%, var(--bg-surface))", border: "1px solid var(--line)", borderRadius: 6, color: "var(--fg-3)", fontSize: "var(--d-text-xs)", lineHeight: 1.4 }}>
              💡 <strong>{key.trim()}</strong> is a built-in OAuth provider in <span className="mono">omp</span>.
              If you logged in with <span className="mono">omp login</span>, switch Auth Mode to <strong>OAuth</strong> to use those credentials.
            </div>
          )}

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--d-text-xs)", color: "var(--fg-3)" }}>
            {auth === "oauth" ? "API Base URL (optional, leave blank for official endpoint):" : "API Base URL (e.g. http://localhost:20128/v1):"}
            <input className="bridge-input mono" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder={auth === "oauth" ? "Leave blank for official endpoint" : "http://..."} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "var(--d-text-xs)", color: "var(--fg-3)" }}>
            API Protocol:
            <select
              value={api}
              onChange={e => setApi(e.target.value)}
              className="bridge-input mono"
              style={{ height: 28, padding: "0 8px", background: "var(--bg-surface)", border: "1px solid var(--line)", borderRadius: 4, color: "var(--fg)" }}>
              <option value="openai-completions">openai-completions (OpenAI compatible)</option>
              <option value="anthropic-messages">anthropic-messages (Anthropic Messages)</option>
              <option value="gemini">gemini</option>
            </select>
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn accent">Confirm</button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

window.EditProviderModal = EditProviderModal;
