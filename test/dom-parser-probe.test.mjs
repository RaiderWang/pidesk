/**
 * test/dom-parser-probe.test.mjs
 *
 * Pins the linkedom behaviours the ask-form parser relies on, so a linkedom
 * upgrade (or a divergence from the browser DOM) is caught here first. The
 * parser only uses childNodes / nodeType / localName / getAttribute /
 * hasAttribute / textContent / querySelectorAll / closest.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseHtmlDoc } from './helpers/dom.mjs';

describe('linkedom DOMParser probe', () => {
  // linkedom adds no <html>/<body> around a bare fragment (documentElement is the FIRST
  // element, not <html>), browsers always do. The document node itself is the one root that
  // works in both, so the parser walks `form ?? document` — never body/documentElement.
  it('a bare fragment is fully reachable from the document node', () => {
    const doc = parseHtmlDoc('<p>Pick</p><input type="radio" name="a" value="1">');
    const root = doc.querySelector('form') ?? doc;
    assert.equal(root.querySelectorAll('input').length, 1);
    assert.deepEqual([...root.childNodes].map(n => n.nodeName.toLowerCase()), ['p', 'input']);
  });

  it('a wrapped document is reachable from the document node too', () => {
    const doc = parseHtmlDoc('<html><body><p>x</p><input name="a"></body></html>');
    assert.equal(doc.querySelectorAll('input').length, 1);
  });

  it('keeps custom <booldeck>/<card> elements with lower-case localName and attributes', () => {
    const doc = parseHtmlDoc('<form><booldeck yes="Ship" no="Hold"><card name="go"><p>Go?</p></card></booldeck></form>');
    const deck = doc.querySelector('booldeck');
    assert.ok(deck);
    assert.equal(deck.localName, 'booldeck');
    assert.equal(deck.getAttribute('yes'), 'Ship');
    const cards = deck.querySelectorAll('card');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].getAttribute('name'), 'go');
  });

  it('exposes label[for], closest() and boolean attributes', () => {
    const doc = parseHtmlDoc(
      '<form><label for="x">Name</label><input id="x" name="n" required>'
      + '<label><input type="checkbox" name="c" checked disabled> Opt</label></form>',
    );
    assert.equal(doc.querySelector('label').getAttribute('for'), 'x');
    assert.equal(doc.querySelector('#x').hasAttribute('required'), true);
    const box = doc.querySelector('input[type=checkbox]');
    assert.equal(box.hasAttribute('checked'), true);
    assert.equal(box.hasAttribute('disabled'), true);
    assert.equal(box.closest('label').localName, 'label');
  });

  it('textContent of <textarea> / <option> is readable', () => {
    const doc = parseHtmlDoc('<textarea name="t">hello</textarea><select name="s"><option>A b</option></select>');
    assert.equal(doc.querySelector('textarea').textContent, 'hello');
    assert.equal(doc.querySelector('option').textContent, 'A b');
  });

  it('does not throw on unclosed / malformed markup', () => {
    assert.doesNotThrow(() => parseHtmlDoc('<form><fieldset><legend>L<input name="a"><p>x<div>y'));
  });
});
