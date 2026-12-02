/* thought-ticker.jsx — one-line "the model is thinking" ticker for the
   Quick Bar result area. Shown instead of `.qb-result` while the reply has
   no text yet; the line always follows the newest characters so a long
   thought visibly scrolls and the user can tell the model is not stuck.

   Structure: the mask (left fade) sits on a fixed wrapper and only the inner
   element is scrolled — masking the node whose `scrollLeft` changes
   mis-clips in WKWebView.

   Intentionally no top-level `const` destructures: Babel scripts share the
   document top-level scope with quick-bar.jsx (which already destructures
   React hooks). */

function ThoughtTicker({ text }) {
  const maskRef = React.useRef(null);
  const scrollRef = React.useRef(null);

  React.useLayoutEffect(() => {
    const mask = maskRef.current;
    const scroller = scrollRef.current;
    if (!mask || !scroller) return;
    const overflowing = scroller.scrollWidth > scroller.clientWidth;
    // Fade only once text really runs off the left edge, so a short thought
    // keeps its first characters fully readable.
    mask.classList.toggle("is-overflowing", overflowing);
    // Explicit in both directions: WebKit can keep a stale offset when a
    // long line is replaced by a short one.
    scroller.scrollLeft = overflowing ? scroller.scrollWidth - scroller.clientWidth : 0;
  }, [text]);

  // The label stays fixed while the text scrolls, so the line can never be
  // mistaken for the reply itself.
  const label = window.t?.("quickbar.thinking") ?? "thinking…";

  return (
    <div className="qb-thought" role="status">
      <span className="qb-thought-dot" aria-hidden="true" />
      <span className="qb-thought-label">{label}</span>
      {/* The scrolling text changes ~16x/s; hidden from screen readers so the
          status region announces the label once instead of flooding them. */}
      <div className="qb-thought-mask" ref={maskRef} aria-hidden="true">
        <div className="qb-thought-scroll" ref={scrollRef}>{text}</div>
      </div>
    </div>
  );
}

Object.assign(window, { ThoughtTicker });
