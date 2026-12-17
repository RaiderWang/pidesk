/**
 * test/tools/capture-ask.mjs — record the real `ask` tool frames of an omp RPC session.
 *
 * Spawns omp in a scratch directory (`--mode rpc-ui` when omp advertises it — `ask`
 * only exists there — else `rpc`), sends a prompt that makes the model call the
 * `ask` tool, answers every dialog with a scripted policy and writes the
 * ask-related frames to
 *   test/fixtures/captured/ask-<omp version>-<scenario>.jsonl
 * which test/ask-captured.test.mjs replays against live.js.
 *
 * Usage:
 *   node test/tools/capture-ask.mjs --scenario idea|single|multi|other|multi-other
 *   node test/tools/capture-ask.mjs --scenario form-single|form-multi-other|form-text|form-select|form-password|form-booldeck
 *   node test/tools/capture-ask.mjs --scenario form-cancel|form-timeout|form-booldeck-timeout
 *   node test/tools/capture-ask.mjs --prompt "<text>" [--answers first|<json array>] [--name foo]
 *   node test/tools/capture-ask.mjs --scenario idea --interactive
 *
 * Answer tokens (JSON array, consumed in order, falling back to `first`):
 *   "opt:N" pick display option N (0-based)   "other:TEXT" free text via the Other row
 *   "done"  press Done selecting              "text:TEXT"  answer an input/editor request
 * `form` frames (omp >= 19.1) use the index-addressed tokens of test/tools/capture-form.mjs
 * (`field:N=opt:K`, `deck:N=yes|no|skip`, `form:cancel`, `form:timeout`); without tokens a
 * legal answer is generated from the parsed form. Use fake secrets only (`dummy-pw-123`).
 *
 * The *-timeout scenarios need omp's `ask.timeout` (default 0 = off): set
 * `ask.timeout: 15` in ~/.omp/agent/config.yml for the run and RESTORE it afterwards
 * (this script warns when the setting is present). The recorded `tool_execution_end`
 * keeps `result.details` and `result.content` (text capped at 4 KB).
 *
 * Needs a configured model (uses a few tokens). Records no credentials.
 */

import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { planFormReply, describeForm, isFormToken } from "./capture-form.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, "..", "fixtures", "captured");
const NO_TOOLS = "Do not use any other tool. After I answer, reply with one short sentence.";

const SCENARIOS = {
  // The user-written prompt that makes the model interview them (multi-question, many options).
  idea: {
    prompt: "我想做一个美妙的听书应用，在听书过程中播放可以无限循环的温馨视频，文字像字幕一样打在下方，用户可以投放到屏幕或电视上，营造舒适的听书体验。请通过向我提问的方式，帮我完善这个想法，形成完整的方案。",
    answers: "first",
  },
  single: {
    prompt: `Call the ask tool exactly once with ONE single-choice question "Pick a colour" and options "Red", "Green", "Blue". ${NO_TOOLS}`,
    answers: ["opt:1"],
  },
  multi: {
    prompt: `Call the ask tool exactly once with ONE multi-select question (multi: true) "Pick features" and options "Auth", "Billing", "Search". ${NO_TOOLS}`,
    answers: ["opt:0", "opt:2", "done"],
  },
  other: {
    prompt: `Call the ask tool exactly once with ONE single-choice question "Pick a colour" and options "Red", "Green", "Blue". ${NO_TOOLS}`,
    answers: ["other:Teal"],
  },
  "multi-other": {
    prompt: `Call the ask tool exactly once with ONE multi-select question (multi: true) "Pick features" and options "Auth", "Billing", "Search". ${NO_TOOLS}`,
    answers: ["opt:0", "other:Custom feature", "done"],
  },
  // ── omp >= 19.1: one HTML form per ask call (tokens: see capture-form.mjs) ──
  "form-single": {
    prompt: `Call the ask tool exactly once with an HTML form: one fieldset "Pick a colour" with a radio group (shared name) of options Red, Green, Blue. ${NO_TOOLS}`,
    answers: ["field:0=opt:1"],
  },
  "form-multi-other": {
    prompt: `Call the ask tool exactly once with an HTML form: one fieldset "Pick features" with a checkbox group (shared name) of options Auth, Billing, Search. ${NO_TOOLS}`,
    answers: ["field:0=opt:0", "field:0=other:Custom feature"],
  },
  "form-text": {
    prompt: `Call the ask tool exactly once with an HTML form containing a text input named "project" ("Project name"), a number input named "port" (min 1, max 65535, value 8080) and a textarea named "notes". ${NO_TOOLS}`,
    answers: ["field:0=text:demo-app", "field:1=text:3000", "field:2=text:first line\nsecond line"],
  },
  "form-select": {
    prompt: `Call the ask tool exactly once with an HTML form containing a <select name="region"> dropdown with options eu, us, asia (us preselected) and a <select multiple name="tags"> with options a, b, c. ${NO_TOOLS}`,
    answers: [],
  },
  "form-password": {
    prompt: `Call the ask tool exactly once with an HTML form containing a text input named "user" and an <input type="password" name="secret"> labelled "Password". ${NO_TOOLS}`,
    answers: ["field:0=text:alice", "field:1=text:dummy-pw-123"],
  },
  "form-booldeck": {
    prompt: `Call the ask tool exactly once with an HTML form that contains only a <booldeck yes="Fix" no="Ignore"> with three <card name="..."> cards named fix_a, fix_b, fix_c, each a short <p> question. ${NO_TOOLS}`,
    answers: ["deck:0=yes", "deck:1=no", "deck:2=skip"],
  },
  "form-cancel": {
    prompt: `Call the ask tool exactly once with an HTML form: a radio group "Pick a colour" with options Red, Green, Blue. ${NO_TOOLS}`,
    answers: ["form:cancel"],
  },
  // Needs ask.timeout in config.yml (see header): omp then submits the preselected values itself.
  "form-timeout": {
    prompt: `Call the ask tool exactly once with an HTML form: a radio group "Pick a colour" with options Red, Green, Blue where Green is preselected (checked), and a text input named "note" with value "default note". ${NO_TOOLS}`,
    answers: ["form:timeout"],
  },
  "form-booldeck-timeout": {
    prompt: `Call the ask tool exactly once with an HTML form that contains only a <booldeck> with two <card name="..."> cards named fix_a and fix_b, each a short <p> question. ${NO_TOOLS}`,
    answers: ["form:timeout"],
  },
};

