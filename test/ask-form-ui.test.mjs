/**
 * test/ask-form-ui.test.mjs
 *
 * The omp 19.x ask-form components (design/chat/ask-form*.jsx, ask-bubble.jsx) mounted
 * with the real vendored React in linkedom. Covers interaction and the state → UI rules
 * (what is disabled while pending, what is shown once settled, what is never shown).
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setLocale } from './helpers/shim.mjs';
import { installDomParser, uninstallDomParser } from './helpers/dom.mjs';
import { createReactEnv } from './helpers/react-env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FORMS = JSON.parse(readFileSync(join(HERE, 'fixtures/ask-form-19.7.json'), 'utf-8')).forms;

let env;
let answers;
let cancels;

before(() => {
  installDomParser();
  env = createReactEnv();
  env.loadJsx([
    'design/chat/ask-select.jsx', 'design/chat/ask-text-input.jsx',
    'design/chat/ask-form-blocks.jsx', 'design/chat/ask-form-deck.jsx', 'design/chat/ask-form-choice.jsx',
    'design/chat/ask-form-text.jsx', 'design/chat/ask-form.jsx', 'design/chat/ask-bubble.jsx',
  ]);
});
after(() => { env.unmount(); uninstallDomParser(); });
beforeEach(() => { answers = []; cancels = []; setLocale('en'); });

const bubble = (html, patch = {}) => ({
  ...globalThis.AskModel.buildFromForm({ id: 'f1' }, globalThis.AskFormParse.parse(html), '10:00'),
  ...patch,
});
const show = (html, patch) => {
  const msg = bubble(html, patch);
  env.render(env.React.createElement(globalThis.AskBubble, {
    msg, idx: 0, onAnswer: (id, p) => answers.push([id, p]), onCancel: (id) => cancels.push(id),
  }));
  return msg;
};
const button = (label) => env.q('button').find(b => b.textContent === label);
const lastDraft = () => answers.at(-1)[1].formDraft;

describe('AskFormBody — choices', () => {
  it('renders no empty question header when the frame has no title', () => {
    show(FORMS.radio);
    assert.equal(env.q('.ask-question').length, 0);
    assert.equal(env.q('.ask-form-section-title')[0].textContent, 'Which database?');
  });

  it('radio: starts on the preselected option, picking another submits it', () => {
    show(FORMS.radio);
    const radios = env.q('input[type=radio]');
    assert.deepEqual(radios.map(r => r.checked), [true, false, false, false], 'pg preselected; last is Other');
    env.click(radios[1]);
    env.click(button('Submit'));
    assert.deepEqual(answers.map(a => a[0]), ['f1']);
    assert.equal(lastDraft().values[0], 'mysql');
    assert.equal(lastDraft().others[0].active, false);
  });

  it('radio "Other": typing activates it, clears the preset and travels in the draft', () => {
    show(FORMS.radio);
    env.type(env.q('input[type=text]')[0], 'Oracle');
    env.click(button('Submit'));
    assert.equal(lastDraft().values[0], null);
    assert.deepEqual(lastDraft().others[0], { active: true, text: 'Oracle' });
  });

  it('checkbox group toggles values into an array', () => {
    show(FORMS.checkbox);
    const boxes = env.q('input[type=checkbox]');
    env.click(boxes[0]); // auth
    env.click(boxes[1]); // cache off (was preselected)
    env.click(boxes[2]); // queue
    env.click(button('Submit'));
    assert.deepEqual(lastDraft().values[0], ['auth', 'queue']);
  });

  it('a lone checkbox toggles a string, not an array', () => {
    show('<form><label><input type="checkbox" name="agree" value="yes"> I agree</label></form>');
    env.click(env.q('input[type=checkbox]')[0]);
    env.click(button('Submit'));
    assert.equal(lastDraft().values[0], 'yes');
  });

  it('"Other" row: a <label> labels only the radio/checkbox, the text box is a sibling', () => {
    for (const html of [FORMS.radio, FORMS.checkbox]) {
      show(html);
      const row = env.q('.ask-form-other')[0];
      assert.equal(row.localName, 'div');
      for (const label of env.q('label')) {
        assert.ok(label.querySelectorAll('input').length <= 1, 'a label wraps at most one control');
      }
      assert.ok(env.q('.ask-form-other-pick input').length === 1);
      assert.ok(row.querySelector('input[type=text]').getAttribute('aria-label'));
    }
  });

  it('checkbox "Other": typing keeps the box checked and adds the text to the array', () => {
    show(FORMS.checkbox);
    env.type(env.q('input[type=text]')[0], 'Search');
    env.type(env.q('input[type=text]')[0], 'Search2');
    assert.equal(env.q('.ask-form-other-pick input')[0].checked, true, 'typing activates and never unchecks');
    env.click(button('Submit'));
    assert.deepEqual(lastDraft().others[0], { active: true, text: 'Search2' });
  });

  it('a `disabled selected` placeholder stays shown as unselected: UI and draft agree', () => {
    show('<form><select name="env" required><option disabled selected>-- Pick --</option><option value="dev">Dev</option></select></form>');
    const select = env.q('select')[0];
    const shown = Array.from(select.querySelectorAll('option')).find(o => o.hasAttribute('selected') || o.selected);
    assert.equal(select.querySelectorAll('option')[0].getAttribute('value'), '', 'placeholder gets value ""');
    assert.ok(shown === undefined || shown.textContent === '-- Pick --', 'Dev is not the displayed choice');
    env.click(button('Submit'));
    assert.equal(answers.length, 0, 'required and nothing chosen: blocked');
    env.choose(select, 'dev');
    env.click(button('Submit'));
    assert.equal(lastDraft().values[0], 'dev');
  });

  it('a non-required placeholder select submits nothing for that field', () => {
    const html = '<form><select name="env"><option disabled selected>-- Pick --</option><option value="dev">Dev</option></select></form>';
    show(html);
    env.click(button('Submit'));
    assert.equal(lastDraft().values[0], null);
    assert.deepEqual(globalThis.AskFormAnswer.buildData(globalThis.AskFormParse.parse(html), lastDraft()), {});
  });

  it('<select multiple> is drawn as checkboxes and never offers Other', () => {
    show('<form><select name="s" multiple><option>A</option><option>B</option></select></form>');
    assert.equal(env.q('select').length, 0);
    assert.equal(env.q('input[type=checkbox]').length, 2);
    assert.equal(env.q('.ask-form-other').length, 0);
  });
});

describe('AskFormBody — validation and text', () => {
  it('a required placeholder select blocks submit and shows a localised error; fixing it submits', () => {
    show(FORMS.mixed);
    env.click(button('Submit'));
    assert.equal(answers.length, 0, 'nothing sent');
    assert.equal(env.q('.ask-form-error').length, 1);
    assert.equal(env.q('.ask-form-error')[0].textContent, 'Required');
    env.choose(env.q('select')[0], 'dev');
    assert.equal(env.q('.ask-form-error').length, 0, 'error clears live once fixed');
    env.click(button('Submit'));
    assert.equal(answers.length, 1);
    assert.equal(lastDraft().values[0], 'dev');
  });

  it('errors follow the locale (zh-CN)', () => {
    setLocale('zh-CN');
    try {
      show(FORMS.mixed);
      env.click(button('提交'));
      assert.equal(env.q('.ask-form-error')[0].textContent, '必填项');
    } finally {
      setLocale('en');
    }
  });

  it('number bounds are enforced client-side', () => {
    show('<form><input type="number" name="n" min="1" max="5" value="9"></form>');
    env.click(button('Submit'));
    assert.equal(answers.length, 0);
    assert.equal(env.q('.ask-form-error')[0].textContent, 'Must be at most 5');
  });

  it('password input is masked and autocomplete is off', () => {
    show('<form><label>Token <input type="password" name="t"></label></form>');
    const input = env.q('input')[0];
    assert.equal(input.getAttribute('type'), 'password');
    // linkedom keeps React's camelCase attribute name; browsers lower-case it.
    assert.equal(input.getAttribute('autocomplete') ?? input.getAttribute('autoComplete'), 'off');
  });

  it('Ctrl/Cmd+Enter submits; plain Enter does not', () => {
    show('<form><label>Name <input name="n"></label></form>');
    const input = env.q('input')[0];
    env.type(input, 'Ada');
    env.key(input, 'Enter');
    assert.equal(answers.length, 0);
    env.key(input, 'Enter', { ctrlKey: true });
    assert.equal(answers.length, 1);
    assert.equal(lastDraft().values[0], 'Ada');
  });

  it('Ctrl+Enter while an IME is composing does not submit', () => {
    show('<form><label>Name <input name="n"></label></form>');
    env.key(env.q('input')[0], 'Enter', { ctrlKey: true, isComposing: true });
    assert.equal(answers.length, 0);
  });
});

describe('AskFormBody — states', () => {
  it('pending: every control and both buttons are disabled', () => {
    show(FORMS.mixed, { state: 'pending' });
    assert.ok(env.q('input, select, textarea').every(n => n.hasAttribute('disabled')));
    assert.ok(env.q('button').every(n => n.hasAttribute('disabled')));
    env.click(button('Submit'));
    assert.equal(answers.length, 0);
  });

  it('answered: shows only the summary; a password is hidden, never its value', () => {
    show(FORMS.mixed, {
      state: 'answered', answered: true,
      summary: [
        { label: 'Environment', values: ['Production'], masked: false, empty: false },
        { label: 'Token', values: [], masked: true, empty: false },
        { label: 'Notes', values: [], masked: false, empty: true },
      ],
    });
    assert.equal(env.q('input, select, textarea, button').length, 0);
    const text = env.text();
    assert.ok(text.includes('Production'));
    assert.ok(text.includes('(hidden)'));
    assert.ok(text.includes('(no answer)'));
  });

  it('cancelled: the body disappears (the header chip says cancelled)', () => {
    show(FORMS.radio, { state: 'cancelled', cancelled: true });
    assert.equal(env.q('input, button').length, 0);
    assert.ok(env.text().includes('cancelled'));
  });

  it('Cancel button reports the bubble id', () => {
    show(FORMS.radio);
    env.click(button('Cancel'));
    assert.deepEqual(cancels, ['f1']);
  });

  it('switching to a new request id resets the draft to that form\'s defaults', () => {
    show(FORMS.radio);
    env.click(env.q('input[type=radio]')[2]); // sqlite
    const next = bubble(FORMS.radio, { id: 'f2' });
    env.update(env.React.createElement(globalThis.AskBubble, { msg: next, idx: 0, onAnswer: (i, p) => answers.push([i, p]), onCancel: () => {} }));
    env.click(button('Submit'));
    assert.equal(answers.at(-1)[0], 'f2');
    assert.equal(lastDraft().values[0], 'pg');
  });
});

describe('AskFormBody — cards and blocks', () => {
  it('cards-only form: Yes/No/Skip per card, all skipped by default, a "skip all" submit', () => {
    show(FORMS.deck);
    assert.ok(env.text().includes('Deploy to staging?'));
    assert.ok(!env.text().includes('not supported'));
    assert.equal(env.q('input, select, textarea').length, 0);
    assert.deepEqual(env.q('.ask-form-card-actions button').map(b => b.textContent),
      ['Ship it', 'Hold', 'Skip', 'Ship it', 'Hold', 'Skip']);
    assert.deepEqual(env.q('.ask-form-card-actions button').map(b => b.getAttribute('aria-pressed')),
      ['false', 'false', 'true', 'false', 'false', 'true']);
    env.click(button('Submit (skip all)'));
    assert.equal(answers.length, 1);
    assert.deepEqual(lastDraft().cards, { 0: null, 1: null });
  });

  it('only Skip carries the neutral modifier, so the accent is left to real Yes/No answers', () => {
    show(FORMS.deck);
    const skips = env.q('.ask-form-card-actions button').filter(b => b.classList.contains('ask-card-skip'));
    assert.deepEqual(skips.map(b => b.textContent), ['Skip', 'Skip']);
    const btns = env.q('.ask-form-card-actions button');
    env.click(btns[0]);
    const after = env.q('.ask-form-card-actions button');
    assert.ok(after[0].classList.contains('selected') && !after[0].classList.contains('ask-card-skip'));
    assert.ok(!after[2].classList.contains('selected'), 'Skip drops its selected look once answered');
  });

  it('picking a verdict records it, re-clicking returns to skip, and the submit label follows', () => {
    show(FORMS.deck);
    const btns = () => env.q('.ask-form-card-actions button');
    env.click(btns()[0]); // card 1: Ship it
    env.click(btns()[4]); // card 2: Hold
    assert.ok(button('Submit') && !button('Submit (skip all)'), 'a verdict makes it a real submit');
    env.click(btns()[4]); // Hold again → skip
    assert.ok(button('Submit') && !button('Submit (skip all)'), 'card 1 is still answered');
    env.click(btns()[0]); // Ship it again → skip: nothing answered any more
    assert.ok(button('Submit (skip all)'));
    env.click(btns()[0]);
    env.click(btns()[4]);
    env.click(button('Submit'));
    assert.deepEqual(lastDraft().cards, { 0: true, 1: false });
  });

  it('editing a field keeps the card verdicts (and the reverse)', () => {
    show(FORMS.deckMixed);
    env.click(button('Yes'));
    const input = env.q('input')[0];
    env.type(input, 'hello');
    env.click(button('Submit'));
    assert.equal(lastDraft().cards[0], true, 'card survived the field edit');
    assert.equal(lastDraft().values[0], 'hello');
  });

  it('cards are locked while pending and an unnamed card has no buttons', () => {
    show(FORMS.deck, { state: 'pending' });
    assert.ok(env.q('.ask-form-card-actions button').every(b => b.disabled));
    show('<form><booldeck><card>no name</card><card name="a">A?</card></booldeck></form>');
    assert.equal(env.q('.ask-form-card').length, 1);
  });

  it('a settled card form shows its summary with skipped cards marked', () => {
    const b = bubble(FORMS.deck);
    const summary = globalThis.AskFormAnswer.summarize(b.form, { ...globalThis.AskFormAnswer.defaultDraft(b.form), cards: { 0: true, 1: null } });
    show(FORMS.deck, { state: 'answered', answered: true, summary });
    assert.ok(env.text().includes('Ship it'));
    assert.ok(env.text().includes('(skipped)'));
    assert.ok(!env.text().includes('(no answer)'));
  });

  it('a timed-out form: badge, defaults summary when submitted, "no answer" otherwise', () => {
    const b = bubble(FORMS.radio);
    const summary = globalThis.AskFormAnswer.summarize(b.form, globalThis.AskFormAnswer.defaultDraft(b.form));
    show(FORMS.radio, { state: 'timedOut', timedOut: true, submitted: true, summary });
    assert.ok(env.text().includes('timed out'));
    assert.ok(env.text().includes('submitted with the default values'));
    assert.ok(env.text().includes('PostgreSQL'));
    assert.equal(env.q('input, button').length, 0, 'no controls once settled');
    show(FORMS.radio, { state: 'timedOut', timedOut: true, submitted: false, summary: null });
    assert.ok(env.text().includes('no answer was given'));
    setLocale('zh-CN');
    show(FORMS.radio, { state: 'timedOut', timedOut: true, submitted: true, summary });
    assert.ok(env.text().includes('已超时'));
    assert.ok(env.text().includes('已按默认值提交'));
  });

  it('an open form with a timeout shows a static hint in whole seconds', () => {
    show(FORMS.radio, { timeout: 30000 });
    assert.ok(env.text().includes('Times out after 30s'));
    show(FORMS.radio, { timeout: 1500 });
    assert.ok(env.text().includes('Times out after 2s'));
    show(FORMS.radio, { timeout: null });
    assert.ok(!env.text().includes('Times out'));
  });

  it('shows inline data:image only; remote and file images become a text placeholder', () => {
    show(FORMS.unsafe);
    const imgs = env.q('img');
    assert.equal(imgs.length, 1);
    assert.ok(imgs[0].getAttribute('src').startsWith('data:image/png'));
    assert.ok(env.text().includes('[image: remote]'));
  });

  it('agent text is rendered as text: no script, no link, no injected element', () => {
    show('<form><p>x<img src=x onerror=alert(1)><b>bold</b></p><label>N <input name="n"></label><svg><circle/></svg></form>');
    assert.equal(env.q('script').length, 0);
    assert.equal(env.q('a').length, 0);
    assert.equal(env.q('svg').length, 0);
    assert.equal(env.q('[onerror]').length, 0);
  });
});

