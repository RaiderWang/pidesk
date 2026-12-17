/* chat/ask-form-blocks.jsx — read-only content of an omp 19.x `ask` form.
   Renders the text / list / pre / table / image / svg / mermaid blocks of the parsed
   AST (app/ask-form-parse.js); `field` blocks are handed to `renderField`.

   Nothing here injects markup: spans become React text nodes. Images are shown only
   when their src is an inline `data:image/` URI (the app CSP allows nothing else);
   inline svg and mermaid diagrams degrade to a labelled placeholder / source text
   (diagram rendering is a later phase). */

function _askFBlkT(key, params, fallback) {
  return window.t ? window.t(key, params, fallback) : fallback;
}

/** Inline runs: `{ text, style? }`, "\n" is a hard break (CSS pre-wrap). */
function AskFormRuns({ spans }) {
  return (
    <>
      {(spans ?? []).map((s, i) => (
        s.style
          ? <span key={i} className={`ask-sp-${s.style}`}>{s.text}</span>
          : <React.Fragment key={i}>{s.text}</React.Fragment>
      ))}
    </>
  );
}

function _askFBlkMedia(kind, alt, key) {
  const label = kind === "image"
    ? (alt ? _askFBlkT("ask.form.imageAlt", { alt }, `[image: ${alt}]`) : _askFBlkT("ask.form.image", null, "[image]"))
    : (alt ? _askFBlkT("ask.form.diagramAlt", { alt }, `[diagram: ${alt}]`) : _askFBlkT("ask.form.diagram", null, "[diagram]"));
  return <div key={key} className="ask-form-media">{label}</div>;
}

function _askFBlkTable(block, key) {
  return (
    <div key={key} className="ask-form-table-wrap">
      <table className="ask-form-table">
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                r < block.headerRows
                  ? <th key={c}><AskFormRuns spans={cell} /></th>
                  : <td key={c}><AskFormRuns spans={cell} /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AskFormBlocks({ blocks, renderField }) {
  return (
    <>
      {(blocks ?? []).map((b, i) => {
        switch (b.kind) {
          case "text":
            return <div key={i} className={b.heading ? "ask-form-heading" : "ask-form-text"}><AskFormRuns spans={b.spans} /></div>;
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return <Tag key={i} className="ask-form-list">{b.items.map((it, j) => <li key={j}><AskFormRuns spans={it} /></li>)}</Tag>;
          }
          case "pre":
            return <pre key={i} className="ask-form-pre">{b.text}</pre>;
          case "table":
            return _askFBlkTable(b, i);
          case "image":
            return window.AskFormParse.isInlineImage(b.src)
              ? <img key={i} className="ask-form-img" src={b.src} alt={b.alt} />
              : _askFBlkMedia("image", b.alt, i);
          case "svg":
            return _askFBlkMedia("diagram", b.alt, i);
          case "mermaid":
            return <pre key={i} className="ask-form-pre">{b.source}</pre>;
          case "field":
            return <React.Fragment key={i}>{renderField ? renderField(b.field) : null}</React.Fragment>;
          default:
            return null;
        }
      })}
    </>
  );
}

Object.assign(window, { AskFormBlocks, AskFormRuns });