// ── args ──────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const interactive = argv.includes("--interactive");
const verbose = argv.includes("--verbose");
const scenarioName = arg("scenario");
const scenario = scenarioName ? SCENARIOS[scenarioName] : undefined;
if (scenarioName && !scenario) {
  console.error(`unknown scenario '${scenarioName}'. Known: ${Object.keys(SCENARIOS).join(", ")}`);
  process.exit(2);
}
const prompt = arg("prompt") ?? scenario?.prompt;
if (!prompt) {
  console.error("need --scenario <name> or --prompt <text> (see header of this file)");
  process.exit(2);
}
const rawAnswers = arg("answers");
let script = rawAnswers && rawAnswers !== "first" ? JSON.parse(rawAnswers) : (scenario?.answers ?? "first");
if (script === "first") script = [];
// `form` tokens (capture-form.mjs) drive the first form frame; the rest of the script feeds select/input/editor.
const formTokens = script.filter(isFormToken);
script = script.filter(t => !isFormToken(t));
const name = arg("name") ?? scenarioName ?? "custom";
// Weak models ignore "call ask exactly once": stop recording after N completed ask calls
// (default 1 for the form-* scenarios, unlimited for the older multi-round ones).
const maxAsks = Number(arg("max-asks") ?? (name.startsWith("form-") ? 1 : Infinity));
let asksDone = 0;
const timeoutMs = Number(arg("timeout") ?? 240) * 1000;
const MAX_RESPONSES = 40;

