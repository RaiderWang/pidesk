/* ═════════════════════════════════════════════════════════════════════
   composer-restore.jsx — put text (and images) back into the composer.

   Two senders dispatch `composer-restore` with { text, images, focus }:
   - undo message (app/use-undo-message.jsx): the original message;
   - Quick Bar hand-off (app/quickbar-host.js): the unsent draft, with
     `focus: "polite"`.
   The composer owns its text/image state, so it subscribes here. An
   existing draft is never discarded: restored text is appended
   (blank-line separated) and images are added to the attachments.

   Focus: by default the textarea is focused with the caret at the end.
   With `focus: "polite"` it is only focused when nothing else (a modal,
   the command palette, …) holds the keyboard (ComposerInsert.canTakeFocus);
   the text is written either way.
   ═════════════════════════════════════════════════════════════════════ */

function useComposerRestore({ setText, setImages, taRef }) {
  React.useEffect(() => {
    const onRestore = (e) => {
      const detail = e?.detail || {};
      const text = typeof detail.text === "string" ? detail.text : "";
      const images = window.UndoMessage ? window.UndoMessage.toComposerImages(detail.images) : [];
      if (!text && images.length === 0) return;

      if (text) {
        const join = window.ComposerInsert?.joinText ?? ((cur, add) => (cur ? `${cur}\n\n${add}` : add));
        setText(prev => join(prev, text));
      }
      if (images.length > 0) setImages(prev => [...prev, ...images]);

      // Wait for React to commit the new value. Re-fit the height now that
      // the window is laid out (the sync fit in the composer is a no-op while
      // it is minimized/hidden), then focus with the caret at the end.
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        window.ComposerInsert?.fitHeight(ta);
        if (detail.focus === "polite" && window.ComposerInsert && !window.ComposerInsert.canTakeFocus({
          modalCount: window.ModalStack?.shared?.size?.() ?? 0,
          active: document.activeElement,
          composer: ta,
        })) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      });
    };
    window.addEventListener("composer-restore", onRestore);
    return () => window.removeEventListener("composer-restore", onRestore);
  }, [setText, setImages, taRef]);
}

Object.assign(window, { useComposerRestore });
