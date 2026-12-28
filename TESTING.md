# Testing: results, how ChatGPT was checked, known limitations

Version 1.7.1, 22 December 2026.

## 1. Live investigation of your signed-in ChatGPT (Chrome)

Version 1.0 was glitchy on your signed-in ChatGPT. I opened the conversation from your
screenshot in your Chrome and inspected the page structure only. Counts, attribute names and
sizes were read; prompt text was measured by length, never read out.

Findings:
- ChatGPT has a new markup. Each turn is `div[data-virtualized-turn] > div[data-turn-key=<id>]`,
  holding the prompt (`[data-user-message-bubble]`, hidden `h4[data-conversation-role="user"]`)
  **and** its answer. None of the attributes v1.0 relied on exist any more (`data-turn`,
  `data-message-author-role`, `article`, `data-testid` all counted 0). v1.0 was only finding
  prompts through its last-resort fallback.
- The conversation is **virtualized**. Only 2–3 turns are in the page at a time; the others are
  removed entirely while you scroll. At the bottom of your chat, turns 2–4 were present; at the
  top, turns 1–2. v1.0 rebuilt its list from what was present, so prompts disappeared and the
  numbering shifted. That was the glitchiness. Messages disappearing in the chat itself as
  you scroll is ChatGPT's own behaviour.
- Unloaded turns are replaced by empty space of the same height: loaded turns sit in a window
  pushed down by `margin-top`, inside a container with an explicit full `height`. Turns are 12 px
  apart. So positions stay stable and can be remembered.
- There is no index of unloaded turns anywhere in the page.

Then, on your real page, I ran v1.1's detection rules and its "find all" stepping. Starting at the
bottom, 3 of 4 prompts were in the page. The scan found all 4 in about 1 second (3 steps),
measured every 12 px spacing exactly, found the end of the conversation with 0 px left over, and
restored your scroll position. One real-world difference found there (the window-in-container
nesting) was fixed and copied into the mock. The extension itself cannot be installed in that
browser session, so the panel was then tested end-to-end on the mock below.

## 1b. Version 1.2: ChatGPT's loading and blank-gap problems, measured on your chat

You asked whether ChatGPT's own loading problems can be solved. On your real chat (Chrome,
signed in), with a frame-by-frame recorder and real mouse-wheel scrolling:

- **Loading in parts.** When the chat opens, ChatGPT downloads only the newest part (3,640 px of
  content). Each time you reach the top, it fetches the next older batch (0.1–1.5 s, with a
  spinner) and the page jumps; the full chat was 10,000–17,000 px. While batches remain, a 56 px
  loading area sits above the first message, and it disappears once all are loaded. Threadline now
  uses that to load the whole chat when it opens. On your chat: from 3,810 px to 17,125 px in
  1.8 s, and all prompts were found in 4 s in total.
- **Blank gaps.** With the chat fully loaded, ChatGPT itself showed a blank gap in 4 of 624 frames
  (up to 205 px) while scrolling fast. The first version of the snapshot copies cut that to 2 frames
  but sometimes sat over real messages after ChatGPT re-measured heights (397 frames, up to
  651 px). That version was rejected. The shipped version only shows a copy where it touches no
  real message: **0 frames** with a copy over a message, and 1 of 310 frames with a brief gap (98 px).
- "ResizeObserver loop" console notices while scrolling: 4 with Threadline's layer and 4 with no
  layer at all, so they come from ChatGPT.

## 1c. Version 1.3: clicking a prompt, always on

You reported that clicking a prompt did not move the chat.
- On your real page in Chrome, ChatGPT's own scrolling was fine: a programmatic smooth scroll
  landed exactly, focus stayed put, and nothing covered the panel area.
- Running Threadline's own code inside your ChatGPT tab was not possible. ChatGPT's security
  policy blocks loading it, and the browser tool's safety check (rightly) refused a way around
  that policy. So the fix was found from the code and then tested on the mock.
