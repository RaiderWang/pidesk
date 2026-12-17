/* ═════════════════════════════════════════════════════════════════════
   ask-form-cards.js — pure logic for the `<booldeck>` Yes/No cards of an omp
   19.7 `ask` form (AST `form.cards`, see ask-form-parse.js).

   Draft part: `draft.cards = { [cardIdx]: true | false | null }` (null = skipped).
   Keys are indexes into `form.cards`, never names.

   What omp's `parseFormDialogResponse` accepts for a card: `true` or `false` under the
   card's name; a skipped card is OMITTED (never `null`). Only named cards are asked
   (omp rejects unnamed ones before showing the form), so every helper here ignores a
   card without a name. No user-facing copy: summaries are structured.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ask-form-spans.js"));
  } else {
    root.AskFormCards = factory(root.AskFormSpans);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Spans) {
  "use strict";

  const flat = (spans) => Spans.spansText(spans).replace(/\s+/g, " ").trim();

  /** True for a card the user can answer. */
  const isNamed = (card) => Boolean(card && card.name);

  /** The named cards with their index in `form.cards`. */
  function named(form) {
    return (form?.cards ?? []).flatMap((card, i) => (isNamed(card) ? [{ card, i }] : []));
  }

  /** Question of a card: first non-empty text block, else first non-empty image/svg alt, else its name. */
  function cardQuestion(card) {
    const blocks = card.blocks ?? [];
    for (const b of blocks) {
      if (b.kind !== "text") continue;
      const text = flat(b.spans);
      if (text) return text;
    }
    for (const b of blocks) {
      if (b.kind !== "image" && b.kind !== "svg") continue;
      const alt = String(b.alt ?? "").replace(/\s+/g, " ").trim();
      if (alt) return alt;
    }
    return card.name ?? "";
  }

  /** Every named card starts skipped. */
  function defaultCards(form) {
    const cards = {};
    for (const { i } of named(form)) cards[i] = null;
    return cards;
  }

  const verdict = (draft, i) => {
    const v = draft?.cards?.[i];
    return v === true || v === false ? v : null;
  };

  /** `{ [name]: boolean }` for the answered named cards; a skipped card contributes nothing. */
  function cardData(form, draft) {
    const data = {};
    for (const { card, i } of named(form)) {
      const v = verdict(draft, i);
      if (v !== null) data[card.name] = v;
    }
    return data;
  }

  /** True when `cardData` would submit nothing for the cards. */
  const allSkipped = (form, draft) => named(form).every(({ i }) => verdict(draft, i) === null);

  /** Summary rows `{ label, values, masked:false, empty, card:true }` of the named cards. */
  function cardSummary(form, draft) {
    return named(form).map(({ card, i }) => {
      const v = verdict(draft, i);
      return {
        label: cardQuestion(card),
        values: v === null ? [] : [v ? card.yes : card.no],
        masked: false,
        empty: v === null,
        card: true,
      };
    });
  }

  return { isNamed, named, cardQuestion, defaultCards, cardData, allSkipped, cardSummary };
});
