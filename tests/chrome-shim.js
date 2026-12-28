/*
 * Test-only shim. Provides the tiny part of the extension API that content.js uses
 * (runtime.id, storage.local, storage.onChanged) and forces the navigator's Shadow DOM
 * open so the tests can inspect it. None of this ships in the extension.
 */
(() => {
  const store = {};
  const listeners = new Set();
  const local = {
    get(key, cb) {
      const out = {};
      const keys = key == null ? Object.keys(store) : Array.isArray(key) ? key : [key];
      for (const k of keys) if (k in store) out[k] = JSON.parse(store[k]);
      setTimeout(() => cb(out), 0);
    },
    set(obj) {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { oldValue: store[k] ? JSON.parse(store[k]) : undefined, newValue: v };
        store[k] = JSON.stringify(v);
      }
      listeners.forEach((fn) => fn(changes, 'local'));
      return Promise.resolve();
    },
    remove(key) {
      for (const k of Array.isArray(key) ? key : [key]) { delete store[k]; listeners.forEach((fn) => fn({ [k]: { newValue: undefined } }, 'local')); }
      return Promise.resolve();
    }
  };
  window.chrome = window.chrome || {};
  window.chrome.runtime = { id: 'test-extension-id' };
  window.chrome.storage = {
    local,
    onChanged: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) }
  };
  window.__testStore = store;

  const orig = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    if (this.localName === 'threadline-root') init = { ...init, mode: 'open' };
    return orig.call(this, init);
  };
})();
