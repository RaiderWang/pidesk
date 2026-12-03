/* open-in-main-btn.jsx — "open in PiDesk" action bar under the Quick Bar
   result. A normal-flow row (not absolutely positioned like the copy button)
   so a text label never covers the reply or its scrollbar.

   Intentionally no top-level `const` destructures: Babel scripts share the
   document top-level scope with quick-bar.jsx (which already destructures
   React hooks). */

function OpenInMainBtn({ label, title, onClick }) {
  return (
    <div className="qb-result-actions">
      <button
        type="button"
        className="qb-open-btn"
        title={title}
        aria-label={title}
        onClick={onClick}
      >
        <svg
          width="12" height="12" viewBox="0 0 12 12" fill="none"
          stroke="currentColor" strokeWidth="1.5"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        >
          <path d="M5 2.5H3a1 1 0 0 0-1 1V9a1 1 0 0 0 1 1h5.5a1 1 0 0 0 1-1V7" />
          <path d="M7 2h3v3" />
          <line x1="10" y1="2" x2="5.5" y2="6.5" />
        </svg>
        <span>{label}</span>
      </button>
    </div>
  );
}

Object.assign(window, { OpenInMainBtn });
