/* chat/ask-form-deck.jsx — the `<booldeck>` Yes/No cards of an omp 19.7 `ask` form.
   One card per named entry of `form.cards`: its content (AskFormBlocks), then a
   three-way choice — yes label / no label / Skip. Clicking the chosen button again
   goes back to Skip. A skipped card is not submitted (rules in app/ask-form-cards.js).

   Controlled by AskFormBody: `verdicts` is the draft's `cards` map ({ [cardIdx]: true | false | null })
   and `onChange(cardIdx, true | false | null)` reports a pick. Plain buttons with `aria-pressed`
   (no :has(), no native-control styling) so WebView2 and WKWebKit look the same. */

function _askFDeckT(key, params, fallback) {
  return window.t ? window.t(key, params, fallback) : fallback;
}

function AskFormDeck({ cards, verdicts, disabled, onChange }) {
  const named = window.AskFormCards.named({ cards });
  if (named.length === 0) return null;
  return (
    <div className="ask-form-cards">
      {named.map(({ card, i }) => {
        const v = verdicts?.[i] ?? null;
        const pick = (next) => onChange(i, v === next ? null : next);
        // Skip is the default of every card: its selected look is neutral, so the accent
        // marks only what the user actually answered (see .ask-card-skip in ask-form.css).
        const btn = (label, value, active, extra = "") => (
          <button
            type="button"
            className={`ask-opt${extra}${active ? " selected" : ""}`}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => pick(value)}
          >
            {label}
          </button>
        );
        return (
          <div key={i} className="ask-form-card" role="group" aria-label={window.AskFormCards.cardQuestion(card)}>
            <div className="ask-form-card-body"><window.AskFormBlocks blocks={card.blocks} /></div>
            <div className="ask-form-card-actions">
              {btn(card.yes, true, v === true)}
              {btn(card.no, false, v === false)}
              {btn(_askFDeckT("ask.form.skip", null, "Skip"), null, v === null, " ask-card-skip")}
            </div>
          </div>
        );
      })}
    </div>
  );
}

Object.assign(window, { AskFormDeck });
