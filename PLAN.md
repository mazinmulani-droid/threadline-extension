# Implementation plan — Threadline for ChatGPT

## Research findings (December 2026)

**ChatGPT web DOM**
- The live page (inspected logged-out on chatgpt.com) now uses generated atomic CSS
  class names (`x1n2onr6 …`). Class names are not stable and must not be used as selectors.
- Stable hooks used by the reference projects and the page's own markup:
  - `[data-turn="user"]` and `[data-turn-id]` on conversation turns (newer UI)
  - `[data-message-author-role="user"]` and `[data-message-id]` on message bodies (long-standing)
  - `article[data-testid^="conversation-turn-"]` (older UI)
  - Turns carry a visually hidden heading such as "You said:" (used only to strip that text from previews)
- The conversation scrolls inside an inner `overflow-y: auto` container, not the window.
- The `<html>` element no longer carries a simple `dark`/`light` class, so the theme must
  be detected from computed colours, not from class names.
- Long conversations: ChatGPT can render turn placeholders whose contents are not mounted
  until they are near the viewport. One reference project reads React internals from the
  page's main world to recover the text. **We will not do that** (it needs a main-world
  script and touches the app's private state). Instead, not-yet-rendered prompts are shown
  as "Prompt 12" and fill in as soon as ChatGPT renders them; the text is cached in memory
  for the current conversation only.
- Edited prompts / branches: ChatGPT renders only the active branch. Switching a branch
  replaces the following turns in the DOM. A version counter such as `2/3` is shown inside
  the turn; we read it to show a small branch badge.
- URLs: `/c/<id>`, project chats `/g/g-p-…/c/<id>`, custom GPTs `/g/g-…/c/<id>`,
  new chat `/`, temporary chat `/?temporary-chat=true`.

**Reference projects (read for technique only; no code copied)**
- `Reborn14/chatgpt-conversation-timeline`: `[data-turn-id]` discovery, scroll-math active
  tracking, 800 ms URL polling, a main-world React-fiber bridge, starred items in the page's
  own `localStorage` (visible to page scripts).
- `cuckon/gpt-nav`: `[data-message-author-role="user"]` only, full list rebuild on every
  DOM insertion with no debounce, no active tracking, and an XSS bug (`innerHTML` with
  prompt text).
- Lessons applied: no polling, debounced incremental updates, `textContent` only, no
  main-world script, nothing written into the page's storage.

## Architecture

```
extension/
  manifest.json     MV3; activeTab + scripting + storage; optional host chatgpt.com only
  background.js     event-driven service worker (toolbar click, permission sync)
  content.js        the navigator (detection, panel UI in a closed Shadow DOM)
  options.html/js/css   "Activate automatically on chatgpt.com" switch + explanation
  icons/
```

**Two activation modes**
1. *Click to activate (default, no site access at install).* Clicking the toolbar icon on a
   chatgpt.com tab grants `activeTab` for that tab only; the service worker injects
   `content.js`. Clicking again hides/shows the navigator.
2. *Automatic (opt-in).* The options page requests the optional host permission
   `https://chatgpt.com/*` and registers `content.js` as a dynamic content script for that
   origin only. Turning it off removes both the registration and the permission.

**Content script**
- One `MutationObserver` on `document.body` (`childList`, `subtree`; no attributes, no
  character data). The callback only marks changed user turns and schedules a debounced
  update (200 ms trailing, 800 ms max wait). Paused while the tab is hidden.
- Update: one `querySelectorAll` for user turns, dedupe, reuse cached items; extract text
  only for new or changed turns; keyed reconciliation of the panel list.
- Active prompt: passive capture-phase scroll listener → one `requestAnimationFrame` →
  binary search over turn positions (O(log n) layout reads per frame).
- Navigation: Navigation API `currententrychange` + `popstate`; the URL is also re-checked
  in the debounced update. Conversation change resets list, caches and observers.
- Theme: luminance of the computed page background, re-checked on `<html>`/`<body>`
  attribute changes and on `prefers-color-scheme` changes.
- Layout: measures header, composer and message column; the expanded list is shown only
  when it fits beside the column, otherwise the compact rail is shown and the list opens as
  a temporary flyout. Narrow windows get a small tab.
- UI lives in a closed Shadow DOM; all page text goes through `textContent`.
- Preferences (mode, side, width, vertical offset) in `chrome.storage.local`. No
  conversation content is ever stored.

## Testing approach
- Static checks: `node --check`, manifest validation, grep audit for network/HTML sinks.
- Local mock page reproducing ChatGPT's DOM hooks (turn attributes, inner scroller, sticky
  header, composer, streaming, SPA navigation, placeholders, branches, image prompts,
  themes) with an automated in-page test runner, driven in a real Chromium browser.
- Live chatgpt.com testing needs the user's logged-in Brave → step-by-step checklist in TESTING.md.
