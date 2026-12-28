/*
 * Threadline — service worker.
 *
 * Event-driven only: Chrome starts it for a toolbar click or an install/update, and stops it
 * again when idle. It makes no network requests, reads no page content and keeps no state.
 * The navigator itself is a content script declared in the manifest for chatgpt.com only.
 */
'use strict';

function isChatGptUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'chatgpt.com';
  } catch {
    return false;
  }
}

/* Earlier versions registered the content script dynamically; remove those registrations so the
   script is not injected twice (the manifest now declares it). */
async function removeLegacyRegistrations() {
  const all = await chrome.scripting.getRegisteredContentScripts();
  if (all.length) await chrome.scripting.unregisterContentScripts({ ids: all.map((s) => s.id) });
}

/*
 * Toolbar click: on a chatgpt.com tab, hide or show the navigator. Elsewhere, open the options
 * page so the click is not silently ignored.
 */
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || tab.id === undefined || !isChatGptUrl(tab.url || '')) {
    chrome.runtime.openOptionsPage();
    return;
  }
  const target = { tabId: tab.id, frameIds: [0] };
  try {
    const [probe] = await chrome.scripting.executeScript({
      target,
      func: () => {
        const nav = globalThis.__threadline;
        if (nav && typeof nav.toggle === 'function' && nav.alive()) {
          nav.toggle();
          return true;
        }
        return false;
      }
    });
    // Not running yet (for example the tab was open before installing): start it now.
    if (!probe || probe.result !== true) {
      await chrome.scripting.executeScript({ target, files: ['content.js'] });
    }
  } catch (err) {
    console.warn('Threadline: could not run on this tab.', err && err.message);
  }
});

chrome.runtime.onInstalled.addListener(() => { removeLegacyRegistrations().catch(() => {}); });
