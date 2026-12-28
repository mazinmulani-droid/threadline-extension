#!/bin/sh
# Dev only: wraps extension/content.js with a tiny stand-in for chrome.storage/runtime so the real
# content script can be run inside a chatgpt.com tab for live debugging. Not part of the extension.
out="$(dirname "$0")/../tests/live-bundle.js"
{
  echo "(function (chrome) {"
  cat "$(dirname "$0")/../extension/content.js"
  echo "})((() => { const store = JSON.parse(sessionStorage.getItem('tlDebugStore') || '{}'); const persist = () => sessionStorage.setItem('tlDebugStore', JSON.stringify(store)); const ls = new Set(); return {"
  echo "  runtime: { id: 'live-debug' },"
  echo "  storage: { local: { get(k, cb) { const out = {}; for (const x of (k == null ? Object.keys(store) : [].concat(k))) if (x in store) out[x] = store[x]; setTimeout(() => cb(out), 0); }, set(o) { for (const k in o) { const old = store[k]; store[k] = o[k]; persist(); ls.forEach((f) => f({ [k]: { oldValue: old, newValue: o[k] } }, 'local')); } return Promise.resolve(); }, remove(k) { for (const x of [].concat(k)) delete store[x]; persist(); return Promise.resolve(); } },"
  echo "    onChanged: { addListener: (f) => ls.add(f), removeListener: (f) => ls.delete(f) } } }; })());"
} > "$out"
echo "$out"
