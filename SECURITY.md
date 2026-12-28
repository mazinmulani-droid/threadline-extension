# Security and privacy report: Threadline 1.8.0

Audit date: 22 December 2026. Scope: every file in `extension/` (about 3,100 lines of
plain JavaScript, HTML and CSS). Nothing else ships. `tests/` and `tools/` are development
aids and are not part of the extension.

## Summary

| Question | Answer |
|---|---|
| Does it contact any server? | No. The code has no network calls, and the extension pages' Content Security Policy sets `connect-src 'none'` as a second lock. |
| Analytics, telemetry, ads? | None. |
| Remote code or styles? | None. All code is in the package; the CSP allows scripts from the package only. |
| Third-party dependencies? | None, at runtime or build time. |
| Cookies, sign-in tokens, history? | Not accessible: no `cookies`, `history`, `webRequest`, `tabs` or `<all_urls>` permission is requested. |
| Other websites? | No access. The only site it can ever touch is `https://chatgpt.com`. |
| Does it read ChatGPT's network traffic? | No. It cannot (no `webRequest` / `debugger` permission) and does not patch `fetch`. |
| Does it store conversation content? | Only if "Remember prompt lists between visits" is on (on by default since 1.4, at your request): the first 200 characters of each of **your prompts** per chat, never the answers, on this computer only, for at most 300 chats. Never for Temporary Chats, or for a new chat before ChatGPT has saved it. Turning it off, or "Forget remembered chats", deletes all of it. |
| What does it store? | Panel layout and the three options; plus, with Remember on, one entry per chat (see below). |

## Permissions, each justified

