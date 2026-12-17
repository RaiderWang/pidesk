/* chat/ask-form-text.jsx — one single-line / multi-line text control of an
   omp 19.x `ask` form. Controlled by AskFormBody (draft lives there).
   Enter alone never submits (the form has several fields): Ctrl/Cmd+Enter is
   handled once, on the form container. Validation rules are in
   app/ask-form-answer.js; `error` here is already-localised text. */

// `type` values a browser <input> understands; anything else falls back to text.
const _ASK_FTX_TYPES = new Set(["text", "number", "email", "url", "password", "tel", "search", "date", "time", "datetime-local", "month", "week", "color", "range"]);

function _askFTxT(key, params, fallback) {
  return window.t ? window.t(key, params, fallback) : fallback;
}

function AskFormText({ field, value, onChange, disabled, error }) {
  const hasLabel = field.label.length > 0;
  const common = {
    className: `ask-other-input ask-text-field${error ? " ask-invalid" : ""}`,
    value: value ?? "",
    placeholder: field.placeholder || undefined,
    disabled,
    "aria-invalid": error ? true : undefined,
    onChange: (e) => onChange(e.target.value),
  };
  const password = field.type === "password";
  return (
    <div className="ask-form-field">
      {hasLabel && <div className="ask-form-label"><window.AskFormRuns spans={field.label} />{field.required && <span className="ask-form-req" title={_askFTxT("ask.form.required", null, "Required")}>*</span>}</div>}
      {field.multiline
        ? <textarea {...common} rows={Math.min(Math.max(field.rows || 4, 2), 12)} />
        : <input {...common}
            type={_ASK_FTX_TYPES.has(field.type) ? field.type : "text"}
            autoComplete={password ? "off" : undefined} />}
      {error && <div className="ask-form-error" role="alert">{error}</div>}
    </div>
  );
}

Object.assign(window, { AskFormText });
