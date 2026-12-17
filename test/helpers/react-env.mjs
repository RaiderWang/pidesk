/**
 * test/helpers/react-env.mjs
 *
 * Mounts the app's real (vendored) React + Babel-transformed .jsx files into a
 * linkedom document so component behaviour can be tested without a browser.
 * Import AFTER './shim.mjs' (it supplies `window = globalThis`, i18n, …).
 *
 *   const env = createReactEnv();
 *   env.loadJsx(['design/chat/ask-form.jsx', …]);   // order = src/index.html order
 *   env.render(React.createElement(Component, props));
 *   env.q('input[type=radio]'); env.click(node); env.type(input, 'text'); env.key(node, 'Enter', { ctrlKey: true });
 *
 * Only for tests that need a rendered tree; keep logic tests on the pure modules.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseHTML } from 'linkedom';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../../src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf-8');

let booted = null;

function boot() {
  if (booted) return booted;
  const { window: w, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const k of ['document', 'navigator', 'HTMLElement', 'HTMLIFrameElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'Element', 'Text']) {
    if (w[k] !== undefined) Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true });
  }
  globalThis.location = { protocol: 'http:', href: 'http://localhost/', host: 'localhost', hostname: 'localhost' };
  globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // React feature-detects `'oninput' in document`; without it, it falls back to the IE9
  // polyfill (no onChange from `input` events, and keydown dereferences a null active element).
  Object.defineProperty(document, 'oninput', { value: null, configurable: true, writable: true });
  globalThis.Icon = () => null; // design/ui/icons.jsx is not part of these tests
  const quiet = console.info;
  console.info = () => {}; // React prints a devtools hint on load
  for (const f of ['react.development.js', 'react-dom.development.js', 'babel.min.js']) new Function(read(f)).call(globalThis);
  console.info = quiet;
  booted = { document, React: globalThis.React, ReactDOM: globalThis.ReactDOM, Babel: globalThis.Babel };
  return booted;
}

export function createReactEnv() {
  const { document, React, ReactDOM, Babel } = boot();
  const rootEl = document.getElementById('root');
  const root = ReactDOM.createRoot(rootEl);
  const act = (fn) => React.act(() => { fn(); });
  const q = (sel) => Array.from(document.querySelectorAll(sel));

  const fire = (node, type, props = {}) => act(() => {
    const ev = new globalThis.Event(type, { bubbles: true, cancelable: true });
    Object.assign(ev, props);
    node.dispatchEvent(ev);
  });

  let generation = 0;
  const mount = (element) => act(() => root.render(React.createElement(React.Fragment, { key: generation }, element)));

  return {
    React, document, q, act,
    loadJsx(files) {
      for (const f of files) new Function(Babel.transform(read(f), { presets: ['react'] }).code).call(globalThis);
    },
    /** Mount `element` fresh: the previous tree (and all its component state) is discarded. */
    render(element) { generation++; mount(element); },
    /** Re-render in place: component state survives (props change only). */
    update(element) { mount(element); },
    html: () => rootEl.innerHTML,
    text: () => rootEl.textContent,
    click: (node) => fire(node, 'click'),
    key: (node, key, extra = {}) => fire(node, 'keydown', { key, ...extra }),
    /** Set a text control's value the way a user does (via the native setter React does not wrap). */
    type(node, value) {
      // Bypass React's value tracker (an own property on the node) via the prototype's setter,
      // otherwise React sees "no change" and skips onChange.
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')?.set;
      act(() => { (setter ?? ((v) => { node.value = v; })).call(node, value); });
      fire(node, 'input');
    },
    /** Choose a <select> option by value (linkedom's select.value has no setter: mark the option). */
    choose(select, value) {
      act(() => {
        for (const o of Array.from(select.querySelectorAll('option'))) {
          if (o.getAttribute('value') === value) o.setAttribute('selected', '');
          else o.removeAttribute('selected');
        }
      });
      fire(select, 'change');
    },
    unmount() { act(() => root.unmount()); },
  };
}