- The causes found:
  1. **Trackpad momentum.** A Mac trackpad keeps sending scroll events for about a second after
     a flick. Threadline treated them as "you scrolled, stop", so a click made soon after
     scrolling cancelled the jump. The momentum also cancels smooth scrolling.
  2. **Clicks during loading** were ignored while the loading card was shown.
- The fix:
  - leftover momentum is absorbed until it stops, while a fresh scroll still stops the jump at once
  - jumps are instant after scrolling or for far targets
  - a click during loading stops the load and then jumps
- New tests:
  - a click during a simulated flick lands exactly
  - a fresh scroll afterwards is not blocked
  - a click during loading stops it and lands on the prompt
- **Always on:** the content script is now declared for `https://chatgpt.com/*` only. Real Brave
  confirms that is the only site access granted.

## 1d. Version 1.3.1: prompts vanishing after scrolling up, and preview card placement

You reported that all 10 prompts were listed at first, but after scrolling up the ones below
disappeared.
- **Cause:** deciding whether a prompt had really been removed (by an edit or branch switch)
  relied on remembered positions, and ChatGPT re-measures heights as you scroll, so those
  positions drift.
- **Fix:** that decision now uses only what is observed: the order of the messages ChatGPT shows,
  which prompt was seen next to which, and whether the last one shown is the end of the chat.
- **Checked on your real chat:** scrolling from bottom to top in 51 steps, ChatGPT always showed
  one unbroken run of 1–4 messages (0 exceptions), and no prompt bubble appeared outside its
  message blocks. That is the assumption the fix relies on.
- **New tests:**
  - step-by-step upward scrolling while every height keeps changing
  - a stray prompt bubble outside the message blocks
- **Preview card fix:** the card is now anchored to the rail's full width. A test hovers markers
  in different places and checks that the card never touches the rail.

## 1e. Version 1.3.2: clicking prompt 2 landed inside prompt 1's answer

Measured on your real chat in Chrome:
- After a jump, the message above re-renders at its real height. Your answers with images and
  cards grew by thousands of pixels, which pushed the target down so far that ChatGPT unloaded it.
- While re-measuring, ChatGPT shifts the scroll position itself (for example −2,385 px, then
  +2,385 px), always together with a change in the chat's height. v1.3.1 took those shifts for you
  scrolling and stopped.

The fix:
- One find-and-hold loop for the whole landing. While the prompt is on the page, it is kept under
  the header. If ChatGPT unloads it, Threadline searches again, re-estimating from what is loaded
  now. It finishes when the prompt has stayed put for 1.5 s.
- A scroll shift that comes with a height change is treated as ChatGPT's own adjustment. Your
  wheel, keys, taps, or a shift without a height change end the hold at once.
- Threadline now notices when ChatGPT resizes a message block.
- The old chat's list is cleared the moment you switch chats.

Result on your chat: jumping from the bottom to prompts 2, 1, 5 and 3 landed every one exactly
under the header (0 px off), and each was still there 1.5 s after the hold ended.

New tests:
- an answer above grows by 900 px after landing
- an answer above grows by 4,000 px, so ChatGPT unloads the target
- ChatGPT-style scroll adjustments during landing
- your scrolling releases the hold
- the list clears instantly on a chat switch

## 1f. Version 1.3.3: only 5 of 17 prompts found in a Project chat

Measured on your real ChatGPT: in the first 10 s after a chat opens, the page changed in 46 bursts
with no quiet gap of 0.7 s. Many changes came from outside the conversation (other extensions'
overlays such as the timer and SELECT/EXPORT buttons, and the sidebar). The automatic load waited
for 0.7 s of quiet and was postponed again by every change, so it never ran.

The fix:
- The load now starts on a fixed delay of 0.9 s.
- Changes outside the conversation are ignored. On your page the conversation is inside the
  single `<main>` (checked). This also saves work.
- If you interrupt the load by scrolling or typing, it tries again once you have been idle for
  4 s, at most 3 times. Pressing Stop is never retried.
- A resting trackpad's tiny scroll events and lone modifier keys no longer count as interrupting.

New tests:
- a busy page changing every 150 ms inside and outside the conversation: all 17 prompts found
- interrupting the load, then staying idle: it finishes by itself
- tiny scroll events do not stop it

