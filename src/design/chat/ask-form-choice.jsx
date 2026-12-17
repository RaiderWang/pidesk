/* chat/ask-form-choice.jsx — one choice control of an omp 19.x `ask` form:
     single <select>          → native dropdown (options styled for dark themes in ask-form.css)
     radio group              → radio rows (+ "Other" row when `field.other`)
     checkbox group           → checkbox rows (+ "Other" row when `field.other`)
     lone checkbox            → one checkbox (submits a string, not an array)
     <select multiple>        → checkbox rows (native multi-select needs Ctrl/Cmd-click and is
                                poor on WebView2 and WKWebKit); never has "Other"
   Controlled by AskFormBody: `value` is a string | null (single) or string[] (array choice),
   `other` is `{ active, text }` and `onChange(value, other)` reports both.
   Draft/payload rules live in app/ask-form-answer.js. */

function _askFChT(key, params, fallback) {
  return window.t ? window.t(key, params, fallback) : fallback;
}

function _askFChOtherRow({ kind, name, other, disabled, onActivate, onText }) {
  return (
    // A <label> may only label one control: the text box sits beside it, not inside it.
    <div className="ask-form-opt ask-form-other">
      <label className="ask-form-other-pick">
        <input type={kind} name={name} checked={Boolean(other.active)} disabled={disabled} onChange={onActivate} />
        <span className="ask-form-opt-label">{_askFChT("ask.form.other", null, "Other")}</span>
      </label>
      <input
        className="ask-other-input"
        type="text"
        value={other.text}
        disabled={disabled}
        aria-label={_askFChT("ask.form.other", null, "Other")}
        placeholder={_askFChT("ask.form.otherPlaceholder", null, "Type your own answer…")}
        onChange={(e) => onText(e.target.value)}
      />
    </div>
  );
}

function AskFormChoice({ field, groupId, value, other, onChange, disabled, error }) {
  const array = window.AskFormFields.isArrayChoice(field);
  const radio = !field.select && !field.multi;
  const dropdown = field.select && !field.multi;
  const otherState = other ?? { active: false, text: "" };
  const hasLabel = field.label.length > 0;

  const picked = (v) => (array ? Array.isArray(value) && value.includes(v) : value === v);

  const toggle = (v) => {
    if (array) {
      const cur = Array.isArray(value) ? value : [];
      onChange(cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v], other);
    } else {
      onChange(value === v ? null : v, other); // lone checkbox
    }
  };

  // `<option disabled selected>-- Pick --</option>` is a placeholder: nothing is chosen (draft null).
  // Give it value "" so the controlled <select> shows it instead of silently falling back to the
  // first enabled option (which would display a choice the draft does not hold).
  const placeholderAt = dropdown && !field.options.some(o => !o.disabled && o.value === "")
    ? field.options.findIndex(o => o.checked && o.disabled)
    : -1;

  let body;
  if (dropdown) {
    body = (
      <select
        className={`ask-other-input ask-form-select${error ? " ask-invalid" : ""}`}
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value, other)}
      >
        {field.options.map((o, i) => (
          <option key={i} value={i === placeholderAt ? "" : o.value} disabled={o.disabled}>{window.AskFormSpans.spansText(o.label)}</option>
        ))}
      </select>
    );
  } else {
    body = (
      <div className="ask-form-opts" role={radio ? "radiogroup" : "group"}>
        {field.options.map((o, i) => (
          <label key={i} className={`ask-form-opt${o.disabled ? " is-disabled" : ""}`}>
            <input
              type={radio ? "radio" : "checkbox"}
              name={radio ? groupId : undefined}
              checked={picked(o.value) && !(radio && otherState.active)}
              disabled={disabled || o.disabled}
              onChange={() => (radio ? onChange(o.value, { ...otherState, active: false }) : toggle(o.value))}
            />
            <span className="ask-form-opt-label"><window.AskFormRuns spans={o.label} /></span>
          </label>
        ))}
        {field.other && _askFChOtherRow({
          kind: radio ? "radio" : "checkbox",
          name: radio ? groupId : undefined,
          other: otherState,
          disabled,
          onActivate: () => (radio
            ? onChange(null, { ...otherState, active: true })
            : onChange(value, { ...otherState, active: !otherState.active })),
          onText: (text) => (radio
            ? onChange(null, { active: true, text })
            : onChange(value, { active: true, text })),
        })}
      </div>
    );
  }

  return (
    <div className="ask-form-field">
      {hasLabel && <div className="ask-form-label"><window.AskFormRuns spans={field.label} />{field.required && <span className="ask-form-req" title={_askFChT("ask.form.required", null, "Required")}>*</span>}</div>}
      {!hasLabel && field.required && <span className="ask-form-req ask-form-req-lone" title={_askFChT("ask.form.required", null, "Required")}>*</span>}
      {body}
      {error && <div className="ask-form-error" role="alert">{error}</div>}
    </div>
  );
}

Object.assign(window, { AskFormChoice });
