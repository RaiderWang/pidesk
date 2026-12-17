/**
 * test/helpers/dom.mjs
 *
 * A real DOMParser for Node tests (linkedom, a devDependency). Only tests that
 * parse HTML import this file; shim.mjs stays free of it.
 *
 *   parseHtmlDoc(html)     → Document for `text/html`
 *   installDomParser()     → sets globalThis.DOMParser (idempotent)
 *   uninstallDomParser()   → restores whatever was there before
 */

import { DOMParser } from 'linkedom';

let saved;
let installed = false;

export function parseHtmlDoc(html) {
  return new DOMParser().parseFromString(String(html), 'text/html');
}

export function installDomParser() {
  if (installed) return;
  saved = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  Object.defineProperty(globalThis, 'DOMParser', { value: DOMParser, configurable: true, writable: true });
  installed = true;
}

export function uninstallDomParser() {
  if (!installed) return;
  if (saved) Object.defineProperty(globalThis, 'DOMParser', saved);
  else delete globalThis.DOMParser;
  installed = false;
}
