/* chat/ask-form.jsx — body of an ask bubble for omp 19.x `form` requests.
   The parsed AST (`msg.form`, app/ask-form-parse.js) is rendered with native
   controls; nothing from the agent's HTML is injected. The draft (what the user
   typed/ticked) lives in this component's state ONLY — the bubble and tab
   snapshots keep nothing but a masked summary after submit.

   Submit → onAnswer(id, { formDraft }) (validated first, rules in
   app/ask-form-answer.js); Cancel stops the whole question like the other modes.
   Ctrl/Cmd+Enter submits (never while an IME is composing); plain Enter does not.
   <booldeck> Yes/No cards live in the draft too (`draft.cards`, ask-form-deck.jsx); a skipped
   card is not submitted. A question omp timed out settles as `timedOut` (ask-model.js
   `settleTimedOut`): omp submitted the defaults (`submitted`) or nothing at all. */

function _askFormT(key, params, fallback) {
  return window.t ? window.t(key, params, fallback) : fallback;
}

function _askFormErr(err) {
  return err ? _askFormT(`ask.form.error.${err.code}`, err.params, err.code) : null;
}

function AskFormSummary({ summary }) {
  if (!Array.isArray(summary) || summary.length === 0) return null;
  return (
    <div className="ask-form-summary">
      {summary.map((e, i) => (
        <div key={i} className="ask-form-sum-row">
          <span className="ask-form-sum-q">{e.label}</span>
          <span className="ask-form-sum-a ask-pre">
            {e.masked
              ? _askFormT("ask.secretHidden", null, "(hidden)")
              : e.empty
                ? (e.card ? _askFormT("ask.form.cardSkipped", null, "(skipped)") : _askFormT("ask.form.noAnswer", null, "(no answer)"))
                : e.values.join(", ")}
          </span>
        </div>
      ))}
    </div>
  );
}

function AskFormBody({ msg, onAnswer, onCancel }) {
  const form = msg.form;
  const AFA = window.AskFormAnswer;
  const [draft, setDraft] = React.useState(() => AFA.defaultDraft(form));
  const [attempted, setAttempted] = React.useState(false);
  // A new request id means a new form: start from its defaults again.
  React.useEffect(() => { setDraft(AFA.defaultDraft(form)); setAttempted(false); }, [msg.id]);

  const st = window.AskModel.bubbleState(msg);
  const open = st === "open";
  const indexOf = React.useMemo(() => new Map(form.fields.map((f, i) => [f, i])), [form]);
  // Shown only after a first submit attempt, then kept live while the user fixes fields.
  const errors = React.useMemo(() => (attempted ? AFA.validate(form, draft) : {}), [attempted, form, draft]);

  // Always spread the previous draft: it carries `cards` too.
  const setField = (i, value, other) => setDraft(d => ({
    ...d,
    values: { ...d.values, [i]: value },
    others: other === undefined ? d.others : { ...d.others, [i]: other },
  }));
  const setCard = (i, value) => setDraft(d => ({ ...d, cards: { ...d.cards, [i]: value } }));

  const submit = () => {
    if (!open) return;
    setAttempted(true);
    if (Object.keys(AFA.validate(form, draft)).length === 0) onAnswer(msg.id, { formDraft: draft });
  };
  const onKey = (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };

  if (st === "cancelled") return null;
  if (st === "answered") return <AskFormSummary summary={msg.summary} />;
  if (st === "timedOut") {
    return (
      <div className="ask-form-settled">
        <div className="ask-hint">
          {msg.submitted
            ? _askFormT("ask.form.timedOutDefaults", null, "Timed out — submitted with the default values")
            : _askFormT("ask.form.timedOutUnanswered", null, "Timed out — no answer was given")}
        </div>
        {msg.submitted && <AskFormSummary summary={msg.summary} />}
      </div>
    );
  }

  const renderField = (field) => {
    const i = indexOf.get(field);
    const err = _askFormErr(errors[i]);
    return field.kind === "text"
      ? <window.AskFormText key={i} field={field} value={draft.values[i]} disabled={!open} error={err}
          onChange={(v) => setField(i, v)} />
      : <window.AskFormChoice key={i} field={field} groupId={`ask-${msg.id}-${i}`} value={draft.values[i]}
          other={draft.others[i]} disabled={!open} error={err} onChange={(v, o) => setField(i, v, o)} />;
  };

  // "Skip all" only when the submit really sends nothing: no fields, and no named card answered.
  const skipAll = form.fields.length === 0 && window.AskFormCards.allSkipped(form, draft);
  const timeoutSec = Number.isFinite(msg.timeout) && msg.timeout > 0 ? Math.ceil(msg.timeout / 1000) : 0;
  return (
    <div className={`ask-form${open ? "" : " ask-form-locked"}`} onKeyDown={onKey}>
      {form.sections.map((s, si) => (
        <div key={si} className={`ask-form-section${s.fieldset ? " is-fieldset" : ""}`}>
          {s.title.length > 0 && <div className="ask-form-section-title"><window.AskFormRuns spans={s.title} /></div>}
          <window.AskFormBlocks blocks={s.blocks} renderField={renderField} />
        </div>
      ))}

      <window.AskFormDeck cards={form.cards} verdicts={draft.cards} disabled={!open} onChange={setCard} />

      <div className="ask-text-actions">
        <button className="ask-submit" disabled={!open} onClick={submit}>
          {skipAll ? _askFormT("ask.form.submitSkipAll", null, "Submit (skip all)") : _askFormT("ask.submit", null, "Submit")}
        </button>
        <button className="ask-submit ask-cancel" disabled={!open}
                title={_askFormT("ask.cancelHint", null, "Cancelling stops the whole question")}
                onClick={() => open && onCancel && onCancel(msg.id)}>
          {_askFormT("ask.cancel", null, "Cancel")}
        </button>
        {open && <span className="ask-hint">{_askFormT("ask.editorHint", null, "Ctrl/Cmd+Enter to submit")}</span>}
      </div>
      {open && timeoutSec > 0 && (
        <div className="ask-hint">{_askFormT("ask.form.timeoutHint", { s: timeoutSec }, `Times out after ${timeoutSec}s if unanswered`)}</div>
      )}
    </div>
  );
}

Object.assign(window, { AskFormBody, AskFormSummary });
