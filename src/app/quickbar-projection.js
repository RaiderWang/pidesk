/* app/quickbar-projection.js — pure projection of the session's messages
   into what the Quick Bar overlay shows for the current turn.

   Runs in the *main* window (relayed by quickbar-host.js); the overlay only
   receives the ready-made { html, markdown, thought } over
   `quickbar://delta`. Kept apart from quickbar-host.js because that file
   needs Tauri at load time and so cannot be unit-tested.
   Covered by test/quickbar-projection.test.mjs. */
(function () {
  "use strict";

  const Thought = typeof module !== "undefined" && module.exports
    ? require("./quickbar-thought.js")
    : window.QuickBarThought;

  // Render assistant markdown to HTML using the same `marked` (+
  // highlight.js) pipeline the main chat view uses — wired in index.html's
  // inline setup script, which loads before this file. Reads the global
  // `marked` at call time; the escaping fallback is kept so a missing or
  // broken `marked` never breaks the overlay, only degrades it.
  function renderMarkdown(text) {
    if (!text) return "";
    const marked = globalThis.marked;
    if (marked) {
      try {
        return marked.parse(text);
      } catch (_) {
        // fall through to the plain-text rendering below
      }
    }
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br>");
  }

  /** Text blocks of an assistant message joined with "\n\n". */
  function textOf(m) {
    const blocks = Array.isArray(m.blocks) ? m.blocks : [];
    return blocks
      .filter((b) => b?.type === "text")
      .map((b) => b.text ?? "")
      .join("\n\n");
  }

  /**
   * Project the current turn's reply from the messages array.
   * Returns { html, markdown, thought }:
   *   markdown — the newest assistant message's text blocks joined with "\n\n"
   *   html     — that text through renderMarkdown
   *   thought  — one-line tail of the newest thinking text of this turn; only
   *              filled while there is no reply text yet (the overlay shows it
   *              instead of a static "thinking…"). Falls back to an earlier
   *              assistant message of the same turn, so a fresh tool-call
   *              bubble that has not started thinking does not blank the line.
   *
   * `baselineLen` is the message count captured right before this turn's
   * reply could appear — indices before it belong to *older* turns (earlier
   * history in the active session, or a previous Quick Bar prompt) and must
   * never be projected, even transiently. Without this guard, `turn_start`
   * flips isStreaming=true a beat before the new assistant message is
   * appended, so a naive "last assistant message" scan would briefly surface
   * the *previous* reply.
   */
  function projectLastAssistant(messages, baselineLen = 0) {
    const out = { html: "", markdown: "", thought: "" };
    if (!messages || messages.length === 0) return out;
    let seenNewest = false;
    for (let i = messages.length - 1; i >= baselineLen; i--) {
      const m = messages[i];
      if (!m || m.kind !== "assistant" || m.notice) continue;
      // Reasoning models often emit a whitespace-only text chunk between the
      // thinking and the reply; that is not reply text yet.
      const markdown = textOf(m);
      const spoken = markdown.trim() !== "";
      if (!seenNewest) {
        seenNewest = true;
        // Text has started: the thinking line is no longer shown.
        if (spoken) {
          out.markdown = markdown;
          out.html = renderMarkdown(markdown);
          return out;
        }
      } else if (spoken) {
        // An earlier bubble of this turn already replied; its thinking is
        // stale, so do not resurface it for the bubble that follows.
        break;
      }
      if (typeof m.thought === "string" && m.thought.trim()) {
        out.thought = Thought.tail(m.thought);
        if (out.thought) break;
      }
    }
    return out;
  }

  const QuickBarProjection = { projectLastAssistant, renderMarkdown };
  if (typeof window !== "undefined") window.QuickBarProjection = QuickBarProjection;
  if (typeof module !== "undefined" && module.exports) module.exports = QuickBarProjection;
})();