## 1g. Version 1.4.0: your Project chat stopped at 5 prompts; remembering chats

**The cause, measured on that Project chat in Chrome:** it starts with 4 messages loaded (3,471 px)
and needs 8 batches of older messages (17,393 px in total). ChatGPT's "older messages" indicator
there sits inside a wrapper, not directly above the first message as in the chat I tested
earlier. So v1.3.3 wrongly concluded that the chat was fully loaded. My mistake was to test one
chat's structure and assume all chats look the same.

**The fix:**
- "Older messages remain" is now read from ChatGPT's own loading indicator
  (`[data-loading-indicator]`), wherever it sits.
- Loading continues as long as the indicator is there (up to 60 s).
- Chats with no indicator skip the load entirely.
- Run with the same steps on your Project chat: 8 batches in 5.6 s, nothing left to load, and the
  walk-through found **21 prompts** in 3.8 s.
- The mock now copies the Project chat's nesting.
- New test: 21 prompts loaded in batches of 3 are all found and numbered 1–21.

**Remembering chats (new, on by default):**
- Each chat's prompt list is saved locally. Next time it is complete at once, with no loading card.
- Tests:
  - a second visit shows all 24 prompts without loading the chat again
  - jumping to a prompt that ChatGPT has not fetched yet still lands
  - prompts sent from another device are picked up
  - nothing is stored with the option off
  - stored previews are at most 200 characters, with no answer text

## 1h. Version 1.5.0: switching chats in the same tab, and loading in the background

**Switching chats, measured on your ChatGPT:**
- When you click another chat, the address changes within about 30 ms.
- ChatGPT keeps the previous chat's messages in the page, first visible and then in a hidden
  second scroll area. The new chat's messages arrive about 1 s later.
- v1.4 listed both chats together, and could remember the mix.
- Every message carries its chat's id (`data-chatgpt-selection-conversation-id`). Threadline now
  lists only messages of the chat in the address bar, and reads ChatGPT's loading indicator from
  the visible chat only.
- Lists remembered by 1.4.0 are discarded once.
- Re-checked by clicking from one chat to your Project chat: over 227 recorded frames, not one
  prompt from the other chat was accepted.

**Background loading, measured on your Project chat:**
- A hidden same-origin frame of the chat loads in about 2 s.
- ChatGPT loaded 9 batches of older messages in 4.8 s, and all 21 prompts with text were read in
  another 2.8 s.
- **The visible chat did not move at all.**
- Read-only copies for "Keep messages visible" are made in the hidden frame too, so fast scrolling
  stays free of gaps.

**New tests (the tests for the old covering card were removed):**
- you can scroll the chat while it loads and your view is never moved
- clicking a prompt while it loads jumps straight away
- switching chats with ChatGPT's delayed swap never mixes prompts, also going back to the first chat
- nothing from one chat is remembered under another
- if the hidden copy cannot load, "Find" falls back to loading in view

## 1i. Version 1.5.1: the count dropped from 21 to 19 while scrolling up

**What was measured on your Project chat (Chrome, signed in):**
- Running the real 1.5.0 code inside the chat found all 21 prompts and kept 21 through 224 scroll steps
  up, three fast up-and-down passes and seven jumps. The drop did not happen in that session.
- Watching ChatGPT's own turns while it loaded older messages showed the cause class: one turn was
  shown under a different id (`…f180a1`) during loading. Once everything had loaded, the same turn
  had id `…2324e9`. In a later load it kept the same id.
- 1.5.0 deleted a prompt for good when, at a single glance, it seemed to be missing between two
  neighbours or after the chat's end. One such glance during ChatGPT's loading was enough. The
  shortened list was then also remembered.
- The browser's page security (CSP) blocked running a debug copy a second time, so the fixed
  version was not run on the live chat; it is covered by the tests below.