const version = (() => {
  try { return execFileSync("omp", ["--version"], { encoding: "utf8" }).trim().replace(/^omp\//, ""); }
  catch { return "unknown"; }
})();

// ── recording ─────────────────────────────────────────────────────────────
const log = [{ meta: { omp: version, scenario: name, prompt, answers: [...formTokens, ...script], startedAt: new Date().toISOString() } }];
const seen = [];                // arrival order summary for the printed report
let responses = 0;
const record = (dir, frame) => log.push({ dir, frame });

// ── process ───────────────────────────────────────────────────────────────
const cwd = mkdtempSync(join(tmpdir(), "pidesk-ask-capture-"));
// PiDesk (agent/spawn.rs) prefers `rpc-ui` when omp advertises it — `ask` only exists in that mode.
const mode = arg("mode") ?? (() => {
  try { return /rpc-ui/.test(execFileSync("omp", ["--help"], { encoding: "utf8" })) ? "rpc-ui" : "rpc"; }
  catch { return "rpc"; }
})();
const proc = spawn("omp", ["--mode", mode], { cwd, stdio: ["pipe", "pipe", "pipe"], shell: false });
proc.stderr.on("data", d => process.stderr.write(`[omp stderr] ${d}`));
proc.on("error", e => { console.error("spawn error:", e.message); process.exit(1); });
const send = (cmd) => proc.stdin.write(JSON.stringify(cmd) + "\n");

const DIALOG_METHODS = new Set(["select", "input", "editor", "confirm", "cancel", "form"]);

// The omp config key behind the timeout scenarios (default 0 = off) — remind the user to restore it.
const askTimeoutConfigured = (() => {
  try {
    const text = readFileSync(join(homedir(), ".omp", "agent", "config.yml"), "utf8");
    return /^ask\.timeout:/m.test(text) || (/^ask:/m.test(text) && /^[ \t]+timeout:/m.test(text));
  } catch { return false; }
})();
const MAX_RESULT_TEXT = 4096;
const MAX_DETAILS_JSON = 16384;

/** Keep what the replay needs of a tool result: `details` (capped) and `content` text (capped). */
function slimResult(result) {
  if (result === null || result === undefined) return undefined;
  const out = {};
  if (result.details !== undefined) {
    const json = JSON.stringify(result.details);
    out.details = json.length <= MAX_DETAILS_JSON ? result.details : { truncated: true, json: json.slice(0, MAX_DETAILS_JSON) };
  }
  if (Array.isArray(result.content)) {
    out.content = result.content.map(c => (c?.type === "text"
      ? { type: "text", text: String(c.text).slice(0, MAX_RESULT_TEXT), ...(String(c.text).length > MAX_RESULT_TEXT ? { truncated: true } : {}) }
      : { type: c?.type }));
  }
  return out;
}
const DONE_RE = /Done selecting/i;
const OTHER_RE = /^Other[\s\r]*\(type your own\)/i;
const normTitle = (t) => String(t ?? "").replace(/\(\d+ selected\)\s+/g, "").replace(/\s\(\d+\/\d+\)$/, "").trim();

let pendingOther = null;       // text to give the next input/editor after an Other pick
const titleCount = new Map();
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const ask = (q) => new Promise(res => rl.question(q, res));

function nextToken() { return script.length ? script.shift() : null; }

/** Decide the answer for a select frame → { value } | { other } */
async function chooseSelect(ev) {
  const options = ev.options ?? [];
  const otherRow = options.find(o => OTHER_RE.test(o));
  const doneRow = options.find(o => DONE_RE.test(o) && !OTHER_RE.test(o));
  const display = options.filter(o => o !== otherRow && o !== doneRow);
  const key = normTitle(ev.title);
  titleCount.set(key, (titleCount.get(key) ?? 0) + 1);

  let token = null;
  if (interactive) {
    console.log(`\n${ev.title}`);
    options.forEach((o, i) => console.log(`  ${i}) ${o}`));
    const line = (await ask("number | o:text | d(one) > ")).trim();
    token = /^\d+$/.test(line) ? `opt:${display.indexOf(options[Number(line)])}`
      : line.startsWith("o:") ? `other:${line.slice(2)}` : line === "d" ? "done" : null;
  } else {
    token = nextToken();
  }
  if (token === "done" && doneRow) return { value: doneRow };
  if (token?.startsWith("other:") && otherRow) return { value: otherRow, other: token.slice(6) };
  if (token?.startsWith("opt:") && display[Number(token.slice(4))] !== undefined) return { value: display[Number(token.slice(4))] };
  // Default policy: Done when offered; otherwise the first option; if the same question keeps coming
  // back with no Done row (18.x multi-select inside a multi-question ask), escape through Other.
  if (doneRow) return { value: doneRow };
  if (titleCount.get(key) >= 3 && otherRow) return { value: otherRow, other: "auto answer" };
  return { value: display[0] ?? options[0] };
}

async function handle(ev) {
  record("in", ev);
  if (ev.method === "select") {
    seen.push({ k: "select", fields: Object.keys(ev).filter(f => !["type", "id", "method"].includes(f)), title: ev.title, options: ev.options });
    const c = await chooseSelect(ev);
    pendingOther = c.other ?? null;
    reply(ev.id, { value: c.value });
  } else if (ev.method === "input" || ev.method === "editor") {
    seen.push({ k: ev.method, fields: Object.keys(ev).filter(f => !["type", "id", "method"].includes(f)), title: ev.title });
    let text = pendingOther;
    pendingOther = null;
    if (text === null && interactive) text = await ask(`${ev.method}: ${ev.title}\n> `);
    if (text === null) {
      const tok = nextToken();
      text = tok?.startsWith("text:") ? tok.slice(5) : "";
    }
    reply(ev.id, { value: text });
  } else if (ev.method === "form") {
    const tokens = formTokens.splice(0);
    const { body, notes } = planFormReply(ev, tokens);
    seen.push({ k: "form", fields: Object.keys(ev).filter(f => !["type", "id", "method"].includes(f)), form: describeForm(ev), notes, replied: body ? (body.cancelled ? "cancelled" : "data") : "none" });
    if (body) reply(ev.id, body);
  } else if (ev.method === "cancel") {
    pendingOther = null;
  } else if (ev.method === "confirm") {
    reply(ev.id, { cancelled: true });
  }
}

function reply(id, body) {
  if (++responses > MAX_RESPONSES) { console.error("too many responses — giving up"); finish(1); return; }
  const frame = { type: "extension_ui_response", id, ...body };
  record("out", frame);
  send(frame);
}

// ── frame loop (serialised so interactive answers keep their order) ───────
let chain = Promise.resolve();
let askSeen = false;
let ended = false;
createInterface({ input: proc.stdout }).on("line", raw => {
  let ev;
  try { ev = JSON.parse(raw); } catch { return; }
  if (verbose && ev.type !== "message_update") console.log(`[evt] ${ev.type}${ev.method ? `/${ev.method}` : ""}${ev.toolName ? ` ${ev.toolName}` : ""}`);
  if (ev.type === "message_end" && ev.message?.role === "assistant") {
    const text = (ev.message.content ?? []).filter(c => c.type === "text").map(c => c.text).join(" ");
    if (text) console.log(`[assistant] ${text.slice(0, 300)}`);
  }
  if (ev.type === "message_end" && ev.message?.errorMessage) console.error(`[model error] ${ev.message.errorMessage}`);
  if (ev.type === "ready") { send({ type: "prompt", message: prompt }); return; }
  if (ev.type === "tool_execution_start" && ev.toolName === "ask") {
    askSeen = true;
    seen.push({ k: "tool_execution_start" });
    record("in", { type: ev.type, toolCallId: ev.toolCallId, toolName: ev.toolName, args: ev.args });
  } else if (ev.type === "tool_execution_end" && ev.toolName === "ask") {
    seen.push({ k: "tool_execution_end", isError: ev.isError });
    record("in", { type: ev.type, toolCallId: ev.toolCallId, toolName: ev.toolName, isError: ev.isError ?? false, result: slimResult(ev.result) });
    if (++asksDone >= maxAsks) chain = chain.then(() => finish(0));
  } else if (ev.type === "tool_execution_start") {
    console.log(`[other tool] ${ev.toolName}`);
  } else if (ev.type === "extension_ui_request" && DIALOG_METHODS.has(ev.method)) {
    askSeen = true;
    chain = chain.then(() => handle(ev)).catch(e => console.error("handler error:", e));
  } else if (ev.type === "agent_end") {
    chain = chain.then(() => finish(askSeen ? 0 : 1));
  }
});

setTimeout(() => { console.error("timeout"); finish(askSeen ? 0 : 1); }, timeoutMs);
setTimeout(() => { if (!askSeen) { console.error("the model has not called ask after 120s"); } }, 120_000);

function finish(code) {
  if (ended) return;
  ended = true;
  try { proc.kill(); } catch { /* already gone */ }
  rl?.close();
  mkdirSync(OUT_DIR, { recursive: true });
  const file = join(OUT_DIR, `ask-${version}-${name}.jsonl`);
  if (askSeen) writeFileSync(file, log.map(l => JSON.stringify(l)).join("\n") + "\n");
  report(askSeen ? file : null);
  process.exit(code);
}

function report(file) {
  console.log(`\n── capture summary (omp ${version}, scenario ${name}) ──`);
  const firstSelect = seen.findIndex(s => s.k === "select" || s.k === "input" || s.k === "editor" || s.k === "form");
  for (const s of seen.filter(x => x.k === "form")) {
    console.log(`form frame: ${JSON.stringify(s.form)} → reply: ${s.replied}`);
    s.notes.forEach(n => console.log(`  ! ${n}`));
  }
  if (askTimeoutConfigured) console.log("!! config.yml has an `ask.timeout` setting — restore ~/.omp/agent/config.yml from the backup when the timeout scenarios are done");
  const start = seen.findIndex(s => s.k === "tool_execution_start");
  if (firstSelect >= 0 && start >= 0) {
    console.log(`first dialog frame came ${firstSelect < start ? "BEFORE" : "AFTER"} tool_execution_start`);
  }
  const fieldSets = new Set(seen.filter(s => s.fields).map(s => `${s.k}: ${s.fields.join(",")}`));
  console.log("frame field sets:"); fieldSets.forEach(f => console.log(`  ${f}`));
  const rounds = [...titleCount].filter(([, n]) => n > 1);
  console.log(`questions: ${titleCount.size}; repeated rounds: ${rounds.map(([t, n]) => `${n}x "${t.slice(0, 40)}"`).join("; ") || "none"}`);
  console.log(`methods: ${[...new Set(seen.map(s => s.k))].join(", ")}`);
  const recommended = seen.some(s => (s.options ?? []).some(o => /\(Recommended\)/.test(o)));
  console.log(`(Recommended) suffix seen: ${recommended}`);
  console.log(file ? `saved: ${file}` : "no ask frames seen — nothing saved");
}
