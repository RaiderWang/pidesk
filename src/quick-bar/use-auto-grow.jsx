/* use-auto-grow.jsx — grows the Quick Bar textarea with its content.

   The height cap lives in CSS (`.qb-input { max-height }`); it is read back
   from the computed style so CSS stays the single source of truth across
   density / font-size changes.

   Intentionally no top-level `const` destructures: Babel scripts share the
   document top-level scope with quick-bar.jsx. */

/** Resize `el` to fit its content, capped at its computed max-height. */
function fitQuickBarInput(el) {
  if (!el) return;
  if (!el.value) {
    // Let `rows=1` fall back to the exact single-line height. Also avoids
    // measuring while the hidden (pre-warmed) window reports scrollHeight 0.
    el.style.height = "";
    el.style.overflowY = "hidden";
    return;
  }
  // `height: auto` makes the box non-scrollable, which clamps scrollTop to 0;
  // remember it so editing a long, scrolled text does not jump to the top.
  const prevScrollTop = el.scrollTop;
  // Hide the scrollbar first so its width cannot influence wrapping.
  el.style.overflowY = "hidden";
  el.style.height = "auto";
  const maxPx = window.QuickBarInput.parseMaxHeight(window.getComputedStyle(el).maxHeight);
  const fit = window.QuickBarInput.clampInputHeight(el.scrollHeight, maxPx);
  if (!fit) return;
  el.style.height = `${fit.height}px`;
  el.style.overflowY = fit.overflow ? "auto" : "hidden";
  // Only restore a real offset: forcing 0 would undo the browser's
  // scroll-to-caret when the text first grows past the cap.
  if (fit.overflow && prevScrollTop > 0) el.scrollTop = prevScrollTop;
}

/** Keep `ref`'s textarea sized to `value`; re-measure on appearance changes. */
function useAutoGrow(ref, value) {
  React.useLayoutEffect(() => {
    fitQuickBarInput(ref.current);
  }, [ref, value]);

  React.useEffect(() => {
    const onAppearance = () => fitQuickBarInput(ref.current);
    window.addEventListener("appearanceapplied", onAppearance);
    return () => window.removeEventListener("appearanceapplied", onAppearance);
  }, [ref]);
}

Object.assign(window, { useAutoGrow });
