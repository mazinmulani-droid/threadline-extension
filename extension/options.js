'use strict';

const scanBox = document.getElementById('scan');
const gapsBox = document.getElementById('gaps');
const rememberBox = document.getElementById('remember');
const forgetBtn = document.getElementById('forget');
const memoryCount = document.getElementById('memory-count');

async function rememberedKeys() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all).filter((k) => k.startsWith('tl3:') || k.startsWith('tl2:') || k.startsWith('chat:'));
}

async function showMemoryCount() {
  const n = (await rememberedKeys()).length;
  memoryCount.textContent = n === 0 ? 'No chats remembered.' : n === 1 ? '1 chat remembered on this computer.' : n + ' chats remembered on this computer.';
  forgetBtn.disabled = n === 0;
}

async function forgetAll() {
  const keys = await rememberedKeys();
  if (keys.length) await chrome.storage.local.remove(keys);
  await showMemoryCount();
}
const resetBtn = document.getElementById('reset');
const resetStatus = document.getElementById('reset-status');

async function readPrefs() {
  const { prefs } = await chrome.storage.local.get('prefs');
  return prefs && typeof prefs === 'object' ? prefs : {};
}

async function setPref(name, value) {
  const prefs = await readPrefs();
  prefs[name] = value;
  await chrome.storage.local.set({ prefs });
}

scanBox.addEventListener('change', () => setPref('autoScan', scanBox.checked));
gapsBox.addEventListener('change', () => setPref('fillGaps', gapsBox.checked));
rememberBox.addEventListener('change', async () => {
  await setPref('remember', rememberBox.checked);
  if (!rememberBox.checked) await forgetAll();
});
forgetBtn.addEventListener('click', forgetAll);

resetBtn.addEventListener('click', async () => {
  // Keep behaviour settings; reset only where and how the panel sits.
  const prefs = await readPrefs();
  const keep = {};
  if (typeof prefs.autoScan === 'boolean') keep.autoScan = prefs.autoScan;
  if (typeof prefs.fillGaps === 'boolean') keep.fillGaps = prefs.fillGaps;
  if (typeof prefs.remember === 'boolean') keep.remember = prefs.remember;
  await chrome.storage.local.set({ prefs: keep });
  resetStatus.textContent = 'Layout reset. Open ChatGPT tabs update right away.';
});

(async () => {
  const prefs = await readPrefs();
  scanBox.checked = prefs.autoScan !== false;
  gapsBox.checked = prefs.fillGaps !== false;
  rememberBox.checked = prefs.remember !== false;
  await showMemoryCount();
})();