**The fix:**
- Prompts confirmed by a whole-chat load (or remembered from one) are never dropped on one glance.
  When the page contradicts the list, Threadline quietly loads the chat again in the background
  (after 2.5 s, at most 4 times per chat, at least 20 s apart), and only that load may drop or
  reorder prompts. Prompts only ever seen on screen, such as a temporary id, still go at once.
- The background loader now anchors each window of turns on one it already knows, so a batch
  ChatGPT adds above can never land at the end. It also counts only turns that hold a prompt,
  exactly as on the page.
- Remembered lists from 1.5.0 (`tl2:`) are discarded once; the new format is `tl3:`.

**New tests:**
- A prompt briefly shown without its text, or under another id, is never dropped. Run against 1.5.0, this test
  fails with "the list shrank to 19 of 20", the same symptom you saw. It passes on 1.5.1.
- A remembered list in the wrong order is put right by the quiet re-check while you scroll up, and never
  shrinks.
- Editing an earlier prompt still drops the later ones; this now takes a few seconds (the re-check).

## 1j. Version 1.6.0: layout polish

Visual changes only; nothing new is read, stored or sent.
- **Denser list:** rows lost a hidden 9.5 px empty grid row. About 16 prompts now fit where 13 did, with the same text size.
- **Reading progress in the list:** prompts after the one you are reading are a shade quieter, matching the thread. A cobalt line along the panel's top edge shows how far through the chat you are.
- **Full prompt on hover:** hovering a row whose prompt is cut off shows it whole beside the panel. Previews on the rail and in the list read "Prompt 21 of 30".
- **Position in the pill:** the collapsed pill shows your position, as in "9 / 30".
- Checked with screenshots in light and dark (list, rail preview, pill) and in the browser pane. The layout checks still find nothing covered.

## 1k. Version 1.6.1: "Prompt" without a number, and a slow jump to prompt 1

**Cause:** this came from the 1.5.1 fix. When the page briefly contradicted the confirmed list, the
prompt was kept but moved next to the turns on screen, and its confirmed neighbour was forgotten.
That made a hole in the list:
- numbers after the hole disappeared (the preview said only "Prompt")
- the list counted as incomplete
- the ↑ "find missing prompts" arrow showed even at prompt 1
A turn shown under a temporary id was also added as an extra prompt for a moment.

**Fix:**
- Confirmed prompts now keep their place, their confirmed neighbour and the confirmed end of the chat until the quiet re-check decides.
- Turns not known yet are left out while the page contradicts the list.
- A jump to an early prompt keeps going while ChatGPT is still fetching older messages (up to 25 s; before, it stopped after 6 s). A notice says that ChatGPT is loading older messages.

**Tests:**
- The flicker test now also fails if any prompt loses its number, or the list turns "found so far", at any moment while the page flickers.
- New: a jump to prompt 1 in a chat that ChatGPT fetches in 14 small batches lands under the header and is marked current, with all numbers intact.

Not run on the live chat: ChatGPT's page security blocks running a debug copy there.

## 1l. Version 1.7.0: micro-interactions and visual polish

Visual only; nothing new is read, stored or sent. Every motion uses only transform and opacity, and all of it is
switched off under "Reduce motion".
- **Becoming current:** the dot pops in and its halo opens. On the rail, the current marker grows in.
- **Hovering a row:** its dot swells slightly, the number darkens, and a click presses the row in a little.
- **Rail magnification:** like the macOS Dock, the marker under the pointer widens 1.55× and its neighbours 1.28× and 1.1×. Measured in the browser pane.
- **Previews:** they ease in from the rail or the panel when they first appear, and move without animation between markers.
- **Loading the whole chat:** the line on the panel's top edge sweeps, and the loading row is one quiet line with a small spinner ("Loading the whole chat… N found"). The header count reads "N so far" while loading, so it no longer runs into the buttons.
- **Small touches:** the search icon turns cobalt while you type, and panels have a hairline top highlight in dark mode.
- Checked with screenshots of the list (light and dark), the rail preview, the pill and the loading state, plus measurements in the browser pane. The layout checks still find nothing covered.

## 1m. Version 1.7.1: prompts still without numbers, found on your chat

