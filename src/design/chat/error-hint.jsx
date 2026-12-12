/* chat/error-hint.jsx — extra line under a failed assistant turn's error card:
   on macOS a connection failure may be the Local Network permission blocking a
   LAN model service, so point the user at that settings pane. Main window only
   (the Quick Bar does not project `msg.error`). */

function LocalNetworkHint({ error }) {
  const isMac = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform || "");
  if (!window.LanErrorHint?.shouldHint({ message: error?.message, httpStatus: error?.httpStatus, isMac })) {
    return null;
  }
  const tr = (key, fallback) => (window.t ? window.t(key, null, fallback) : fallback);

  function openSettings() {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) return;
    Promise.resolve(invoke("open_local_network_settings")).catch((err) => {
      console.warn("[error-hint] open_local_network_settings failed:", err);
    });
  }

  return (
    <div style={{ marginTop: "6px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
      <span style={{ color: "var(--fg-3)", lineHeight: 1.4 }}>
        {tr("chat.error.lanHint",
          "If you are using a model service on your local network, check macOS System Settings → Privacy & Security → Local Network and allow PiDesk.")}
      </span>
      <button
        type="button"
        className="btn outlined"
        style={{
          height: "22px",
          padding: "0 8px",
          fontSize: "var(--d-text-xs, 12px)",
          color: "var(--accent)",
          borderColor: "color-mix(in oklab, var(--accent) 40%, var(--line))",
        }}
        onClick={openSettings}
      >
        {tr("chat.error.openLocalNetworkSettings", "Open Local Network settings")}
      </button>
    </div>
  );
}

Object.assign(window, { LocalNetworkHint });
