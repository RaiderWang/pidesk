/** Print a compact view of a captured ask jsonl: node test/tools/dump-capture.mjs <file> */
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: node test/tools/dump-capture.mjs <captured.jsonl>");
  process.exit(2);
}
const show = (v, n = 170) => JSON.stringify(v ?? "").slice(0, n);

/** Tag histogram of a form's html, e.g. {"input":3,"fieldset":1}. */
function tags(html) {
  const t = {};
  for (const m of String(html ?? "").matchAll(/<([a-z][a-z0-9-]*)/gi)) t[m[1].toLowerCase()] = (t[m[1].toLowerCase()] ?? 0) + 1;
  return t;
}

for (const line of readFileSync(file, "utf8").trim().split("\n")) {
  const o = JSON.parse(line);
  if (o.meta) { console.log("meta", show({ ...o.meta, prompt: String(o.meta.prompt).slice(0, 40) })); continue; }
  const f = o.frame;
  if (f.method === "form") {
    console.log(o.dir, "ui_request form", `html=${String(f.html ?? "").length}ch`, `timeout=${f.timeout ?? "-"}`, show(tags(f.html)));
    console.log("    html:", show(f.html, 400));
    continue;
  }
  if (o.dir === "out" && f.data !== undefined) { console.log(o.dir, "ui_response data", show(f.data, 400)); continue; }
  if (f.type === "tool_execution_end") {
    const r = f.result ?? {};
    const text = (r.content ?? []).filter(c => c.type === "text").map(c => c.text).join(" ");
    console.log(o.dir, "tool_execution_end", f.toolName, `isError=${f.isError}`,
      r.details ? `details.keys=${Object.keys(r.details).join(",")}` : "no result.details",
      r.details?.timedOut !== undefined ? `timedOut=${r.details.timedOut}` : "",
      Array.isArray(r.details?.answers) ? `answers=${show(r.details.answers, 200)}` : "");
    if (text) console.log("    content:", show(text, 400));
    continue;
  }
  const body = f.options ?? f.args ?? f.value ?? (f.cancelled ? "cancelled" : "");
  const cps = (f.options ?? []).filter(x => /Done selecting/i.test(x)).map(x => [...x.slice(0, x.indexOf("Done"))].map(c => c.codePointAt(0).toString(16)));
  console.log(o.dir, f.type.replace("extension_ui_", ""), f.method ?? "", show(f.title), show(body), cps.length ? `doneGlyph=${show(cps[0])}` : "", f.optionDetails ? "optionDetails" : "");
}