**Measured on your Project chat (Chrome, signed in):**
- Threadline's background walk, run exactly as coded, read all 21 prompts in 7.3 s. Every neighbour pair was confirmed and the start and end were reached, so the list it gives is complete.
- In the visible chat, while ChatGPT loaded older messages from the bottom up, prompt 7 appeared under a temporary id (`…f180a1`), first next to prompt 8 and then on its own. Prompts 5 and 6 never appeared during that pass. Once loaded, all three show under their real ids.

**Cause:** 1.7.0 handled a temporary id only when it sat between two known prompts. At the edge of the
page it was added as a new 22nd prompt. That broke the numbering from there on: the preview said only
"Prompt", the list showed "found so far", and the ↑ arrow appeared. Jumps to prompt 7 also waited for
an id that was not on the page.

**Fix:**
- In a confirmed list, a turn the list does not know is a stand-in when the confirmed list already has a prompt in that place:
  - right after a known prompt that has a confirmed next one,
  - right before one that has a confirmed previous one,
  - or on its own anywhere except the end of the chat.
- Stand-ins are left out. New prompts at the end of the chat are still added at once.
- A quiet re-check runs only if the page still disagrees 2.5 s later.
- A jump to a prompt shown under a temporary id finds it by its text.

**Test:** a prompt is shown under a temporary id at the edge of the page, three times, and a prompt is clicked while it is in
that state. Against 1.7.0 this test fails with "21 listed, 21 found so far, 13 unnumbered", the same as your screenshot, and
its jump landed 800 px off. It passes on 1.7.1.

## 1n. Version 1.8.0: prompts you send live were missing, unnumbered or not clickable

**Measured on chatgpt.com (Chrome, signed in):**
- Three one-word prompts were sent in Temporary Chats with your permission. A recorder logged every change to the page.
- Your Digital Image Learning chat was read only; nothing was sent there.

What ChatGPT does when you send a prompt:
1. In a new chat, for about 200 ms, the prompt shows outside any turn. It has no id and no chat id, and the address is still `/`.
2. The address becomes `/c/local-chatgpt%3A<uuid>`, and the prompt becomes a normal turn. Its messages carry the chat id `local-chatgpt:<uuid>`.
3. About 2 s later the address changes to the real id (`/c/6b2a…`). **The messages keep the local id.** Later prompts in that chat carry it too.
4. Prompts loaded from ChatGPT's server, such as your chat after a reload, carry the real id.
5. The new turn's own id does not change while the answer streams.

**Cause:**
- To keep a chat you left (which ChatGPT keeps hidden in the page) out of the list, Threadline counted only messages carrying the chat id in the address. Every prompt sent in the tab failed that check. As a result:
  - In a new chat the list stayed empty.
  - In a long chat a new prompt was left out. When ChatGPT then unloaded the prompt before it, the next one was added with an unknown stretch before it. That gave the "found so far" count and a prompt without a number, and clicking the missing prompt went nowhere.
- Two more problems on the same path:
  - The address `/c/local-chatgpt%3A…` was read as `local-chatgpt`, so every new chat shared one memory slot.
  - Temporary Chats were remembered like normal chats.

**Fix:**
- **Prompts sent in this tab:** messages with a local chat id count when they are shown. They don't count if they were already seen in another chat, because ChatGPT shows the chat you left for a moment before it hides it.
- **No chat id in the address** (for example just after New chat): a chat's messages are never listed.
- **Address read correctly:** the whole id in the address is read and decoded.
  - A chat's first, local id is never remembered or loaded in the background.
  - When the chat gets its real id, the list is rebuilt at once, so the panel never blinks.
- **Temporary Chats** are never remembered and never loaded in the background.
- **Same prompt under two ids:** if a background load lists a prompt you see on screen under another id, the two are merged by text, never listed twice.
- **Incomplete list later on:** if a list that was complete has a stretch it can't place for a few seconds, a quiet re-check runs, at most 4 per chat and at least 20 s apart.
- **The newest prompt:** a jump to it goes as far as the page scrolls and counts as arrived, instead of trying for 6 s.

