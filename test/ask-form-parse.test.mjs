/**
 * test/ask-form-parse.test.mjs
 *
 * AskFormParse: omp 19.x `ask` form HTML → AST. DOM comes from linkedom
 * (test/helpers/dom.mjs); production uses the browser DOMParser.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseHtmlDoc, installDomParser, uninstallDomParser } from './helpers/dom.mjs';

const require = createRequire(import.meta.url);
const P = require('../src/app/ask-form-parse.js');
const S = require('../src/app/ask-form-spans.js');
const HERE = dirname(fileURLToPath(import.meta.url));
const FORMS = JSON.parse(readFileSync(join(HERE, 'fixtures/ask-form-19.7.json'), 'utf-8')).forms;

const parse = (html) => P.parse(html, { parseHtml: parseHtmlDoc });
const text = (spans) => S.spansText(spans);

describe('AskFormParse — input guard and DOMParser source', () => {
  it('rejects non-string / blank html', () => {
    for (const bad of [undefined, null, 42, {}, '', '   ']) {
      assert.throws(() => parse(bad), /non-empty string/);
    }
  });

  it('defaults to the global DOMParser, and throws when there is none', () => {
    assert.throws(() => P.parse('<form><input name="a"></form>'), TypeError);
    installDomParser();
    try {
      assert.equal(P.parse('<form><input name="a"></form>').fields.length, 1);
    } finally {
      uninstallDomParser();
    }
  });
});

describe('AskFormParse — choice fields', () => {
  it('groups radios by name; label wraps the option; legend titles the section', () => {
    const f = parse(FORMS.radio);
    assert.equal(f.fields.length, 1);
    const db = f.fields[0];
    assert.deepEqual({ kind: db.kind, name: db.name, multi: db.multi, select: db.select }, { kind: 'choice', name: 'db', multi: false, select: false });
    assert.deepEqual(db.options.map(o => [o.value, text(o.label), o.checked]), [['pg', 'PostgreSQL', true], ['mysql', 'MySQL', false], ['sqlite', 'SQLite', false]]);
    assert.equal(text(f.sections[0].title), 'Which database?');
    assert.equal(f.sections[0].fieldset, true);
  });

  it('derives `other` from the group: 2+ options and none already "Other…"', () => {
    assert.equal(parse(FORMS.radio).fields[0].other, true);
    const withOther = parse('<form><label><input type="radio" name="a" value="1"> One</label><label><input type="radio" name="a" value="o"> Other: something</label></form>');
    assert.equal(withOther.fields[0].other, false);
    const single = parse('<form><label><input type="radio" name="a" value="1"> One</label></form>');
    assert.equal(single.fields[0].other, false, 'one option → no Other');
  });

  it('checkbox group is multi; a lone checkbox is multi but not an array choice', () => {
    const f = parse(FORMS.checkbox);
    assert.equal(f.fields[0].multi, true);
    assert.equal(f.fields[0].options.find(o => o.checked).value, 'cache');
    const lone = parse('<form><label><input type="checkbox" name="agree" value="yes"> I agree</label></form>').fields[0];
    assert.equal(lone.multi, true);
    assert.equal(lone.options.length, 1);
  });

  it('radio/checkbox attribute defaults: value → "on"; label falls back to value', () => {
    const f = parse('<form><input type="checkbox" name="c"><input type="radio" name="r" value="v"></form>');
    assert.equal(f.fields[0].options[0].value, 'on');
    assert.equal(text(f.fields[1].options[0].label), 'v');
  });

  it('<select>: selected wins, else first enabled; option value falls back to text; no Other', () => {
    const a = parse('<form><select name="s"><option disabled>X</option><option>B b</option><option selected value="c">C</option></select></form>').fields[0];
    assert.equal(a.select, true);
    assert.equal(a.other, false);
    assert.deepEqual(a.options.map(o => [o.value, o.checked, o.disabled]), [['X', false, true], ['B b', false, false], ['c', true, false]]);
    const b = parse('<form><select name="s"><option disabled>X</option><option>B</option></select></form>').fields[0];
    assert.equal(b.options.find(o => o.checked).value, 'B', 'first enabled preselected');
  });

  it('<select multiple> does not preselect and stays multi', () => {
    const f = parse('<form><select name="s" multiple><option>A</option><option>B</option></select></form>').fields[0];
    assert.equal(f.multi, true);
    assert.equal(f.options.some(o => o.checked), false);
  });

  it('merges `required` across a group and keeps option-level disabled', () => {
    const f = parse('<form><input type="radio" name="r" value="a"><input type="radio" name="r" value="b" required disabled></form>').fields[0];
    assert.equal(f.required, true);
    assert.equal(f.options[1].disabled, true);
  });
});

describe('AskFormParse — text fields, labels, hidden', () => {
  it('collects hidden inputs and does not make fields of them (nor of buttons)', () => {
    const f = parse('<form><input type="hidden" name="t" value="1"><input type="submit" name="go"><button name="b">x</button><input name="a"></form>');
    assert.deepEqual(f.hidden, [['t', '1']]);
    assert.deepEqual(f.fields.map(x => x.name), ['a']);
  });

  it('input type defaults to text; number carries min/max; textarea keeps content and rows', () => {
    const f = parse(FORMS.mixed);
    const by = Object.fromEntries(f.fields.map(x => [x.name, x]));
    assert.equal(by.replicas.type, 'number');
    assert.deepEqual([by.replicas.min, by.replicas.max, by.replicas.value], [1, 5, '2']);
    assert.equal(by.notes.multiline, true);
    assert.equal(by.notes.rows, 4);
    assert.equal(by.notes.placeholder, 'anything else');
    assert.equal(by.token.type, 'password');
    assert.equal(parse('<form><input name="x"></form>').fields[0].type, 'text');
  });

  it('label resolution: wrapping label, label[for], aria-label, then the name', () => {
    const f = parse('<form><label>Wrapped <input name="w"></label><label for="d">Detached</label><input id="d" name="d"><input name="a" aria-label="Aria"><input name="some_name"></form>');
    assert.deepEqual(f.fields.map(x => text(x.label)), ['Wrapped', 'Detached', 'Aria', 'some name']);
  });

  it('skips unnamed controls — they ask nothing', () => {
    const f = parse('<form><input type="radio" value="a"><input></form>');
    assert.equal(f.fields.length, 0);
  });

  it('textarea drops a single leading newline', () => {
    assert.equal(parse('<form><textarea name="t">\nhello</textarea></form>').fields[0].value, 'hello');
  });
});

describe('AskFormParse — blocks, sections, safety', () => {
  it('reads a form from a bare fragment (no <form>, no <html>)', () => {
    const f = parse('<p>Pick one</p><label><input type="radio" name="a" value="1"> A</label><label><input type="radio" name="a" value="2"> B</label>');
    assert.equal(f.fields.length, 1);
    assert.equal(f.sections[0].blocks[0].kind, 'text');
  });

  it('keeps list / pre / mermaid / plain table, drops controls-free svg markup', () => {
    const f = parse('<form><ul><li>one</li><li><b>two</b></li></ul><pre>  code\n</pre><pre class="mermaid">graph TD; A-->B</pre>'
      + '<table><tr><th>H</th></tr><tr><td>c</td></tr></table><svg aria-label="chart"><circle/></svg><input name="a"></form>');
    const kinds = f.sections[0].blocks.map(b => b.kind);
    assert.deepEqual(kinds, ['list', 'pre', 'mermaid', 'table', 'svg', 'field']);
    const [list, pre, mermaid, table, svg] = f.sections[0].blocks;
    assert.deepEqual(list.items.map(text), ['one', 'two']);
    assert.equal(pre.text, '  code');
    assert.equal(mermaid.source, 'graph TD; A-->B');
    assert.deepEqual([table.headerRows, table.rows.length], [1, 2]);
    assert.deepEqual(svg, { kind: 'svg', alt: 'chart' }, 'no markup kept');
  });

  it('table header rows: <thead> and all-<th> rows count; an empty <tr> does not', () => {
    const headerRows = (html) => parse(`<form>${html}<input name="a"></form>`).sections[0].blocks.find(b => b.kind === 'table').headerRows;
    assert.equal(headerRows('<table><thead><tr><td>H</td></tr></thead><tbody><tr><td>c</td></tr></tbody></table>'), 1);
    assert.equal(headerRows('<table><tr></tr><tr><td>c</td></tr></table>'), 0, 'an empty row is not a header');
    assert.equal(headerRows('<table><tr><th>A</th></tr><tr><th>B</th></tr><tr><td>c</td></tr></table>'), 2);
  });

  it('a table containing controls is walked as flow; its fields keep names and values', () => {
    const f = parse('<form><table><tr><td>Env</td><td><label><input type="radio" name="e" value="a"> A</label></td><td><label><input type="radio" name="e" value="b"> B</label></td></tr></table></form>');
    assert.equal(f.fields.length, 1);
    assert.deepEqual(f.fields[0].options.map(o => o.value), ['a', 'b']);
  });

  it('ignores <script>/<style>, drops event attributes and flattens <a> (no href survives)', () => {
    const f = parse(FORMS.unsafe);
    const json = JSON.stringify(f);
    assert.ok(!json.includes('alert(1)'));
    assert.ok(!json.includes('onclick'));
    assert.ok(!json.includes('evil.example/x'), 'href dropped');
    const textBlock = f.sections[0].blocks.find(b => b.kind === 'text');
    assert.equal(text(textBlock.spans), 'See docs');
  });

  it('images keep src; isInlineImage only trusts data:image/', () => {
    const images = parse(FORMS.unsafe).sections[0].blocks.filter(b => b.kind === 'image');
    assert.deepEqual(images.map(i => P.isInlineImage(i.src)), [false, true]);
    assert.equal(P.isInlineImage('data:text/html;base64,AAAA'), false);
    assert.equal(P.isInlineImage('file:///etc/passwd'), false);
    assert.equal(P.isInlineImage(undefined), false);
  });

  it('nested fieldsets stay in the outer section; a legend becomes a heading', () => {
    const f = parse('<form><fieldset><legend>Outer</legend><fieldset><legend>Inner</legend><input name="a"></fieldset></fieldset></form>');
    assert.equal(f.sections.length, 1);
    assert.equal(text(f.sections[0].title), 'Outer');
    assert.ok(f.sections[0].blocks.some(b => b.kind === 'text' && b.heading && text(b.spans) === 'Inner'));
  });

  it('inline emphasis survives in text spans', () => {
    const f = parse('<form><p>Use <code>npm</code> and <strong>care</strong></p><input name="a"></form>');
    const spans = f.sections[0].blocks[0].spans;
    assert.deepEqual(spans.map(s => s.style), [undefined, 'code', undefined, 'strong']);
  });

  it('does not throw on malformed markup', () => {
    assert.doesNotThrow(() => parse('<form><fieldset><legend>L<input name="a"><p>x<div>y'));
  });
});

describe('AskFormParse — <booldeck> and isAnswerable', () => {
  it('collects cards (text only, never controls) with deck/card yes-no labels', () => {
    const f = parse(FORMS.deck);
    assert.equal(f.fields.length, 0);
    assert.deepEqual(f.cards.map(c => [c.name, c.yes, c.no]), [['go1', 'Ship it', 'Hold'], ['go2', 'Ship it', 'Hold']]);
    assert.equal(text(f.cards[0].blocks[0].spans), 'Deploy to staging?');
    const own = parse('<form><booldeck><card name="c" yes="Y!"><input name="leak">Q</card></booldeck></form>');
    assert.equal(own.cards[0].yes, 'Y!');
    assert.equal(own.cards[0].no, 'No');
    assert.equal(own.fields.length, 0, 'controls inside a card are dropped');
  });

  it('isAnswerable: a named field or a named card — not hidden-only or empty', () => {
    assert.equal(P.isAnswerable(parse(FORMS.radio)), true);
    assert.equal(P.isAnswerable(parse(FORMS.deck)), true, 'a cards-only form is answerable');
    assert.equal(P.isAnswerable(parse('<form><input type="hidden" name="h" value="1"></form>')), false);
    assert.equal(P.isAnswerable(parse('<form><booldeck><card>no name</card></booldeck></form>')), false);
    assert.equal(P.isAnswerable(parse('<p>just text</p>')), false);
  });
});