| Permission | Why it is needed | What it allows | Install warning |
|---|---|---|---|
| `https://chatgpt.com/*` (host) | You asked for Threadline to be always on, so it runs by itself on chatgpt.com. | Run the content script on chatgpt.com pages. No other website. | "Read and change your data on chatgpt.com" |
| `scripting` | The toolbar icon hides or shows the panel on a ChatGPT tab, and starts it on tabs that were open before installing. | Run the extension's own packaged files on chatgpt.com. It cannot fetch or run remote code. | None |
| `storage` | Remember panel layout and the two options. | `chrome.storage.local` for this extension only (not ChatGPT's site storage). | None |

Version 1.2 started only on a click (`activeTab`) unless you opted in. Version 1.3 is always on
at your request, so `activeTab` and the optional permission were removed. If you ever want the
click-only behaviour back without changing code: `brave://extensions` → Threadline → Details →
**Site access** → "On click".

Considered and rejected: `tabs` (not needed; the toolbar click provides the tab's URL),
`<all_urls>` / broad host access, `webRequest`, `cookies`, `history`, `clipboardRead/Write`,
`unlimitedStorage`, `web_accessible_resources` (not needed, and it would let websites detect
the extension), and a main-world script (one reference project reads React internals that
way; this extension does not).

Verified in Brave (Chromium 158), headless, with a throwaway profile:
`chrome.permissions.getAll()` after install returns `origins: [https://chatgpt.com/*]` and
`permissions: [scripting, storage]`, with no dynamically registered scripts.

## What the extension can see, process and store

**Can see** (only on chatgpt.com tabs):
the page's DOM, as any content script on that page can. The browser does not let a content
script be limited to certain elements, so this is a limit the code sets for itself:

**Reads:**
- Elements marked as *your* prompts and their text: `[data-turn-key]` turns with
  `[data-user-message-bubble]` (current app), `[data-turn="user"]` / `[data-message-author-role="user"]`
  (earlier app), `[data-message-role="user"]` / `[data-user-message-copy]` (signed-out page). The text is cut to 400 characters per prompt (the raw text is capped before processing).
- The turn's version counter (for example `2/3`) and whether it contains an image.
- Element positions and sizes of the header, the message box and a few nearby messages,
  so the panel does not cover them. Assistant answers are measured, never read.
- The page's background colour, to choose light or dark styling.

**Processes:** text is whitespace-trimmed and shown in the panel with `textContent`.
Searching happens in memory.

**Stores:** `chrome.storage.local` key `prefs` =
`{ mode, lastOpenMode, side, width, top, autoScan, fillGaps, remember }`.
With "Remember prompt lists between visits" on, also one key per chat, `tl3:<conversation id>` =
`{ at, first, items: [[prompt id, first 200 characters of your prompt, kind, version, block height, seen-next-to-next flag], …] }`.
- No answers are stored (checked by an automated test).
- Temporary Chats (`?temporary-chat=true`) are never stored, and a new chat is stored only once ChatGPT has given it its real id, never under its first, local id (both checked by automated tests).
- At most 300 chats; the least recently seen are removed first.
- The storage is the extension's own, inside your Brave profile on this Mac. ChatGPT cannot
  read it, and the extension cannot send it anywhere (it has no network access).
- Turning the option off, or pressing "Forget remembered chats", removes every remembered list (`tl3:` keys, and older `tl2:` / `chat:` ones). Nothing else. Prompt text is kept in a JavaScript
`Map` for the open conversation and is cleared when you switch conversations, hide the panel,
reload or close the tab.

**Background loading (on by default, "Load the whole chat in the background"):**
- To list every prompt of a long chat without moving your view, Threadline adds one hidden,
  transparent, non-interactive frame of the same chatgpt.com chat to the tab (`inert`,
  `aria-hidden`, behind everything).
- ChatGPT loads the chat inside that frame from its own servers, as it would in a second tab.
  Threadline reads the prompts there the same way it does on the page, and removes the frame
  when done (about 8 s for a 21-prompt chat).
- Threadline makes no request itself. The content script does not run inside the frame.
- It runs once per chat, and again (at most 4 times, at least 20 s apart, quietly) only when the
  page shows something the list cannot place for more than a few seconds.
- Never for a Temporary Chat or a chat ChatGPT has not saved yet.
- Turning the option off stops it; "Find earlier prompts" then loads in view instead.

**Changes to the page:**
- It scrolls the conversation, both when you click a prompt and once per long chat to load the
  whole chat and find every prompt. That happens behind a covering card that belongs to the panel.
  Loading older messages is done by ChatGPT itself when its view reaches the top, exactly as when
  you scroll up by hand; Threadline makes no requests. It stops as soon as you scroll, type or click.
- It plays a short outline animation on the prompt you jumped to.
- With "Keep messages visible while scrolling" on (the default), it adds one element of its own
  inside ChatGPT's conversation container. That element holds read-only copies of messages
  already shown on the page:
  - copies are hidden from screen readers and cannot be clicked or focused
  - ids and the attributes ChatGPT and Threadline use to find messages are removed
  - iframes, video, audio, canvas and form fields are removed
  - the element is clipped so it cannot change how far the chat scrolls
  - copies live only in the page's memory, like the original messages, and are removed when you
    switch chats, hide the panel or turn the option off
  - images in copies are the same images already on the page

  This was tested on chatgpt.com: no copy ever covered a real message, and ChatGPT showed no new
  errors. The "ResizeObserver loop" notices seen while scrolling appear just as often without
  Threadline.

It does not change ChatGPT's own elements, styles or storage.

**Never:** sends anything anywhere, stores ChatGPT's answers, reads ChatGPT's internal React state, writes to ChatGPT's `localStorage` / cookies, messages the
service worker with page data, or reads the text you are typing in the message box.

## Threats reviewed

| Area | Finding |
|---|---|
| Network exfiltration | No `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, image beacons, `import()` or `importScripts` in any file (checked with grep). Extension-page CSP: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. Verified in Brave: a test `fetch` and a remote `<script>` on the options page were blocked with CSP violations, and an inline script did not run. Note: CSP for extension pages does not apply to content scripts; for `content.js` the guarantee is the code itself, which has no network calls. |
| XSS / HTML injection | No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function`. Page text is only ever assigned with `textContent`. Icons are built with `createElementNS` from hard-coded path strings. Covered by an automated test that adds a prompt containing `<img onerror=…>`: the text shows literally and no element or script is created. |
| Isolation from the page | UI lives in a **closed** Shadow DOM inside a custom element, so ChatGPT's scripts cannot read the panel's contents through `shadowRoot`, and CSS cannot leak in or out. Keyboard, input and paste events inside the panel are stopped at the panel boundary so ChatGPT's page-wide shortcuts do not see your search typing (automated test). The content script runs in the extension's isolated world, so its variables are invisible to the page. |
| Data from the page shaping behaviour | Stored preferences are validated on load (allowed values, numeric ranges). Page text is never used as a selector, URL, attribute name or code. |
| Access to sensitive data | No cookie, history, tab-list, download, identity or clipboard API is used or permitted. |
| Messaging | No `runtime.sendMessage` / `onMessage` / `connect`, and no `externally_connectable`. The service worker only runs `executeScript` with a fixed function and the packaged `content.js`. |
| Background activity | The service worker is event-driven (toolbar click, install/update/startup, permission change). Chrome stops it when idle. No alarms, timers or polling. |
| Memory leaks | Observers (one Mutation, one theme, one Resize) are disconnected and all listeners removed on hide (`stop()`); verified by an automated test that hides the panel, changes the page and confirms nothing is re-created. Per-conversation caches are cleared on conversation change. Element-keyed maps are `WeakMap`s. The content script also shuts itself down if the extension is reloaded or removed. |
| CPU / battery | No polling. DOM changes are debounced (200 ms, at most every 800 ms), changes inside the message box are ignored, and work pauses while the tab is hidden. Scroll tracking does O(log n) position reads per animation frame. Measured on the mock page: a 120-insertion streamed answer caused 2 rescans, and 600 prompts were listed 0.3 s after the conversation loaded. |
| Supply chain | No dependencies, no build step, no minification: the files you load are the files you can read. |

## Residual risks and honest limits

- **Content-script reach.** On chatgpt.com, any content script could technically read the
  whole page. This extension's code reads only what is listed above, but you are trusting the
  code. Set Site access to "On click" if you prefer it to run only when you click.
- **Detectability.** ChatGPT's own scripts can notice that a `<threadline-root>` element
  exists on the page while the panel is shown. They cannot read the panel's contents.
- **Unpacked extensions are not auto-updated.** You decide when to change the code. Brave may
  remind you that developer-mode extensions are enabled; that is expected.

## How to verify this yourself

```bash
cd extension
grep -nE "fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|import\(|importScripts" *.js
grep -nE "innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function" *.js *.html
grep -nE "sendMessage|onMessage|cookies|webRequest|localStorage|document\.cookie" *.js
```

All three should print nothing. Then, in `brave://extensions` → Threadline →
**Details**, check that **Site access** shows "On click", or "On specific sites: chatgpt.com"
if you turned on automatic start.