**Tests:** eight new tests use a mock that copies the measured sequence above, including the room ChatGPT adds below a new prompt and the old chat still showing for a moment after a switch.

| Test | 1.7.1 | 1.8.0 |
|---|---|---|
| New chat: three prompts listed at once, numbered 1–3, "3 of 3", each jump lands; memory only under the real id | fails: "after the first prompt the list has 0" | passes |
| A second new chat never lists the first one's prompts, even while ChatGPT still shows it | fails | passes |
| Leaving a new chat for another chat never mixes their prompts | fails | passes |
| Long chat: two prompts sent (local and real id) are added, numbered 1–14, "14 of 14"; jumps to the new one, to prompt 1 and back land | fails: "unnumbered prompts: 1,…,12," (the new prompt had no number), the same as your screenshot | passes |
| Clicking the prompt just sent while its answer streams lands on it | fails | passes |
| Reopening that chat lists all prompts, in order, no duplicates | fails: "listed 14 of 15" | passes |
| A prompt sent while the chat loads in the background is kept, numbered, listed once | new | passes |
| Temporary Chat: listed and numbered, never stored, no background copy | new | passes |

With the guard against the left chat switched off, the third test fails (the new chat's prompt shows up in the other chat). With Temporary Chat detection switched off, the Temporary Chat test fails ("stored under tl3:…"). So each test checks its fix.

## 2. Automated suite: 104 of 104 passed

Run in headless Brave (Chromium 158) at 1600×900, with the same page and settings as
`node tools/run-tests-headless.mjs`. For 1.8.0 each suite and the layout checks were run one after another as separate runs,
against `tests/mock-chatgpt.html` in three markups:

| Markup | Tests | Result |
|---|---|---|
| Current app, virtualized (`?markup=virtual`): only turns near the view are in the page, opens at the bottom, loads older messages in batches behind ChatGPT's loading indicator, same nesting as the Project chat, keeps the previous chat hidden after a switch, chat ids on messages | 48 | 48 passed |
| Earlier app (`article[data-turn]`, inner scroller) | 28 | 28 passed |
| Signed-out page (`li[data-message-role]`, the window scrolls) | 28 | 28 passed |

Virtualized-app tests:
- Loads all batches of a 60-prompt chat (12 per batch) and finds all 60.
- No blank space right after a sudden scroll, and no copy over a real message.
- No copy over a real message after ChatGPT re-measures every message height.
- Copies carry no ids or message attributes, are not clickable and are hidden from screen readers.
- Copies never change the chat's scroll height.
- Turning the option off removes every copy.
- After an edit, no copies of removed prompts are left.
- The mock keeps fewer than 10 turns in the page.
- Finds all 40 prompts automatically, numbers them 1–40, shows "N of 40", and returns you to the bottom.
- Previews match the prompts exactly, in order, with no "You said:".
- Scrolling to the top: the list stays at 40 while ChatGPT unloads turns.
- Jump to prompt 31 while it is not in the page: it appears and lands under the header (±6 px) and becomes current.
- Jump far upward to prompt 3.
- The current prompt follows scrolling across unloaded turns, and only one prompt is ever marked current.
- A new prompt is added; a streaming answer keeps the list stable; an image-only prompt is labelled.
- Editing an earlier prompt drops all later prompts, including unloaded ones, and shows "version 2/2".
- Switching conversations resets the list and finds the new chat's prompts.
- With automatic finding off: a partial list, no guessed numbers, "found so far" in the header and a "Find earlier prompts" button. Clicking it completes the list and returns you to the prompt you were reading.
- Scrolling during the scan stops it at once and puts you back.
- Live use (1.8.0): new chats through local and real ids, a second new chat, leaving a new chat, prompts sent in a long chat (local and real id), a click while the answer streams, reopening that chat, a prompt sent during a background load, and a Temporary Chat (section 1n).

The 26 tests for the other two markups cover:
- detection and previews
- jump and highlight
- scroll tracking
- live updates
- streaming with ≤ 5 rescans (measured: 2)
- typing in the composer causes no rescans
- search
- keystroke isolation
- XSS: prompt text is never run as HTML
- image prompts
- conversation switches and project URLs
- back/forward
- edits and versions
- lazily filled turns
- themes
- timeline, collapse and side switch
- preferences contain no conversation text
- 600 prompts: listed in 0.3 s, a far jump lands in under 50 ms
- hide/show cleanup

## 3. Layout: nothing covered at any size (21 checks)

Seven window sizes × three markups. The panel never covers the header, the message box or
messages:

| Window | View chosen |
|---|---|
| 1920×1080, 1600×900 | Expanded list |
| 1470×956, 1280×800 | Compact timeline (your MacBook Air with the sidebar open has about 147 px beside the chat, so the timeline is shown; close the sidebar to get the list) |
| 1024×768, 760×800, 420×800 | Slim edge strip |

Checked by eye in retina screenshots (`screenshots/`): list, rail with hover preview, the scan
card, the partial list with "Find earlier prompts" and the dotted gap, the pill and the options
page, each in light and dark.

## 4. Real extension in Brave, and static audit

- Headless Brave with a throwaway profile:
  - The manifest is accepted and the service worker starts with no errors.
  - Granted permissions: `scripting`, `storage` and site access to `https://chatgpt.com/*` only.
  - The content script is declared for chatgpt.com only; no scripts are registered at runtime.
  - The options page shows no console errors.
  - The CSP blocks network requests, remote scripts and inline scripts.
- grep audit of every extension file finds:
  - no network APIs
  - no HTML parsing of page text
  - no messaging
  - no cookies or page storage
  - no React internals
- The only things done to ChatGPT's page are scrolling and the brief highlight animation.

## Not tested, and why

- **The panel itself on your real signed-in page.** The extension cannot be installed in my
  browser sessions, and ChatGPT's security policy blocks loading it from a local server. Its
  logic was run on your real page (section 1) and the full panel on a mock with the same
  structure (section 2).
- **Sending a prompt in one of your saved chats.** Only Temporary Chats were used, so nothing was
  added to your history. A new prompt in a saved chat may carry the local id or the real one.
  Both cases are handled and both are tested (section 1n).
- **The toolbar hide/show click.** It needs a real toolbar.
- **Clicking a prompt on your real signed-in page.** See section 1c.
- **Branch switching with the ‹ › arrows in the virtualized app.** The mock covers editing.
  Switching branches may briefly leave prompts from the old branch for turns you have not
  scrolled to yet (see limitations).

## If something still looks wrong

Open the chat, press ⌥⌘J, paste this and send me the output. It reports only counts, no text:

```js
({ turns: document.querySelectorAll('[data-turn-key]').length,
   virtualized: document.querySelectorAll('[data-virtualized-turn]').length,
   bubbles: document.querySelectorAll('[data-user-message-bubble]').length,
   oldTurns: document.querySelectorAll('[data-turn="user"], [data-message-author-role="user"]').length,
   panel: !!document.querySelector('threadline-root') })
```

## Known limitations

- **Depends on ChatGPT's markup.** Three markups are supported. A redesign can break detection
  until the selectors at the top of `content.js` are updated.
- **Loading the whole chat scrolls it.** That is the only way to make ChatGPT fetch older messages
  and show every prompt once. It runs once per chat per tab, behind a card. It takes a few seconds
  for long chats, depending on ChatGPT's server, and stops if you scroll, type or click. It can be
  turned off.
- **Copies are read-only.** A copy cannot be clicked or selected. The real message comes back
  within a moment as you scroll, and you can use it normally then.
- **Copies are made only of messages already shown.** After you turn the option back on, copies
  return as messages come back into view or after the next full load.
- **Branches in the virtualized app.** After switching a branch with ‹ ›, prompts from the old branch
  further down can stay listed until you scroll past them. Use "Find all" or reopen the chat to
  refresh.
- **Wide windows only get the full list.** The list is shown beside the chat only when there is
  room (about 270 px). Otherwise the timeline is used, and its list button opens the list over the chat.
- **chatgpt.com only.** The extension does not auto-update (unpacked install).
