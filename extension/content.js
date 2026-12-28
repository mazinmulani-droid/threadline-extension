/*
 * Threadline for ChatGPT — content script.
 *
 * Privacy model
 *  - Runs only on https://chatgpt.com, automatically (the toolbar icon hides or shows it).
 *    Never makes network requests and never talks to other extension parts.
 *  - Reads only the user's own prompt elements from the page, plus a few layout boxes
 *    (header, composer, message column) to avoid covering them.
 *  - Prompt previews live in memory for the current conversation and are dropped when the
 *    conversation changes or the tab closes. Only UI preferences are written to
 *    chrome.storage.local.
 *  - The panel is rendered in a closed Shadow DOM; page text is only ever assigned with
 *    textContent, never parsed as HTML.
 */
(() => {
  'use strict';

  if (window.top !== window) return; // top page only (also keeps it out of the background loader)

  const existing = globalThis.__threadline;
  if (existing && existing.alive()) return; // already loaded in this tab
  if (existing) { try { existing.dispose(); } catch { /* orphan from a reloaded extension */ } }

  // ---------------------------------------------------------------- constants

  // ChatGPT ships several markups, all seen on chatgpt.com in December 2026:
  //  - current app: div[data-virtualized-turn] > div[data-turn-key] holding the prompt
  //    ([data-user-message-bubble], h4[data-conversation-role="user"]) and its answer; only a few
  //    turns are in the page at a time.
  //  - earlier app: article[data-turn] / [data-message-author-role].
  //  - signed-out build: li[data-message-role] with the text in [data-user-message-copy].
  const USER_SEL = '[data-turn="user"], [data-message-author-role="user"], [data-message-role="user"], ' +
    '[data-conversation-role="user"], [data-user-message-bubble]';
  const USER_MSG_SEL = '[data-message-author-role="user"]';
  const USER_TEXT_SEL = '[data-message-author-role="user"], [data-user-message-bubble], [data-user-message-copy]';
  const BUBBLE_SEL = '[data-user-message-bubble]';
  const TURN_SEL = '[data-turn-key], [data-turn-id], [data-message-role], article, [data-testid^="conversation-turn-"]';
  const ASSISTANT_SEL = '[data-message-author-role="assistant"], [data-turn="assistant"], [data-message-role="assistant"], [data-turn-response]';
  const EDITOR_SEL = '[contenteditable="true"], textarea, form';
  const NAV_SEL = '[data-thread-user-message-navigation-content]';
  const GHOST_ATTR = 'data-threadline-snapshots';
  const YOU_SAID = /^\s*you said:?\s*/i;
  const BRANCH_RE = /^\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*$/;

  const DEBOUNCE_MS = 200;
  const MAX_WAIT_MS = 800;
  const PREVIEW_MAX = 400;
  const EDGE = 12; // gap between panel and the main area's edge
  const GAP = 12; // minimum gap between panel and the message column
  const RAIL_W = 36;
  const SLIM_W = 10; // edge strip used when even the rail would cover messages
  const SLIM_EDGE = 3;
  const MIN_W = 180;
  const MAX_W = 520;
  const NARROW_VW = 640;

  const DEFAULT_PREFS = Object.freeze({
    mode: 'expanded', // expanded | timeline | collapsed
    lastOpenMode: 'expanded',
    side: 'right', // right | left
    width: 240,
    top: null, // px from viewport top; null = just below ChatGPT's header
    autoScan: true, // load the whole chat and find all prompts when a long chat opens
    fillGaps: true, // show snapshots in place of messages ChatGPT has unloaded
    remember: true // remember each chat's prompt list on this computer between visits
  });

  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------- state

  let running = false;
  let prefs = { ...DEFAULT_PREFS };
  let items = []; // every prompt known in this conversation, in order (see "conversation model")
  let recByKey = new Map();
  let dirty = new Set();
  let virtualized = false; // ChatGPT keeps only some turns in the page
  let complete = true; // no unknown stretches in the conversation
  let topKnown = true; // the first prompt is known, so numbering is exact
  let numberLimit = Infinity; // prompts before this index have exact numbers
  let container = null; // { top, height } of the turn container, in content coordinates
  let lastGapPx = 12; // measured space between two turn blocks
  let scanning = false;
  let scanCancel = null;
  let autoScanTimer = 0;
  const autoScanned = new Set(); // conversations fully loaded (or stopped by you) this session
  const autoScanTries = new Map(); // automatic attempts per conversation
  let recheckTimer = 0; // a re-check of the whole list, after the page contradicted it
  let lastMismatchAt = -1e9; // last time the page disagreed with the confirmed list
  let recheckAt = 0;
  let rechecks = 0;
  let lastUserInputAt = -1e9;
  let convKey = '';
  let activeIndex = -1;
  let query = '';
  let flyout = false;
  let fitsExpanded = true;
  let narrow = false;
  let scroller = null;
  let suppressActiveUntil = 0;
  let hiddenPending = false;
  let announcedOnStart = false;
  let structureVersion = 0;
  let renderedVersion = -1;
  let cachedHeaderBottom = 56;

  let debounceTimer = 0;
  let firstScheduledAt = 0;
  let activeRaf = 0;
  let layoutRaf = 0;
  let saveTimer = 0;
  let tipTimer = 0;
  let toastTimer = 0;

  let bodyObserver = null;
  let themeObserver = null;
  let resizeObserver = null;
  let observedMain = null;
  let observedComposer = null;
  let darkQuery = null;
  const cleanups = [];

  // UI elements (created in buildUi)
  let host, shadow, ui;

  // ---------------------------------------------------------------- helpers

  function extAlive() {
    try { return Boolean(chrome.runtime && chrome.runtime.id); } catch { return false; }
  }

  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Static, hard-coded icon paths (24×24 viewBox, stroked).
  const ICONS = {
    list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    rail: 'M12 3v18M8 7h8M9 12h6M7 17h10',
    swap: 'M7 7h13l-3-3M17 17H4l3 3',
    minus: 'M5 12h14',
    close: 'M6 6l12 12M18 6L6 18',
    search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4',
    findall: 'M12 4v4M12 11v2M12 16v4M8 7l4-4 4 4'
  };
  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', ICONS[name]);
    svg.appendChild(p);
    return svg;
  }

  function iconButton(name, label, cls) {
    const b = el('button', 'ib' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.appendChild(icon(name));
    return b;
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function collapseWs(s) { return s.replace(/\s+/g, ' ').trim(); }

  // ---------------------------------------------------------------- page reading

  /** The element that represents one whole turn for a matched user-message node. */
  function resolveTurn(node) {
    return node.closest('[data-turn-key]') ||
      node.closest('[data-turn-id]') ||
      node.closest('[data-message-role]') ||
      node.closest('article') ||
      node.closest('[data-testid^="conversation-turn-"]') ||
      node.closest('[data-transcript-key^="user-message"]') || // a prompt shown before its turn exists
      node;
  }

  /** The part of a turn that belongs to the user (turns in the current app also hold the answer). */
  function userScope(turn) {
    return turn.querySelector('[data-transcript-key^="user-message"]') || turn;
  }

  /**
   * The element spanning the whole conversation. In the current app the loaded turns sit in a
   * window pushed down by margin-top, inside a container with an explicit full height.
   */
  function turnContainer(block) {
    let n = block.parentElement;
    for (let i = 0; n && i < 4 && n !== scroller && n !== document.body; i++, n = n.parentElement) {
      if (n.style && n.style.height) return n;
    }
    return block.parentElement;
  }

  /** Turns in the current app are wrapped in fixed-height blocks; measure those. */
  function blockOf(turn) {
    return turn.closest('[data-virtualized-turn]') || turn;
  }

  const CONTROL_SEL = 'button:not([data-user-message-bubble]), [role="button"], [role="menu"], [role="menuitem"], [role="tooltip"], h1, h2, h3, h4, h5, h6, [aria-hidden="true"]';

  /** Fallback when no known text element exists: the turn's text minus buttons, menus and headings. */
  function contentText(turn) {
    let out = '';
    const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && out.length < PREVIEW_MAX * 8; n = walker.nextNode()) {
      const parent = n.parentElement;
      const control = parent && parent !== turn ? parent.closest(CONTROL_SEL) : null;
      if (control && turn.contains(control)) continue;
      out += n.nodeValue + ' ';
    }
    return out;
  }

  /** The element(s) holding a turn's prompt text (outermost matches only, so nothing is read twice). */
  function userTextEls(scope) {
    if (scope.matches(USER_MSG_SEL)) return [scope];
    const all = Array.from(scope.querySelectorAll(USER_TEXT_SEL));
    return all.length < 2 ? all : all.filter((e) => !all.some((o) => o !== e && o.contains(e)));
  }

  /**
   * The chat id in the address: /c/<id>, /g/<project>/c/<id>, signed-out /uc/<id>. A chat you
   * have just started is first at /c/local-chatgpt%3A<uuid> and about 2 s later at its real id
   * (measured on chatgpt.com), so the whole path segment is read and decoded.
   */
  function urlConversationId() {
    const m = /\/u?c\/([^/?#]+)/.exec(location.pathname);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch { return m[1]; }
  }

  /** A chat ChatGPT has not saved yet ("local-chatgpt:<uuid>"): not on its server, never remembered. */
  function isLocalId(id) { return /^local[-:]/i.test(id || ''); }
  function isLocalKey(k) { return /^[ct]:/.test(k || '') && isLocalId(k.slice(2)); }

  // Local ids seen on messages, and the chat (convKey) they were seen in. Kept for the session.
  const localOwner = new Map();

  function shownHere(turn) {
    const hostEl = turn.closest('[data-app-action-timeline-scroll]');
    return hostEl ? hostEl.getBoundingClientRect().height > 0 : true;
  }

  /** Is this turn part of the chat you are looking at (not a hidden, previously opened one)? */
  function belongsToActiveChat(turn) {
    const id = urlConversationId();
    const tagged = turn.querySelector('[data-chatgpt-selection-conversation-id]') ||
      turn.closest('[data-chatgpt-selection-conversation-id]');
    // No chat in the address (New chat, a project page): messages of a chat are the one you left,
    // still shown for a moment. A prompt you just sent shows untagged until the chat has an id.
    if (!id && tagged && !location.pathname.startsWith('/share')) return false;
    if (id) {
      if (tagged) {
        const tag = tagged.getAttribute('data-chatgpt-selection-conversation-id');
        if (tag === id) { if (isLocalId(tag)) localOwner.set(tag, convKey); return true; }
        if (!isLocalId(tag)) return false;
        // Messages sent in this tab keep the chat's first, local id after the address has the
        // real one (measured: every prompt of a chat started here). They count when shown, unless
        // they were seen in another chat: after you switch, ChatGPT shows the chat you left for a
        // moment before it hides it (measured), and those are not this chat's prompts.
        const owner = localOwner.get(tag);
        if (owner && owner !== convKey) return false;
        if (!shownHere(turn)) return false;
        localOwner.set(tag, convKey);
        return true;
      }
    }
    return shownHere(turn);
  }

  /** All user turns currently in the page, in document order, deduplicated. */
  function collectTurns() {
    const out = [];
    const seen = new Set();
    for (const n of document.querySelectorAll(USER_SEL)) {
      if (snap && snap.layer.contains(n)) continue;
      const t = resolveTurn(n);
      if (t === n && /^H[1-6]$/.test(n.tagName)) continue; // a lone "You said:" heading
      if (!seen.has(t)) { seen.add(t); out.push(t); }
    }
    if (out.length && document.querySelector('[data-virtualized-turn]')) {
      // The current app wraps every turn in a message block; anything outside (a sticky copy of
      // the prompt, a preview, another extension's UI) is not a turn. After switching chats in
      // the same tab, ChatGPT keeps the previous chat in a hidden scroll area (measured), so only
      // turns of the chat in the address bar count.
      return out.filter((t) => t.closest('[data-virtualized-turn]') && belongsToActiveChat(t));
    }
    if (out.length) return out;
    // Fallback for markup without data attributes: turns labelled by a hidden "You said:" heading.
    const scope = document.querySelector('main') || document.body;
    for (const h of scope.querySelectorAll('h4, h5, h6')) {
      if (!YOU_SAID.test(h.textContent || '') || collapseWs(h.textContent).length > 12) continue;
      if (h.closest('[' + GHOST_ATTR + ']')) continue; // our own snapshots are not messages
      const t = h.closest(TURN_SEL) || h.parentElement;
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }

  let anonId = 0;
  const anonKeys = new WeakMap();
  function keyOf(turn) {
    const msg = turn.matches('[data-message-id]') ? turn : turn.querySelector('[data-message-id]');
    const k = turn.getAttribute('data-turn-key') ||
      turn.getAttribute('data-turn-id') ||
      (msg && msg.getAttribute('data-message-id')) ||
      (turn.matches('[data-message-role]') && turn.id) ||
      turn.getAttribute('data-testid');
    if (k) return k;
    if (!anonKeys.has(turn)) anonKeys.set(turn, 'anon-' + (++anonId));
    return anonKeys.get(turn);
  }

  /** Version counter like "2/3" shown on edited prompts, outside the message text itself. */
  function findBranch(scope, msgs) {
    for (const n of scope.querySelectorAll('div, span')) {
      if (n.childElementCount !== 0) continue;
      const t = n.textContent;
      if (!t || t.length > 9) continue;
      const m = BRANCH_RE.exec(t);
      if (!m) continue;
      if (msgs.some((msg) => msg.contains(n))) continue;
      const cur = Number(m[1]);
      const total = Number(m[2]);
      if (total > 1 && cur >= 1 && cur <= total) return cur + '/' + total;
    }
    return '';
  }

  /**
   * Read a turn's preview. Returns text === null when ChatGPT has not rendered the turn's
   * contents yet.
   */
  function extract(turn) {
    const scope = userScope(turn);
    const msgs = userTextEls(scope);
    const raw = msgs.length ? msgs.map((m) => m.textContent || '').join(' ') : contentText(scope);
    let text = collapseWs(raw.slice(0, PREVIEW_MAX * 8)).replace(YOU_SAID, '');
    if (text.length > PREVIEW_MAX) text = text.slice(0, PREVIEW_MAX) + '…';
    const hasMedia = Boolean(scope.querySelector('img, picture, canvas, video'));
    let kind = 'text';
    if (!text) {
      if (hasMedia) kind = 'image';
      else if (msgs.length || turn.childElementCount > 0) kind = 'empty';
      else return { text: null, kind: 'pending', branch: '' };
    } else if (hasMedia) {
      kind = 'text+image';
    }
    return { text, kind, branch: findBranch(scope, msgs) };
  }

  function findScroller(start) {
    for (let n = start && start.parentElement; n && n !== document.body; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && n.scrollHeight > n.clientHeight + 4) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  function isDocScroller(sc) {
    return !sc || sc === document.scrollingElement || sc === document.documentElement || sc === document.body;
  }

  function getScroller() {
    if (scroller && scroller.isConnected) return scroller;
    const m = items.find((r) => r.el && r.el.isConnected);
    scroller = m ? findScroller(m.el) : null;
    return scroller;
  }

  /**
   * Viewport y of the scroll content's origin. A position in "content coordinates"
   * (rect.top - origin) equals the scrollTop that puts that point at the top of the scroller,
   * and it stays valid while ChatGPT unloads and reloads turns around it.
   */
  function contentOrigin(sc) {
    if (isDocScroller(sc)) return -window.scrollY;
    return sc.getBoundingClientRect().top - sc.scrollTop;
  }

  function mainEl() { return document.querySelector('main') || document.body; }

  let cachedMain = null;
  /** ChatGPT's <main>, cached (looked up again only when it is replaced). */
  function mainNow() {
    if (!cachedMain || !cachedMain.isConnected) cachedMain = document.querySelector('main');
    return cachedMain;
  }

  function headerBottom() {
    const m = mainEl();
    const candidates = [document.getElementById('page-header'), m.querySelector('header'), document.querySelector('header')];
    for (const h of candidates) {
      if (!h) continue;
      const r = h.getBoundingClientRect();
      if (r.height > 0 && r.height < 140 && r.top < 20) return r.bottom;
    }
    return 56;
  }

  function composerEl() {
    const ta = document.getElementById('prompt-textarea');
    if (ta) return ta.closest('form') || ta;
    const m = mainEl();
    return m.querySelector('form') || document.querySelector('form[data-type="unified-composer"]') || null;
  }

  /**
   * Horizontal extent of the message column. Samples a few messages around the current
   * prompt (not the whole conversation) so this stays cheap in very long chats.
   */
  function columnBounds(composerRect) {
    let left = Infinity;
    let right = -Infinity;
    const vh = innerHeight;
    const consider = (n) => {
      if (!n) return;
      const r = n.getBoundingClientRect();
      if (r.width === 0 || r.bottom < -vh || r.top > 2 * vh) return;
      left = Math.min(left, r.left);
      right = Math.max(right, r.right);
    };
    const center = activeIndex >= 0 ? activeIndex : 0;
    for (let i = Math.max(0, center - 3); i < Math.min(items.length, center + 4); i++) {
      const t = items[i].el;
      if (!t || !t.isConnected) continue;
      consider(t.querySelector(BUBBLE_SEL) || userTextEls(userScope(t))[0]);
      const inner = t.querySelector(ASSISTANT_SEL);
      if (inner) consider(inner);
      else {
        const next = t.nextElementSibling;
        if (next) consider(next.matches(ASSISTANT_SEL) ? next : next.querySelector(ASSISTANT_SEL));
      }
    }
    if (!isFinite(left)) {
      const all = document.querySelectorAll(ASSISTANT_SEL);
      for (let i = 0; i < all.length && i < 40; i++) consider(all[all.length - 1 - i]);
    }
    if (composerRect && composerRect.width) {
      left = Math.min(left, composerRect.left);
      right = Math.max(right, composerRect.right);
    }
    if (!isFinite(left)) {
      const r = mainEl().getBoundingClientRect();
      const mid = r.left + r.width / 2;
      return { left: mid - 384, right: mid + 384 };
    }
    return { left, right };
  }

  // ---------------------------------------------------------------- theme

  function parseRgb(s) {
    const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?/.exec(s || '');
    if (!m) return null;
    let a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (m[4] && m[4].endsWith('%')) a /= 100;
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }

  function pageBackground() {
    for (const n of [mainEl(), document.body, document.documentElement]) {
      if (!n) continue;
      const c = parseRgb(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.5) return c;
    }
    return null;
  }

  function isDark() {
    const html = document.documentElement;
    if (html.classList.contains('dark')) return true;
    if (html.classList.contains('light')) return false;
    const attr = html.getAttribute('data-theme') || html.getAttribute('data-color-mode');
    if (attr === 'dark') return true;
    if (attr === 'light') return false;
    const c = pageBackground();
    if (c) return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255 < 0.45;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function applyTheme() {
    if (host) host.setAttribute('data-theme', isDark() ? 'dark' : 'light');
  }

  // ---------------------------------------------------------------- conversation model
  //
  // The current ChatGPT app keeps only two or three turns in the page and removes the rest
  // while you scroll. So the list is not rebuilt from the page each time: every prompt seen
  // is remembered (text plus position in the scroll content) until the conversation changes.
  // A prompt that disappears from the middle of the rendered range was edited away or
  // belongs to another branch, and is dropped. A prompt outside that range was only unloaded.

  /**
   * 'c:<id>' for a chat, 't:<id>' for a Temporary Chat (?temporary-chat=true: never remembered,
   * never loaded again in the background; ChatGPT cannot reopen one), 'p:<path>' for other pages.
   */
  function computeConvKey() {
    const id = urlConversationId();
    if (!id) return 'p:' + location.pathname;
    return (/[?&]temporary-chat=true(&|$)/.test(location.search) ? 't:' : 'c:') + id;
  }

  function newRecord(key) {
    return { key, el: null, text: null, kind: 'pending', branch: '', y: 0, h: 0, measured: false,
      prevY: null, prevBottom: null, gapBefore: false, nextKey: undefined, isFirst: false, isLast: false, fromMemory: false, firstFromMemory: false, confirmed: false, confirmedNext: undefined, confirmedLast: false, index: 0, li: null, mk: null, stale: true };
  }

  function resetConversation() {
    if (scanCancel) scanCancel('switch');
    clearTimeout(autoScanTimer);
    autoScanTimer = 0;
    clearTimeout(recheckTimer);
    recheckTimer = 0;
    rechecks = 0;
    pendingJump = -1;
    items = [];
    recByKey = new Map();
    dirty = new Set();
    activeIndex = -1;
    markedRec = null;
    scroller = null;
    flyout = false;
    virtualized = false;
    complete = true;
    topKnown = true;
    numberLimit = Infinity;
    container = null;
    destroySnapshots();
    stopBackground();
    pendingCopies.clear();
    if (ui) {
      ui.search.value = '';
      query = '';
      ui.list.replaceChildren();
      ui.track.replaceChildren();
      hideTip();
    }
    structureVersion++;
  }

  function checkRoute() {
    const k = computeConvKey();
    if (k !== convKey) {
      if (convKey) saveMemoryNow(); // keep what we learnt about the chat we are leaving
      // A chat you just started keeps its messages (and their local id) when it gets its real id.
      if (isLocalKey(convKey)) for (const [tag, owner] of localOwner) if (owner === convKey) localOwner.set(tag, k);
      convKey = k;
      resetConversation();
      loadMemory(k);
      return true;
    }
    return false;
  }

  function schedule() {
    if (!running) return;
    if (document.hidden) { hiddenPending = true; return; }
    const now = performance.now();
    if (!firstScheduledAt) firstScheduledAt = now;
    clearTimeout(debounceTimer);
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, MAX_WAIT_MS - (now - firstScheduledAt)));
    debounceTimer = setTimeout(runUpdate, wait);
  }

  function runUpdate() {
    firstScheduledAt = 0;
    debounceTimer = 0;
    if (!running) return;
    if (!extAlive()) { stop(); return; } // extension was reloaded or removed
    const routeChanged = checkRoute();
    update(routeChanged);
  }

  function refreshContent(rec) {
    const res = extract(rec.el);
    if (res.text === null && rec.kind !== 'pending') return false; // not rendered yet: keep what we saw
    const changed = rec.text !== res.text || rec.kind !== res.kind || rec.branch !== res.branch;
    rec.text = res.text;
    rec.kind = res.kind;
    rec.branch = res.branch;
    return changed;
  }

  function mergeByY(a, b) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) out.push(a[i].y <= b[j].y ? a[i++] : b[j++]);
    while (i < a.length) out.push(a[i++]);
    while (j < b.length) out.push(b[j++]);
    return out;
  }

  function update(force) {
    const turns = collectTurns();
    const vt = document.querySelector('[data-virtualized-turn]');
    virtualized = vt ? true : (turns.length ? false : virtualized);
    if (turns.length && (!scroller || !scroller.isConnected || !scroller.contains(turns[0]))) scroller = findScroller(turns[0]);
    const origin = virtualized ? contentOrigin(scroller) : 0;
    const mounted = [];
    const mountedSet = new Set();
    let contentChanged = false;

    for (const t of turns) {
      const key = keyOf(t);
      let rec = recByKey.get(key);
      if (rec && mountedSet.has(rec)) continue;
      if (!rec) { rec = newRecord(key); recByKey.set(key, rec); }
      const swapped = rec.el !== t;
      rec.el = t;
      if (swapped || dirty.has(t) || rec.text === null) {
        if (refreshContent(rec)) { rec.stale = true; contentChanged = true; }
      }
      if (virtualized) {
        const b = blockOf(t).getBoundingClientRect();
        rec.prevY = rec.measured ? rec.y : null;
        rec.y = b.top - origin;
        rec.h = b.height;
        rec.measured = true;
      }
      mounted.push(rec);
      mountedSet.add(rec);
    }
    dirty.clear();

    let next;
    if (!virtualized) {
      for (const r of items) if (!mountedSet.has(r)) recByKey.delete(r.key);
      next = mounted;
    } else {
      next = reconcileVirtual(mounted, mountedSet, origin);
    }

    let structureChanged = force || next.length !== items.length;
    for (let i = 0; i < next.length; i++) {
      if (!structureChanged && items[i] !== next[i]) structureChanged = true;
      next[i].index = i;
    }
    items = next;
    // Keep "current" on the same prompt when earlier ones are inserted before it.
    activeIndex = markedRec && recByKey.get(markedRec.key) === markedRec ? markedRec.index : -1;
    if (markedRec && activeIndex < 0) markedRec = null;
    if (updateCompleteness()) contentChanged = true;
    if (structureChanged) structureVersion++;
    if (structureChanged || contentChanged || renderedVersion !== structureVersion) {
      render();
      ensureObservedLayoutTargets();
      requestLayout();
    }
    scheduleActive();
    updateSnapshots();
    if (structureChanged || contentChanged) scheduleMemorySave();
    maybeAutoScan();
  }

  /**
   * Merge the turns ChatGPT has in the page now with everything remembered, using only what is
   * observed, never remembered positions (ChatGPT re-measures heights as you scroll, so they drift):
   *  - ChatGPT always shows one unbroken run of turns. A remembered prompt that sits between two
   *    turns shown now, but is not shown, was really removed (edited away / another branch).
   *  - When the last turn shown is the end of the conversation, remembered prompts after it are gone.
   *  - Everything else is only unloaded and stays, in its remembered order.
   * Positions of unloaded prompts are then rebuilt from the turns shown and remembered heights.
   */
  function reconcileVirtual(mounted, mountedSet, origin) {
    if (!mounted.length) { for (const r of items) if (!mountedSet.has(r)) r.el = null; return items.slice(); }
    let first = mounted[0];
    let last = mounted[mounted.length - 1];

    const cont = turnContainer(blockOf(first.el));
    if (cont) {
      // Content box: padding above the first turn is not a missing prompt.
      const cr = cont.getBoundingClientRect();
      const cs = getComputedStyle(cont);
      const padTop = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.borderTopWidth) || 0);
      const padBottom = (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
      container = {
        el: cont,
        boxTop: cr.top - origin + (parseFloat(cs.borderTopWidth) || 0), // origin for absolutely placed snapshots
        top: cr.top - origin + padTop,
        height: cr.height - padTop - padBottom, // the box itself; snapshots may overflow it
        ref: cr.top - origin + padTop
      };
      // While older messages are still to be fetched, ChatGPT keeps a loading area above the
      // turns inside the thread element. Measure from the thread's top so that shows as missing.
      const nav = first.el.closest(NAV_SEL);
      if (nav) {
        const nr = nav.getBoundingClientRect();
        const ns = getComputedStyle(nav);
        container.ref = nr.top - origin + (parseFloat(ns.paddingTop) || 0) + (parseFloat(ns.borderTopWidth) || 0);
      }
    }

    // Stand-ins: while ChatGPT loads older messages it can show a prompt under a temporary id
    // (measured on your chat: prompt 7 appeared as another turn, prompts 5 and 6 not at all, and
    // all three under their real ids once loaded). A turn not in a confirmed list is a stand-in
    // when the confirmed list already has a prompt in its place: right after a known prompt that
    // has a confirmed next one, right before one that has a confirmed previous one, or on its own
    // anywhere but the chat's end. It is left out (and only a lasting mismatch is re-checked);
    // new prompts appear at the end, after an edit through the re-check.
    const inItems = new Set(items);
    const prevOf = new Set();
    for (const r of items) if (r.confirmed && r.confirmedNext) prevOf.add(r.confirmedNext);
    const settled = items.length > 0 && items.every((r) => r.confirmed);
    const end = mounted[mounted.length - 1];
    const runAtEnd = Boolean(container) && end.y + end.h >= container.top + container.height - 40; // new prompts below
    const standIns = mounted.filter((r, i) => {
      if (inItems.has(r)) return false;
      const before = mounted[i - 1];
      const after = mounted[i + 1];
      const knownBefore = before && inItems.has(before);
      const knownAfter = after && inItems.has(after);
      if (knownBefore && before.confirmed && before.confirmedNext) return true;
      if (knownAfter && after.confirmed && prevOf.has(after.key)) return true;
      return settled && !knownBefore && !knownAfter && !runAtEnd;
    });
    if (standIns.length) {
      lastMismatchAt = performance.now();
      scheduleRecheck();
      for (const r of standIns) mountedSet.delete(r);
      mounted = mounted.filter((r) => mountedSet.has(r));
      if (!mounted.length) { for (const r of items) r.el = null; return items.slice(); }
      first = mounted[0];
      last = mounted[mounted.length - 1];
    }

    // Observed facts about the turns shown now.
    let gapPx = 12;
    for (let i = 0; i < mounted.length; i++) {
      const r = mounted[i];
      if (i + 1 < mounted.length) {
        r.nextKey = mounted[i + 1].key; // seen directly followed by this prompt
        gapPx = Math.max(0, mounted[i + 1].y - (r.y + r.h));
      }
      if (i > 0) r.isFirst = false;
    }
    if (container) {
      // The first prompt shown is the chat's first when nothing is above it in the container and
      // ChatGPT has no older messages left to fetch.
      if (first.y - container.top <= 40 && !moreHistoryPending()) first.isFirst = true;
      last.isLast = last.y + last.h >= container.top + container.height - 40;
      if (last.isLast) last.nextKey = null;
    }
    lastGapPx = gapPx;

    const prevIndex = new Map(items.map((r, i) => [r, i]));
    const known = mounted.filter((r) => prevIndex.has(r));
    const gone = new Set(); // what the page suggests was removed
    if (known.length >= 2) {
      const idx = known.map((r) => prevIndex.get(r));
      const lo = Math.min(...idx);
      const hi = Math.max(...idx);
      for (let i = lo + 1; i < hi; i++) if (!mountedSet.has(items[i])) gone.add(items[i]);
    }
    if (last.isLast && known.length) {
      const from = Math.max(...known.map((r) => prevIndex.get(r)));
      for (let i = from + 1; i < items.length; i++) if (!mountedSet.has(items[i])) gone.add(items[i]);
    }
    // One glance at the page is not enough to drop a prompt the whole-chat load confirmed: while
    // ChatGPT loads older messages it can briefly show a turn under a temporary id, or out of
    // place (measured on chatgpt.com). Those are only re-checked, by loading the chat again in the
    // background; prompts only ever seen on screen (temporary ids among them) go at once.
    const deleted = new Set();
    let contradicted = false;
    for (const r of gone) { if (r.confirmed) contradicted = true; else deleted.add(r); }
    // Confirmed prompts shown in another order than confirmed are a contradiction too.
    for (let i = 1; i < known.length; i++) {
      if (prevIndex.get(known[i]) < prevIndex.get(known[i - 1]) && known[i].confirmed && known[i - 1].confirmed) contradicted = true;
    }
    if (contradicted) {
      lastMismatchAt = performance.now();
      // Keep the confirmed list exactly as it is (order and neighbours) until the re-check says
      // otherwise; moving prompts around here is what left holes in the numbering in 1.5.1.
      scheduleRecheck();
      return keepConfirmedOrder(mounted, mountedSet, deleted, gapPx);
    }

    const kept = [];
    for (const r of items) {
      if (mountedSet.has(r)) continue;
      r.el = null;
      if (deleted.has(r)) { recByKey.delete(r.key); continue; }
      kept.push(r);
    }
    let ins;
    if (known.length) {
      const pi = prevIndex.get(known[0]);
      ins = kept.filter((r) => prevIndex.get(r) < pi).length;
    } else {
      // A window not touching anything known yet: remembered prompts come before ones that are
      // new since the last visit; otherwise go by position.
      ins = kept.filter((r) => r.fromMemory || r.y < first.y).length;
    }
    const next = kept.slice(0, ins).concat(mounted, kept.slice(ins));

    // Rebuild positions of unloaded prompts outward from the turns shown now. Where two prompts
    // were seen next to each other, chain them; across an unknown stretch keep the old position.
    const s = ins;
    const e = ins + mounted.length - 1;
    for (let i = e + 1; i < next.length; i++) {
      const p = next[i - 1];
      const r = next[i];
      const chained = p.y + p.h + gapPx;
      r.y = p.nextKey === r.key ? chained : Math.max(r.y, chained);
    }
    for (let i = s - 1; i >= 0; i--) {
      const n = next[i + 1];
      const r = next[i];
      const chained = n.y - gapPx - r.h;
      r.y = r.nextKey === n.key ? chained : Math.min(r.y, chained);
    }
    return next;
  }

  /**
   * The page contradicts the confirmed list for now: keep every confirmed prompt where it is and
   * drop only unconfirmed ones the page says are gone. Turns not known yet are left out until the
   * re-check: during ChatGPT's loading they are usually a listed prompt under a temporary id, and
   * after an edit the re-check brings the new version in a few seconds later. Positions are
   * chained from the turns shown, never past one further down.
   */
  function keepConfirmedOrder(mounted, mountedSet, deleted, gapPx) {
    const next = [];
    for (const r of items) {
      if (!mountedSet.has(r)) r.el = null;
      if (deleted.has(r)) { if (recByKey.get(r.key) === r) recByKey.delete(r.key); continue; }
      next.push(r);
    }
    const firstShown = next.findIndex((r) => mountedSet.has(r));
    if (firstShown < 0) return next;
    for (let i = firstShown + 1; i < next.length; i++) {
      if (!mountedSet.has(next[i])) next[i].y = next[i - 1].y + next[i - 1].h + gapPx;
    }
    let cap = Infinity;
    for (let i = next.length - 1; i >= 0; i--) {
      if (mountedSet.has(next[i])) cap = next[i].y; else if (next[i].y > cap) next[i].y = cap;
    }
    for (let i = firstShown - 1; i >= 0; i--) next[i].y = next[i + 1].y - gapPx - next[i].h;
    return next;
  }

  /**
   * In the virtualized app, prompts can be missing from our list until ChatGPT has shown them
   * once. Unknown stretches are where two listed prompts were never seen next to each other,
   * before a first prompt not seen at the top of the chat, or after a last one not seen at its end.
   * Returns true when anything visible changed.
   */
  function updateCompleteness() {
    const prev = complete + '|' + topKnown + '|' + numberLimit;
    if (!virtualized || !items.length) {
      complete = true;
      topKnown = true;
      numberLimit = Infinity;
      for (const r of items) if (r.gapBefore) { r.gapBefore = false; r.stale = true; }
    } else {
      topKnown = items[0].isFirst === true && (!moreHistoryPending() || items[0].firstFromMemory === true);
      complete = topKnown;
      numberLimit = topKnown ? items.length : 0;
      if (items[0].gapBefore) { items[0].gapBefore = false; items[0].stale = true; }
      for (let i = 1; i < items.length; i++) {
        const p = items[i - 1];
        const gap = p.nextKey !== items[i].key && p.confirmedNext !== items[i].key;
        if (items[i].gapBefore !== gap) { items[i].gapBefore = gap; items[i].stale = true; }
        if (gap) { complete = false; if (numberLimit > i) numberLimit = i; }
      }
      const end = items[items.length - 1];
      if (!end.isLast && !end.confirmedLast) complete = false;
    }
    const changed = prev !== complete + '|' + topKnown + '|' + numberLimit;
    if (changed) for (const r of items) r.stale = true;
    return changed;
  }

  /**
   * ChatGPT shows a loading indicator ([data-loading-indicator], in a 56 px area of the thread)
   * while older messages are still to be fetched. Its position differs between chats, so look
   * for the element itself (ignoring indicators inside messages, such as "thinking").
   */
  function moreHistoryPending() {
    // Look in the visible chat only: a previously opened chat can still be in the page, hidden.
    const sc = scroller && scroller.isConnected ? scroller : null;
    const scope = (sc && sc.querySelector(NAV_SEL)) ||
      Array.from(document.querySelectorAll(NAV_SEL)).find((n) => n.getBoundingClientRect().height > 0) || mainNow();
    if (!scope) return false;
    for (const e of scope.querySelectorAll('[data-loading-indicator]')) {
      if (e.closest('[data-virtualized-turn]')) continue;
      if (e.getBoundingClientRect().height > 0) return true;
    }
    return false;
  }

  function numberFor(item) {
    return item.index < numberLimit ? String(item.index + 1) : '';
  }

  // ---------------------------------------------------------------- rendering

  function labelFor(item) {
    if (item.text) return item.text;
    if (item.kind === 'image') return 'Image prompt';
    if (item.kind === 'empty') return 'Prompt without text';
    const n = numberFor(item);
    return 'Prompt ' + (n ? n + ' ' : '') + '(not loaded yet)';
  }

  function tickLength(item) {
    // Tick length hints at prompt length: short ask vs. long paste.
    const n = item.text ? item.text.length : 0;
    if (!n) return 8;
    return Math.round(7 + 13 * Math.min(1, Math.log(n + 1) / Math.log(PREVIEW_MAX + 1)));
  }

  function buildLi(item) {
    const li = el('li');
    const b = el('button', 'item');
    b.type = 'button';
    const num = el('span', 'num');
    const node = el('span', 'node'); // thread segment + dot
    node.setAttribute('aria-hidden', 'true');
    const body = el('span', 'body');
    const txt = el('span', 'txt');
    const meta = el('span', 'meta');
    body.append(txt, meta);
    b.append(num, node, body);
    li.appendChild(b);
    b.addEventListener('click', () => jumpTo(item.index));
    // Long prompts are cut to two lines; hovering one shows it whole beside the panel.
    b.addEventListener('pointerenter', () => {
      clearTimeout(tipTimer);
      hideTip();
      tipTimer = setTimeout(() => {
        if (txt.scrollHeight > txt.clientHeight + 1 && b.matches(':hover')) showTip(item, b, ui.panel);
      }, 450);
    });
    b.addEventListener('pointerleave', hideTipSoon);
    item.li = li;
    item.liNum = num;
    item.liTxt = txt;
    item.liMeta = meta;
    return li;
  }

  function buildMarker(item) {
    const b = el('button', 'mk');
    b.type = 'button';
    const tick = el('span', 'tick');
    b.appendChild(tick);
    b.addEventListener('click', () => jumpTo(item.index));
    b.addEventListener('pointerenter', () => showTip(item, b));
    b.addEventListener('pointerleave', hideTipSoon);
    b.addEventListener('focus', () => showTip(item, b));
    b.addEventListener('blur', hideTipSoon);
    item.mk = b;
    item.mkTick = tick;
    return b;
  }

  function paintItem(item) {
    const label = labelFor(item);
    const num = numberFor(item);
    item.liNum.textContent = num;
    item.liTxt.textContent = label;
    item.liTxt.classList.toggle('placeholder', !item.text);
    const meta = [];
    if (item.kind === 'text+image') meta.push('with image');
    if (item.branch) meta.push('version ' + item.branch);
    item.liMeta.textContent = meta.join(', ');
    item.liMeta.hidden = meta.length === 0;
    const aria = 'Go to prompt ' + (num ? num + ': ' : ': ') + label.slice(0, 120);
    item.li.firstChild.setAttribute('aria-label', aria);
    item.mk.setAttribute('aria-label', aria);
    item.li.classList.toggle('gap-before', item.gapBefore);
    item.mk.classList.toggle('gap-before', item.gapBefore);
    item.mkTick.style.width = tickLength(item) + 'px';
    item.mk.classList.toggle('branch', Boolean(item.branch));
    item.stale = false;
  }

  function render() {
    if (!ui) return;
    const rebuild = renderedVersion !== structureVersion;
    if (rebuild) {
      const lf = document.createDocumentFragment();
      const mf = document.createDocumentFragment();
      for (const item of items) {
        if (!item.li) buildLi(item);
        if (!item.mk) buildMarker(item);
        paintItem(item);
        lf.appendChild(item.li);
        mf.appendChild(item.mk);
      }
      ui.list.replaceChildren(lf);
      ui.track.replaceChildren(mf);
      renderedVersion = structureVersion;
      markActive(activeIndex, true);
    } else {
      for (const item of items) if (item.stale) paintItem(item);
    }
    const missing = virtualized && !complete && !scanning;
    const busy = Boolean(bg && !bg.quiet);
    ui.more.hidden = !missing && !busy;
    ui.more.disabled = busy;
    ui.more.classList.toggle('busy', busy);
    ui.panel.classList.toggle('loading', busy);
    ui.railMore.hidden = !missing || busy;
    ui.moreText.textContent = busy
      ? 'Loading the whole chat\u2026' + (bg.found ? ' ' + bg.found + ' found' : '')
      : topKnown ? 'Find missing prompts' : 'Find earlier prompts';
    ui.root.classList.toggle('incomplete', virtualized && !complete);
    applyFilter();
    ui.root.hidden = items.length === 0;
    updateListFades();
  }

  let shownCount = 0;

  /** Header, rail and pill counters: position while reading, match count while filtering. */
  function updateCounters() {
    if (!ui) return;
    const n = items.length;
    const q = query.trim();
    const cur = items[activeIndex];
    const pos = cur ? numberFor(cur) : '';
    if (q) ui.count.textContent = shownCount === 0 ? 'No matches' : shownCount === 1 ? '1 match' : shownCount + ' matches';
    else if (virtualized && !complete) ui.count.textContent = n + (bg && !bg.quiet ? ' so far' : ' found so far');
    else ui.count.textContent = pos ? pos + ' of ' + n : String(n);
    ui.railCount.textContent = pos || String(n);
    ui.railCount.title = (pos ? 'Prompt ' + pos + ' of ' + n : n + ' prompts') + '. Drag to move.';
    ui.tabCount.textContent = String(n);
    ui.tabPos.textContent = pos;
    // Reading progress along the panel's top edge: how far through the chat you are.
    const showProgress = Boolean(pos) && !q && complete && n > 1;
    ui.panel.style.setProperty('--progress', showProgress ? String((activeIndex + 1) / n) : '0');
    ui.panel.classList.toggle('has-progress', showProgress);
  }

  /** Soft fade at the list's top/bottom edge only when there is more to scroll to. */
  function updateListFades() {
    if (!ui) return;
    const l = ui.list;
    l.classList.toggle('fade-top', l.scrollTop > 2);
    l.classList.toggle('fade-bottom', l.scrollTop + l.clientHeight < l.scrollHeight - 2);
  }

  function applyFilter() {
    const q = query.trim().toLowerCase();
    let shown = 0;
    for (const item of items) {
      const match = !q || labelFor(item).toLowerCase().includes(q);
      if (item.li) item.li.hidden = !match;
      if (item.mk) item.mk.classList.toggle('dim', Boolean(q) && !match);
      if (match) shown++;
    }
    shownCount = shown;
    ui.empty.hidden = !(q && shown === 0);
    if (q && shown === 0) ui.empty.textContent = 'No prompt contains “' + query.trim() + '”.';
    ui.clear.hidden = !query;
    updateCounters();
    updateListFades();
  }

  // ---------------------------------------------------------------- active prompt

  function scheduleActive() {
    if (activeRaf || !running) return;
    activeRaf = requestAnimationFrame(() => {
      activeRaf = 0;
      if (performance.now() < suppressActiveUntil) return;
      computeActive();
    });
  }

  /** Content-coordinate top of a prompt: live when it is in the page, remembered otherwise. */
  function posOf(rec, origin) {
    if (rec.el && rec.el.isConnected) rec.y = blockOf(rec.el).getBoundingClientRect().top - origin;
    return rec.y;
  }

  function computeActive() {
    const n = items.length;
    if (!n) return;
    const sc = getScroller();
    const origin = contentOrigin(sc);
    const refY = cachedHeaderBottom + Math.min(120, innerHeight * 0.18) - origin;
    let lo = 0;
    let hi = n - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (posOf(items[mid], origin) <= refY) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans < 0) ans = 0;
    // At the very bottom, a short last prompt may never reach the reference line.
    if (sc && sc.scrollHeight - (isDocScroller(sc) ? window.scrollY + innerHeight : sc.scrollTop + sc.clientHeight) < 4 && ans < n - 1) {
      const lastTop = posOf(items[n - 1], origin) + origin;
      if (lastTop < innerHeight * 0.75) ans = n - 1;
    }
    markActive(ans, false);
  }

  let markedRec = null; // the prompt currently styled as current (tracked by identity, not index)

  function markActive(i, force) {
    if (!ui) return;
    const cur = items[i] || null;
    if (cur === markedRec && i === activeIndex && !force) return;
    const prev = markedRec;
    if (prev && prev !== cur) {
      if (prev.li) { prev.li.classList.remove('cur'); prev.li.firstChild.classList.remove('active'); prev.li.firstChild.removeAttribute('aria-current'); }
      if (prev.mk) prev.mk.classList.remove('active');
    }
    markedRec = cur;
    activeIndex = cur ? i : -1;
    ui.list.classList.toggle('has-cur', Boolean(cur));
    ui.track.classList.toggle('has-cur', Boolean(cur));
    updateCounters();
    if (!cur) return;
    if (cur.li) {
      cur.li.classList.add('cur');
      cur.li.firstChild.classList.add('active');
      cur.li.firstChild.setAttribute('aria-current', 'true');
      keepVisible(ui.list, cur.li);
    }
    if (cur.mk) { cur.mk.classList.add('active'); keepVisible(ui.track, cur.mk); }
  }

  /** Scroll a panel list (never the page) so the given child is visible. */
  function keepVisible(container, child) {
    if (!container.clientHeight || child.hidden) return;
    const top = child.offsetTop; // containers are position: relative
    const bottom = top + child.offsetHeight;
    if (top < container.scrollTop) container.scrollTop = top - 6;
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight + 6;
  }

  // ---------------------------------------------------------------- jump & highlight

  let jumpToken = 0;
  let lastWheelAt = -1e9; // last wheel event anywhere, to tell trackpad momentum from new scrolling

  function lookupByKey(key) {
    if (virtualized) {
      try {
        for (const n of document.querySelectorAll('[data-turn-key="' + CSS.escape(key) + '"]')) {
          if (belongsToActiveChat(n)) return n; // not a copy in a chat kept hidden
        }
      } catch { /* invalid selector: fall through */ }
    }
    for (const t of collectTurns()) if (keyOf(t) === key) return t;
    return null;
  }

  /** The turn showing this prompt under another (temporary) id, matched by its text. */
  function lookupByText(rec) {
    if (!rec.text || rec.text.length < 12) return null;
    for (const t of collectTurns()) {
      if (recByKey.get(keyOf(t)) && inList(recByKey.get(keyOf(t)))) continue;
      if (extract(t).text === rec.text) return t;
    }
    return null;
  }
  function inList(r) { return items[r.index] === r; }

  const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn']);

  /** A deliberate action by you: not a resting trackpad's tiny scrolls, not a lone modifier key. */
  function isRealInput(e) {
    if (e.type === 'wheel') return Math.abs(e.deltaY) + Math.abs(e.deltaX) >= 4;
    if (e.type === 'keydown') return !MODIFIER_KEYS.has(e.key);
    return true;
  }

  /** Watch for the user taking over the scroll (touch, keys, clicks in the page; wheel optional). */
  function watchUserInput(onInput, withWheel = true, strict = false) {
    const inputs = withWheel ? ['wheel', 'touchstart', 'keydown', 'pointerdown'] : ['touchstart', 'keydown', 'pointerdown'];
    const handler = (e) => {
      if (host && e.composedPath().includes(host)) return;
      if (strict && !isRealInput(e)) return;
      onInput();
    };
    inputs.forEach((t) => window.addEventListener(t, handler, { passive: true, capture: true }));
    return () => inputs.forEach((t) => window.removeEventListener(t, handler, { capture: true }));
  }

  /**
   * Trackpads keep sending wheel events for about a second after a flick (momentum). Those must
   * not cancel a jump, and must not carry the page away from where we jumped. Momentum arrives
   * as an unbroken stream; a new gesture starts after a pause. So during a jump: events that
   * continue a stream that began before the jump are swallowed; a fresh one means "the user took over".
   */
  let wheelGuardOff = null;

  function guardWheel(onUserScroll) {
    if (wheelGuardOff) wheelGuardOff(); // a newer jump replaces the previous shield
    let prev = lastWheelAt;
    const streamFromBefore = performance.now() - lastWheelAt < 150;
    let off = null;
    const onWheel = (e) => {
      if (host && e.composedPath().includes(host)) return; // scrolling the panel itself
      const now = performance.now();
      const gap = now - prev;
      prev = now;
      if (streamFromBefore && gap < 150) { e.preventDefault(); return; } // leftover momentum
      off(); // a fresh gesture: the user is scrolling now
      onUserScroll();
    };
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    // Stays up until the momentum stream has ended (a pause), even after the jump itself is done.
    const timer = setInterval(() => { if (performance.now() - prev > 200 || performance.now() - started > 3000) off(); }, 100);
    const started = performance.now();
    off = () => {
      window.removeEventListener('wheel', onWheel, { capture: true });
      clearInterval(timer);
      if (wheelGuardOff === off) wheelGuardOff = null;
    };
    wheelGuardOff = off;
    return { stopReporting: () => { onUserScroll = () => {}; } };
  }

  let pendingJump = -1; // a prompt clicked while the chat was loading

  function jumpTo(index) {
    const rec = items[index];
    if (!rec) return;
    if (scanning) { // stop loading, then go there
      pendingJump = index;
      if (scanCancel) scanCancel('stop');
      return;
    }
    const token = ++jumpToken;
    suppressActiveUntil = performance.now() + 5000;
    markActive(index, false);
    const sc = getScroller();
    const box = isDocScroller(sc) ? null : sc;
    const curTop = () => (box ? box.scrollTop : window.scrollY);
    const viewH = () => (box ? box.clientHeight : innerHeight) || 800;
    const scrollToTop = (top, behavior) => (box || window).scrollTo({ top: Math.max(0, top), behavior });
    const offset = () => headerBottom() + 12;
    const targetEl = () => (rec.el && rec.el.isConnected ? rec.el : lookupByKey(rec.key) || lookupByText(rec));
    const maxTop = () => (box ? box.scrollHeight - box.clientHeight : document.scrollingElement.scrollHeight - innerHeight);
    // The newest prompt of a chat often cannot reach the header (too little below it): go as far
    // as the page scrolls, and count that as arrived.
    const destFor = (node) => Math.max(0, Math.min(maxTop(), curTop() + blockOf(node).getBoundingClientRect().top - offset()));
    const destFromRecord = () => rec.y + (box ? box.getBoundingClientRect().top : 0) - offset();
    const ours = () => running && token === jumpToken;

    let userTookOver = false;
    const takeOver = () => { userTookOver = true; };
    const unwatch = watchUserInput(takeOver, false);
    const guard = guardWheel(takeOver);
    const end = () => {
      unwatch();
      guard.stopReporting();
      if (!ours()) return;
      suppressActiveUntil = 0;
      if (flyout) { flyout = false; requestLayout(); }
      scheduleActive();
    };

    // Keep the target under the header until it stops moving: content above can still re-render.
    // One loop for the whole landing. While the prompt is on the page, keep it under the header
    // (answers above often grow after loading images and push it down). If ChatGPT unloads it
    // again because of such a shift, go back to finding it. Done when it has stayed put for
    // 1.5 s; any scroll, key or tap from you, or another scroll of the page, ends it at once.
    const run = () => {
      let flashed = false;
      let stillSince = performance.now();
      let lastAim = -1e9;
      const started = performance.now();
      let until = started + 6000;
      let told = false;
      let expected = curTop(); // the scroll position we last set
      const contentHeight = () => (box ? box.scrollHeight : document.scrollingElement.scrollHeight);
      let lastHeight = contentHeight();
      const step = () => {
        const now = performance.now();
        if (!ours() || userTookOver || now > until) { end(); return; }
        // ChatGPT shifts the scroll position itself while it re-measures messages (always together
        // with a change in the chat's height, measured on chatgpt.com). That is not someone
        // scrolling. A move without a height change is: let go.
        const height = contentHeight();
        if (Math.abs(curTop() - expected) > 2 && height === lastHeight) { end(); return; }
        // ChatGPT is still fetching older messages on the way to this prompt: keep going while
        // they keep arriving (each batch is a round trip to its server), up to 25 s in all.
        if (height !== lastHeight && !targetEl()) until = Math.min(started + 25000, Math.max(until, now + 3000));
        lastHeight = height;
        const node = targetEl();
        if (node) {
          if (!flashed) { flash(node); flashed = true; }
          const want = destFor(node);
          if (Math.abs(want - curTop()) > 4) { scrollToTop(want, 'auto'); stillSince = now; }
          else if (now - stillSince > 1500) { end(); return; }
        } else {
          stillSince = now;
          if (now - lastAim > 130) { lastAim = now; aim(); }
          if (!told && now - started > 900 && moreHistoryPending()) {
            told = true;
            const num = numberFor(rec);
            toast('ChatGPT is loading older messages' + (num ? ' to reach prompt ' + num : '') + '\u2026');
          }
        }
        expected = curTop();
        requestAnimationFrame(step);
      };
      step();
    };

    // Move toward a prompt that is not on the page: re-anchor remembered positions on the turns
    // shown now, then aim again. Each step lands closer, because the estimate only spans the
    // turns in between.
    const aim = () => {
      update(false);
      const order = new Map(items.map((r, i) => [r.key, i]));
      const present = collectTurns().map((t) => order.get(keyOf(t))).filter((i) => i !== undefined);
      let dir = 0;
      if (present.length) dir = index < Math.min(...present) ? -1 : index > Math.max(...present) ? 1 : 0;
      else dir = destFromRecord() < curTop() ? -1 : 1;
      if (!dir) return;
      const guess = destFromRecord();
      const sameWay = (guess - curTop()) * dir > viewH() * 0.25;
      scrollToTop(sameWay ? guess : curTop() + dir * viewH() * 0.8, 'auto');
    };

    const node = targetEl();
    if (!node) { scrollToTop(destFromRecord(), 'auto'); run(); return; }
    const dest = destFor(node);
    // Glide only for short hops when nothing else is moving the page; otherwise go straight there
    // (a smooth scroll is cancelled by any trackpad momentum still arriving).
    const glide = !reducedMotion() && performance.now() - lastWheelAt > 400 && Math.abs(dest - curTop()) < viewH() * 2;
    if (!glide) { scrollToTop(dest, 'auto'); run(); return; }
    scrollToTop(dest, 'smooth');
    const eventTarget = box || window;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      eventTarget.removeEventListener('scrollend', finish);
      if (!ours()) { unwatch(); guard.stopReporting(); return; }
      run();
    };
    eventTarget.addEventListener('scrollend', finish, { once: true });
    setTimeout(finish, 900);
  }

  function findBubble(turn) {
    const msg = turn.querySelector(BUBBLE_SEL) || userTextEls(userScope(turn))[0] || turn;
    // Look a few levels down for the rounded, filled prompt bubble; fall back to the message.
    const queue = [msg];
    for (let seen = 0; queue.length && seen < 40; seen++) {
      const n = queue.shift();
      const cs = getComputedStyle(n);
      const bg = parseRgb(cs.backgroundColor);
      if (bg && bg.a > 0.05 && parseFloat(cs.borderTopLeftRadius) > 4) return n;
      for (const c of n.children) queue.push(c);
    }
    return msg;
  }

  function flash(turn) {
    const target = findBubble(turn);
    if (!target || typeof target.animate !== 'function') return;
    const accent = host.getAttribute('data-theme') === 'dark' ? '163, 173, 255' : '61, 79, 214';
    target.animate([
      { outline: '2px solid rgba(' + accent + ', 0.95)', outlineOffset: '-2px' },
      { outline: '2px solid rgba(' + accent + ', 0.95)', outlineOffset: '-2px', offset: 0.35 },
      { outline: '2px solid rgba(' + accent + ', 0)', outlineOffset: '-2px' }
    ], { duration: reducedMotion() ? 900 : 1800, easing: 'ease-out' });
  }

  // ---------------------------------------------------------------- snapshots (no blank gaps)
  //
  // ChatGPT removes messages that are off screen and, when you scroll fast, adds them back only
  // once they are already in view, so you see blank space. Threadline keeps a static copy of each
  // message it has seen and shows it in exactly the space ChatGPT leaves empty. The moment
  // ChatGPT puts the real message back, the copy is hidden (same microtask, before painting).
  // Copies are not interactive, hidden from screen readers, stripped of ids and of the
  // attributes ChatGPT and Threadline use to find messages, and never leave the page.

  let snap = null; // { cont, layer, map: Map(key -> { box, sig, at, shown }), obs }

  const SNAP_STRIP = /^(id|name|for|aria-(controls|labelledby|describedby|owns|activedescendant)|data-(turn-.*|turn|message-.*|transcript-key|conversation-role|user-message-.*|accepted-prompt-id|chatgpt-.*|content-search-.*|search-result-target|dil-.*|response-.*|local-conversation-.*|final-response|testid|thread-.*|selected-text-overlay-target|markdown-copy|virtualized-turn.*))$/;
  const SNAP_DROP = 'iframe, video, audio, object, embed, canvas, script, form, input, textarea, select';
  const SNAP_FOCUS = 'a, button, [tabindex], [contenteditable]';

  function destroySnapshots() {
    if (!snap) return;
    snap.obs.disconnect();
    snap.layer.remove();
    snap = null;
  }

  function makeSnapshot(rec) {
    return makeCopyOf(blockOf(rec.el));
  }

  /** A read-only copy of one message block (from this page or from the background loader). */
  function makeCopyOf(block) {
    const copy = document.importNode(block, true);
    copy.querySelectorAll(SNAP_DROP).forEach((n) => n.remove());
    for (const n of [copy, ...copy.querySelectorAll('*')]) {
      for (const a of Array.from(n.attributes)) if (SNAP_STRIP.test(a.name)) n.removeAttribute(a.name);
    }
    copy.querySelectorAll(SNAP_FOCUS).forEach((n) => { n.setAttribute('tabindex', '-1'); n.removeAttribute('contenteditable'); });
    copy.style.marginTop = '0px';
    return copy;
  }

  /**
   * Show a copy only where the real message is absent AND it does not touch any real message.
   * ChatGPT re-measures heights after loading, so remembered positions can drift; this check
   * makes a copy over a real message impossible (measured on chatgpt.com: 0 frames).
   */
  function syncSnapshots() {
    if (!snap) return;
    const base = snap.cont.getBoundingClientRect().top + (snap.cont.clientTop || 0);
    const present = new Set();
    const real = [];
    for (const w of snap.cont.querySelectorAll('[data-virtualized-turn]')) {
      const t = w.querySelector('[data-turn-key]');
      if (t) present.add(t.getAttribute('data-turn-key'));
      const r = w.getBoundingClientRect();
      real.push([r.top - base, r.bottom - base]);
    }
    for (const [key, g] of snap.map) {
      let show = !present.has(key);
      if (show) {
        const top = g.top;
        const bottom = g.top + g.h;
        show = !real.some(([a, b]) => Math.min(b, bottom) - Math.max(a, top) > 0);
      }
      if (g.shown !== show) { g.box.style.display = show ? '' : 'none'; g.shown = show; }
    }
  }

  function updateSnapshots() {
    if (!prefs.fillGaps || !virtualized || !container || !container.el || !container.el.isConnected) {
      if (snap && (!prefs.fillGaps || !virtualized)) destroySnapshots();
      return;
    }
    const cont = container.el;
    if (getComputedStyle(cont).position === 'static') return; // nowhere safe to place copies
    if (!snap || snap.cont !== cont || !snap.layer.isConnected) {
      destroySnapshots();
      const layer = document.createElement('div');
      layer.setAttribute(GHOST_ATTR, '');
      layer.setAttribute('aria-hidden', 'true');
      // Clipped to the conversation's own box: copies can never add scrollable space.
      layer.style.cssText = 'position:absolute;inset:0;overflow:clip;contain:layout paint style;pointer-events:none;overflow-anchor:none;z-index:0;';
      cont.appendChild(layer);
      const obs = new MutationObserver(syncSnapshots);
      // childList: messages added/removed; style: ChatGPT resizing a message block.
      obs.observe(cont, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
      snap = { cont, layer, map: new Map(), obs };
    }
    const now = performance.now();
    const keep = new Set();
    for (const rec of items) {
      keep.add(rec.key);
      let g = snap.map.get(rec.key);
      if (!g && rec.bgCopy && !(rec.el && rec.el.isConnected)) {
        // A message only seen in the background loader: use the copy made there.
        const box = document.createElement('div');
        box.style.cssText = 'position:absolute;left:0;right:0;overflow:hidden;contain:strict;content-visibility:auto;';
        box.appendChild(rec.bgCopy);
        g = { box, sig: 'bg', at: 0, shown: true, top: NaN, h: NaN };
        snap.map.set(rec.key, g);
        snap.layer.appendChild(box);
      }
      if (rec.bgCopy) rec.bgCopy = null; // used (or replaced by a copy from this page)
      if (rec.el && rec.el.isConnected && rec.text !== null) {
        const sig = (rec.el.textContent || '').length + ':' + Math.round(rec.h);
        // Refresh when the message changed; at most every 3 s for one that is still streaming.
        if (!g || (g.sig !== sig && now - g.at > 3000)) {
          const box = g ? g.box : document.createElement('div');
          box.replaceChildren(makeSnapshot(rec));
          if (!g) {
            box.style.cssText = 'position:absolute;left:0;right:0;overflow:hidden;contain:strict;content-visibility:auto;';
            g = { box, sig, at: now, shown: true, top: NaN, h: NaN };
            snap.map.set(rec.key, g);
            snap.layer.appendChild(box);
          }
          g.sig = sig;
          g.at = now;
        }
      }
      if (g) {
        const top = Math.round(rec.y - container.boxTop);
        const h = Math.round(rec.h);
        if (g.top !== top || g.h !== h) { // write only on change: these writes are observed too
          g.top = top;
          g.h = h;
          g.box.style.top = top + 'px';
          g.box.style.height = h + 'px';
          g.box.style.containIntrinsicSize = 'auto ' + h + 'px';
        }
      }
    }
    for (const [key, g] of snap.map) if (!keep.has(key)) { g.box.remove(); snap.map.delete(key); }
    syncSnapshots();
  }

  // ---------------------------------------------------------------- remembered chats
  //
  // Optional (Options -> "Remember prompt lists between visits", on by default at your request):
  // each chat's prompt list is kept in this extension's own storage on this computer, so the
  // list is complete straight away next time and long chats need not be loaded again. Stored per
  // chat: prompt ids, the first 200 characters of each of YOUR prompts (never the answers),
  // version/image notes, block heights, and which prompts were seen next to each other.
  // At most 300 chats (oldest dropped). Never sent anywhere; "Forget" in Options deletes it all.

  // Older formats are dropped: 1.4.0 ('chat:') could mix chats, 1.5.0 ('tl2:') could keep a list
  // that one bad glance at the page had shortened.
  const MEMORY_PREFIX = 'tl3:';
  const LEGACY_MEMORY_PREFIXES = ['chat:', 'tl2:'];
  const MEMORY_MAX_CHATS = 300;
  const MEMORY_TEXT_MAX = 200;
  let memoryTimer = 0;

  function memoryId(key) {
    return key && key.startsWith('c:') && !isLocalKey(key) ? MEMORY_PREFIX + key.slice(2) : null;
  }

  function loadMemory(key) {
    const id = memoryId(key);
    if (!prefs.remember || !id || !extAlive()) return;
    try {
      chrome.storage.local.get(id, (res) => {
        const entry = res && res[id];
        if (!running || convKey !== key || !entry || !Array.isArray(entry.items)) return;
        seedFromMemory(entry);
      });
    } catch { /* storage unavailable */ }
  }

  /** Put remembered prompts into the list, in their remembered order, around what is on screen. */
  function seedFromMemory(entry, authoritative) {
    // A prompt on screen that a fresh load lists under another id (same text, that id unknown
    // here) is the same prompt, e.g. one you just sent: keep the one on screen, never both.
    const entryKeys = new Set(entry.items.map((m) => (Array.isArray(m) ? m[0] : null)));
    const spare = authoritative ? items.filter((r) => r.el && r.el.isConnected && r.text && !entryKeys.has(r.key)) : [];
    const remembered = [];
    for (let i = 0; i < entry.items.length; i++) {
      const m = entry.items[i];
      if (!Array.isArray(m) || typeof m[0] !== 'string') continue;
      let rec = recByKey.get(m[0]);
      if (!rec && spare.length && typeof m[1] === 'string' && m[1]) {
        const j = spare.findIndex((r) => r.text.slice(0, MEMORY_TEXT_MAX) === m[1].slice(0, MEMORY_TEXT_MAX));
        if (j >= 0) rec = spare.splice(j, 1)[0];
      }
      if (!rec) {
        rec = newRecord(m[0]);
        rec.text = typeof m[1] === 'string' ? m[1] : null;
        rec.kind = typeof m[2] === 'string' ? m[2] : (rec.text ? 'text' : 'pending');
        rec.branch = typeof m[3] === 'string' ? m[3] : '';
        rec.h = Number.isFinite(m[4]) ? m[4] : 0;
        rec.measured = rec.h > 0;
        rec.fromMemory = true;
        if (pendingCopies.has(rec.key)) { rec.bgCopy = pendingCopies.get(rec.key); pendingCopies.delete(rec.key); }
        recByKey.set(rec.key, rec);
      }
      rec.confirmed = true;
      remembered.push({ rec, adjacentToNext: m[5] === 1 });
    }
    if (!remembered.length) return;
    remembered.forEach((r, i) => {
      if (authoritative) { r.rec.isFirst = false; r.rec.confirmedNext = undefined; r.rec.confirmedLast = false; }
      if (r.adjacentToNext && remembered[i + 1]) {
        r.rec.confirmedNext = remembered[i + 1].rec.key;
        if (authoritative || r.rec.nextKey === undefined) r.rec.nextKey = remembered[i + 1].rec.key;
      }
    });
    if (authoritative && entry.last === true) remembered[remembered.length - 1].rec.confirmedLast = true;
    if (entry.first === true) { remembered[0].rec.isFirst = true; remembered[0].rec.firstFromMemory = true; }
    if (authoritative) {
      // A fresh load of the whole chat is the truth: prompts it does not have are gone, unless
      // they are on screen right now (sent while it loaded).
      const inEntry = new Set(remembered.map((r) => r.rec));
      items = items.filter((r) => {
        if (inEntry.has(r) || (r.el && r.el.isConnected)) return true;
        if (recByKey.get(r.key) === r) recByKey.delete(r.key);
        return false;
      });
    }
    // Merge: remembered order first; prompts already on screen but unknown to memory keep their
    // place after the remembered one that precedes them (new prompts at the end).
    const inMemory = new Set(remembered.map((r) => r.rec));
    const merged = remembered.map((r) => r.rec);
    let after = merged.length;
    for (const r of items) {
      if (inMemory.has(r)) { after = merged.indexOf(r) + 1; continue; }
      merged.splice(after, 0, r);
      after++;
    }
    items = merged;
    items.forEach((r, i) => { r.index = i; });
    structureVersion++;
    update(true);
  }

  function scheduleMemorySave() {
    if (!prefs.remember) return;
    clearTimeout(memoryTimer);
    memoryTimer = setTimeout(saveMemoryNow, 1500);
  }

  function saveMemoryNow() {
    clearTimeout(memoryTimer);
    memoryTimer = 0;
    const id = memoryId(convKey);
    if (!prefs.remember || !id || !items.length || scanning || !extAlive()) return;
    const list = items.map((r, i) => [
      r.key,
      r.text ? r.text.slice(0, MEMORY_TEXT_MAX) : null,
      r.kind,
      r.branch || '',
      Math.round(r.h || 0),
      items[i + 1] && (r.nextKey === items[i + 1].key || r.confirmedNext === items[i + 1].key) ? 1 : 0
    ]);
    const entry = { at: Date.now(), first: items[0].isFirst === true, items: list };
    try { chrome.storage.local.set({ [id]: entry }); } catch { /* storage unavailable */ }
  }

  /** Keep at most MEMORY_MAX_CHATS remembered chats; drop the least recently seen. */
  function pruneMemory() {
    if (!extAlive()) return;
    try {
      chrome.storage.local.get(null, (all) => {
        if (!all) return;
        const legacy = Object.keys(all).filter((k) => LEGACY_MEMORY_PREFIXES.some((p) => k.startsWith(p)));
        if (legacy.length) chrome.storage.local.remove(legacy);
        const chats = Object.keys(all).filter((k) => k.startsWith(MEMORY_PREFIX));
        if (!prefs.remember && chats.length) { chrome.storage.local.remove(chats); return; }
        if (chats.length <= MEMORY_MAX_CHATS) return;
        chats.sort((a, b) => ((all[a] && all[a].at) || 0) - ((all[b] && all[b].at) || 0));
        chrome.storage.local.remove(chats.slice(0, chats.length - MEMORY_MAX_CHATS));
      });
    } catch { /* storage unavailable */ }
  }

  // ---------------------------------------------------------------- background loading
  //
  // To list every prompt of a long chat without touching your view, Threadline opens the same
  // chat invisibly inside this tab (a hidden, non-interactive frame of chatgpt.com), lets ChatGPT
  // load it there, reads the prompts the same way it does on the page, merges them into the list
  // and removes the frame. Measured on chatgpt.com: a 21-prompt Project chat in about 8 s, with
  // the visible chat not moving at all. ChatGPT fetches the chat from its own servers, exactly as
  // when you open it in a second tab; Threadline itself sends nothing anywhere.

  let bg = null; // { frame, conv, found }
  const pendingCopies = new Map(); // key -> copy made in the background, for records not yet created
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function stopBackground() {
    if (bg) { bg.frame.remove(); bg = null; }
  }

  /** Prompt turns in the background copy, picked exactly as on the page (answers alone are not prompts). */
  function frameTurns(d) {
    const out = [];
    for (const n of d.querySelectorAll(USER_SEL)) {
      const t = resolveTurn(n);
      if (t.closest('[data-virtualized-turn]') && !out.includes(t)) out.push(t);
    }
    return out;
  }

  /**
   * Add one window of neighbouring turns (top to bottom) to the order found so far, anchored on
   * the first turn of it already known, so a batch ChatGPT adds above never lands at the end.
   */
  function placeWindow(order, win) {
    const j = win.findIndex((k) => order.includes(k));
    if (j < 0) { for (const k of win) order.push(k); return; }
    for (let i = j - 1; i >= 0; i--) {
      if (!order.includes(win[i])) order.splice(order.indexOf(win[i + 1]), 0, win[i]);
    }
    for (let i = j + 1; i < win.length; i++) {
      if (!order.includes(win[i])) order.splice(order.indexOf(win[i - 1]) + 1, 0, win[i]);
    }
  }

  /**
   * The page showed something the list contradicts (a confirmed prompt missing between two
   * neighbours, or after the chat's end), or a list that was complete has a stretch it cannot
   * place. Load the chat again in the background, quietly, and let that decide, if it still
   * disagrees a few seconds later. Rate-limited; with background loading off the list is left.
   */
  function scheduleRecheck() {
    if (recheckTimer || bg || scanning || !prefs.autoScan || rechecks >= 4) return;
    const wait = Math.max(2500, recheckAt + 20000 - performance.now());
    recheckTimer = setTimeout(() => {
      recheckTimer = 0;
      if (!running || bg || scanning || !virtualized || document.hidden) return;
      update(false); // still disagreeing right now? Usually ChatGPT has settled by itself.
      if (performance.now() - lastMismatchAt > 100 && complete) return;
      rechecks++;
      recheckAt = performance.now();
      backgroundLoad(true);
    }, wait);
  }

  async function backgroundLoad(quiet) {
    if (bg || !running || !virtualized || document.hidden) return false;
    if (isLocalId(urlConversationId()) || !convKey.startsWith('c:')) return false; // not saved by ChatGPT (yet), or temporary
    const myConv = convKey;
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('inert', '');
    frame.tabIndex = -1;
    frame.title = 'Threadline background loader';
    const area = mainEl().getBoundingClientRect();
    // Visible-sized but transparent and behind everything: browsers pause off-screen frames.
    frame.style.cssText = 'position:fixed;left:0;top:0;border:0;opacity:0;pointer-events:none;z-index:-1;contain:strict;' +
      'width:' + Math.max(800, Math.round(area.width)) + 'px;height:' + innerHeight + 'px;';
    frame.src = location.href;
    bg = { frame, conv: myConv, found: 0, quiet: quiet === true };
    render();
    document.documentElement.appendChild(frame);
    const alive = () => running && bg && bg.frame === frame && convKey === myConv;
    let ok = false;
    try {
      let d = null;
      for (let i = 0; i < 100 && alive(); i++) { // up to 20 s for the chat to appear inside
        await sleep(200);
        try { d = frame.contentDocument; } catch { d = null; }
        if (d && d.querySelector('[data-virtualized-turn] [data-turn-key]')) break;
      }
      if (!alive() || !d || !d.querySelector('[data-virtualized-turn] [data-turn-key]')) return false;
      const w = frame.contentWindow;
      let sc = d.querySelector('[data-virtualized-turn] [data-turn-key]').parentElement;
      while (sc && sc !== d.body) {
        const o = w.getComputedStyle(sc).overflowY;
        if ((o === 'auto' || o === 'scroll') && sc.scrollHeight > sc.clientHeight + 4) break;
        sc = sc.parentElement;
      }
      if (!sc || sc === d.body) sc = d.scrollingElement;
      const pending = () => {
        for (const e of d.querySelectorAll(NAV_SEL + ' [data-loading-indicator]')) {
          if (!e.closest('[data-virtualized-turn]') && e.getBoundingClientRect().height > 0) return true;
        }
        return false;
      };
      // 1. Older messages: at the top, ChatGPT fetches the next batch until its indicator goes.
      const until = performance.now() + 60000;
      for (let round = 0; round < 120 && alive() && pending() && performance.now() < until; round++) {
        const h = sc.scrollHeight;
        sc.scrollTop = 0;
        let changed = false;
        for (let i = 0; i < 80 && alive(); i++) { await sleep(100); if (sc.scrollHeight !== h || !pending()) { changed = true; break; } }
        if (!changed) break;
      }
      if (!alive()) return false;
      const historyDone = !pending();
      // 2. Walk down; ChatGPT shows an unbroken run of turns, so neighbours in a window are adjacent.
      const order = [];
      const info = new Map();
      const next = new Map();
      sc.scrollTop = 0;
      let last = -1;
      let reachedEnd = false;
      for (let step = 0; step < 800 && alive(); step++) {
        await sleep(140);
        const win = [];
        for (const t of frameTurns(d)) {
          const k = keyOf(t);
          const known = info.get(k);
          if (!known || known.e.text === null) {
            const e = extract(t);
            const copy = prefs.fillGaps ? makeCopyOf(blockOf(t)) : null;
            info.set(k, { e: known && e.text === null ? known.e : e, h: blockOf(t).getBoundingClientRect().height, copy: copy || (known && known.copy) });
          }
          if (!win.includes(k)) win.push(k);
        }
        placeWindow(order, win);
        for (let i = 0; i + 1 < win.length; i++) next.set(win[i], win[i + 1]);
        if (bg && bg.frame === frame && bg.found !== order.length) { bg.found = order.length; render(); }
        const t = sc.scrollTop;
        const max = sc.scrollHeight - sc.clientHeight;
        if (t >= max - 2 || t === last) { reachedEnd = t >= max - 2; break; }
        last = t;
        let bottom = 0;
        const o = sc.getBoundingClientRect().top - sc.scrollTop;
        for (const x of d.querySelectorAll('[data-virtualized-turn]')) bottom = Math.max(bottom, x.getBoundingClientRect().bottom - o);
        sc.scrollTop = Math.min(max, Math.max(t + sc.clientHeight * 0.6, bottom - sc.clientHeight * 0.25));
      }
      if (!alive() || !order.length) return false;
      const entry = {
        first: historyDone,
        last: reachedEnd,
        items: order.map((k, i) => {
          const x = info.get(k);
          return [k, x.e.text, x.e.kind, x.e.branch, Math.round(x.h), next.get(k) === order[i + 1] ? 1 : 0];
        })
      };
      frame.remove(); // free it before merging
      for (const [k, x] of info) { // hand the copies to the records they belong to
        const rec = recByKey.get(k);
        if (rec && x.copy) rec.bgCopy = x.copy; else if (x.copy) pendingCopies.set(k, x.copy);
      }
      // Only a load that reached the chat's start may drop prompts; a partial one just adds.
      seedFromMemory(entry, historyDone);
      ok = true;
      autoScanned.add(myConv);
      saveMemoryNow();
      return true;
    } catch {
      return false;
    } finally {
      frame.remove();
      if (bg && bg.frame === frame) bg = null;
      if (running) render();
      if (!ok && !quiet && running && convKey === myConv) autoScanTries.set(myConv, (autoScanTries.get(myConv) || 0) + 1);
    }
  }

  // ---------------------------------------------------------------- find all prompts
  //
  // ChatGPT only shows a few turns at a time, so prompts far from the current position are
  // unknown until they have been on screen once. "Find all" walks the conversation from the top
  // in big steps behind a covering card (so the chat does not flicker), then puts you back.
  // It reads the same prompt elements as normal use and stops the moment you scroll, type
  // or click.

  function settle() {
    return new Promise((resolve) => {
      let last = '';
      let same = 0;
      let tries = 0;
      const fallback = setTimeout(resolve, 900); // hidden tabs pause animation frames
      const check = () => {
        const sig = collectTurns().map(keyOf).join('|');
        if (sig && sig === last) same++; else same = 0;
        last = sig;
        if (same >= 2 || ++tries > 14) { clearTimeout(fallback); resolve(); } else setTimeout(check, 40);
      };
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(check, 30)));
    });
  }

  /**
   * Start loading the whole chat in the background shortly after it opens. The delay is fixed:
   * other extensions and ChatGPT change the page many times a second, so waiting for silence could
   * postpone it forever (measured on chatgpt.com). A failed attempt is retried (at most 3 tries).
   */
  function maybeAutoScan() {
    if (!prefs.autoScan || scanning || bg || !virtualized || complete || document.hidden || !items.length) return;
    // Loaded once already, and something is missing again (the page showed a stretch it could not
    // place): a quiet re-check, if it is still missing a few seconds later.
    if (autoScanned.has(convKey)) { scheduleRecheck(); return; }
    if (autoScanTimer) return;
    const tries = autoScanTries.get(convKey) || 0;
    if (tries >= 3) return;
    const wait = tries === 0 ? 600 : 3000; // a failed attempt is retried a little later
    autoScanTimer = setTimeout(() => {
      autoScanTimer = 0;
      if (!running || scanning || !virtualized || complete || autoScanned.has(convKey) || document.hidden) return;
      backgroundLoad();
    }, wait);
  }

  async function findAll(auto = false) {
    if (scanning || !running || document.hidden) return;
    const sc = getScroller();
    if (!sc) return;
    if (auto) autoScanTries.set(convKey, (autoScanTries.get(convKey) || 0) + 1);
    else autoScanned.add(convKey); // you asked for it: never re-run by itself
    const myConv = convKey;
    const box = isDocScroller(sc) ? null : sc;
    const curTop = () => (box ? box.scrollTop : window.scrollY);
    const viewH = () => (box ? box.clientHeight : innerHeight);
    const maxTop = () => (box ? box.scrollHeight - box.clientHeight : document.scrollingElement.scrollHeight - innerHeight);
    const setTop = (v) => (box || window).scrollTo({ top: Math.max(0, v), behavior: 'auto' });

    // Where to put you back: the bottom, or the prompt you were reading.
    const startTop = curTop();
    const startAtBottom = maxTop() - startTop < 80;
    const anchor = items[activeIndex] || null;
    const anchorShift = anchor ? anchor.y - startTop : 0;

    let cancelled = '';
    scanning = true;
    scanCancel = (why) => { cancelled = cancelled || why || 'stop'; };
    const unwatch = watchUserInput(() => { cancelled = cancelled || 'input'; }, true, true);
    suppressActiveUntil = Infinity;
    clearTimeout(autoScanTimer);
    showCover(true, 'Loading the whole chat');
    render();
    try {
      // 1. Load the whole chat. While ChatGPT shows its "older messages" indicator, going to the
      //    top makes it fetch the next older batch (measured: a Project chat needed 8 batches).
      const loadUntil = performance.now() + 60000; // never hold the card longer than this
      for (let round = 0; round < 120 && !cancelled && performance.now() < loadUntil && moreHistoryPending(); round++) {
        const h = box ? box.scrollHeight : document.scrollingElement.scrollHeight;
        setTop(0);
        let changed = false;
        for (let w = 0; w < 80 && !cancelled; w++) { // up to 8 s for the next batch
          await new Promise((r) => setTimeout(r, 100));
          if ((box ? box.scrollHeight : document.scrollingElement.scrollHeight) !== h || !moreHistoryPending()) { changed = true; break; }
        }
        if (cancelled || !running || convKey !== myConv) break;
        update(false);
        showCover(true, 'Loading older messages');
        if (!changed) break; // nothing arrives: offline or ChatGPT busy; walk what is there
      }
      // 2. Walk down through the chat in big steps so every prompt has been on screen once.
      for (let pass = 0; pass < 2 && !cancelled; pass++) {
        setTop(0);
        let lastTop = -1;
        for (let steps = 0; steps < 600 && !cancelled; steps++) {
          await settle();
          if (cancelled || !running || convKey !== myConv) break;
          update(false);
          showCover(true, 'Finding all prompts in this chat');
          const t = curTop();
          if (t >= maxTop() - 2 || t === lastTop) break;
          lastTop = t;
          let bottom = 0;
          for (const r of items) if (r.el && r.el.isConnected) bottom = Math.max(bottom, r.y + r.h);
          setTop(Math.min(maxTop(), Math.max(t + viewH() * 0.6, bottom - viewH() * 0.25)));
        }
        if (complete) break;
      }
    } finally {
      unwatch();
      scanCancel = null;
      if (running && convKey === myConv && cancelled !== 'switch') {
        if (startAtBottom) setTop(maxTop());
        else if (anchor && recByKey.get(anchor.key) === anchor) setTop(anchor.y - anchorShift);
        else setTop(startTop);
        await settle();
        if (startAtBottom) setTop(maxTop());
      }
      if (cancelled !== 'input') autoScanned.add(myConv); // finished, or stopped with the Stop button
      if (running && convKey === myConv && complete) {
        items.forEach((r, i) => { r.confirmed = true; r.confirmedNext = items[i + 1] ? items[i + 1].key : undefined; });
      }
      scanning = false;
      if (running && convKey === myConv) saveMemoryNow();
      scanning = false;
      suppressActiveUntil = 0;
      showCover(false);
      if (running) { update(false); render(); scheduleActive(); }
      if (running && pendingJump >= 0) { const i = pendingJump; pendingJump = -1; jumpTo(i); }
    }
  }

  function showCover(on, title) {
    if (!ui) return;
    if (!on) { ui.cover.hidden = true; return; }
    if (title) ui.coverTitle.textContent = title;
    const r = mainEl().getBoundingClientRect();
    const bg = pageBackground();
    Object.assign(ui.cover.style, {
      left: Math.max(0, r.left) + 'px', top: Math.max(0, r.top) + 'px',
      width: r.width + 'px', height: Math.min(innerHeight, r.height) + 'px',
      backgroundColor: bg ? 'rgb(' + bg.r + ', ' + bg.g + ', ' + bg.b + ')' : ''
    });
    ui.coverCount.textContent = items.length === 1 ? '1 prompt found' : items.length + ' prompts found';
    ui.cover.hidden = false;
  }

  // ---------------------------------------------------------------- layout

  function requestLayout() {
    if (layoutRaf || !running) return;
    layoutRaf = requestAnimationFrame(() => { layoutRaf = 0; layout(); });
  }

  function layout() {
    if (!ui) return;
    const vw = document.documentElement.clientWidth || innerWidth; // excludes a page scrollbar, like position: fixed
    const vh = innerHeight;
    const mainRect = mainEl().getBoundingClientRect();
    const comp = composerEl();
    const compRect = comp ? comp.getBoundingClientRect() : null;
    const col = columnBounds(compRect);
    const hb = headerBottom();
    cachedHeaderBottom = hb;
    const right = prefs.side === 'right';

    const areaLeft = Math.max(0, mainRect.left);
    const areaRight = Math.min(vw, mainRect.right || vw);
    const free = right ? areaRight - col.right - GAP - EDGE : col.left - areaLeft - GAP - EDGE;

    narrow = (areaRight - areaLeft) < NARROW_VW;
    const width = clamp(prefs.width, MIN_W, Math.min(MAX_W, Math.max(MIN_W, vw * 0.45)));
    fitsExpanded = free >= width;

    // Fall back step by step so the panel never covers messages:
    // expanded list -> compact rail -> slim edge strip (widens on hover/focus).
    const railFits = free >= RAIL_W;
    let view = prefs.mode;
    if (view !== 'collapsed') {
      if (narrow) view = 'slim';
      else if (view === 'expanded' && !fitsExpanded) view = railFits ? 'timeline' : 'slim';
      else if (view === 'timeline' && !railFits) view = 'slim';
    }
    if (flyout) view = 'expanded';
    ui.root.setAttribute('data-view', view);
    ui.root.setAttribute('data-side', prefs.side);
    ui.root.classList.toggle('flyout', flyout);

    const panelW = view === 'expanded' ? width : view === 'timeline' ? RAIL_W : view === 'slim' ? SLIM_W : 60;
    const edge = view === 'slim' ? SLIM_EDGE : EDGE;
    ui.root.style.setProperty('--w', width + 'px');

    // Horizontal position: hug the edge of ChatGPT's main area (moves with sidebar / canvas).
    const edgeOffset = right ? (vw - areaRight) + edge : areaLeft + edge;
    ui.root.style.left = right ? 'auto' : edgeOffset + 'px';
    ui.root.style.right = right ? edgeOffset + 'px' : 'auto';

    // Vertical: below the header, above the composer when they share horizontal space.
    const panelLeft = right ? vw - edgeOffset - panelW : edgeOffset;
    const panelRight = panelLeft + panelW;
    let bottomLimit = vh - 16;
    if (compRect && compRect.width && compRect.left < panelRight && compRect.right > panelLeft) {
      bottomLimit = Math.min(bottomLimit, compRect.top - 12);
    }
    const minTop = hb + 8;
    let top = prefs.top == null ? hb + 12 : prefs.top;
    top = clamp(top, minTop, Math.max(minTop, bottomLimit - 120));
    ui.root.style.top = top + 'px';
    ui.root.style.setProperty('--maxh', Math.max(120, bottomLimit - top) + 'px');
    ui.expandBtn.title = fitsExpanded ? 'Show the prompt list' : 'Show the prompt list (overlaps the chat until you pick one)';
    ui.expandBtn.setAttribute('aria-label', ui.expandBtn.title);
    if (activeIndex >= 0) markActive(activeIndex, true);
  }

  function ensureObservedLayoutTargets() {
    if (!resizeObserver) return;
    const m = mainEl();
    if (m !== observedMain) {
      if (observedMain) resizeObserver.unobserve(observedMain);
      resizeObserver.observe(m);
      observedMain = m;
    }
    const c = composerEl();
    if (c !== observedComposer) {
      if (observedComposer) resizeObserver.unobserve(observedComposer);
      if (c) resizeObserver.observe(c);
      observedComposer = c;
    }
  }

  // ---------------------------------------------------------------- tooltip & toast

  function showTip(item, anchor, beside) {
    clearTimeout(tipTimer);
    if (!ui) return;
    const num = numberFor(item);
    const of = num && complete ? ' of ' + items.length : '';
    ui.tipNum.textContent = (num ? 'Prompt ' + num + of : 'Prompt') + (item.branch ? ', version ' + item.branch : '');
    ui.tipTxt.textContent = labelFor(item);
    // Anchor the card by its edge next to the rail, using the rail's full width (the slim strip
    // is still widening on hover), so the card can never overlap the rail whatever its size.
    const vw = document.documentElement.clientWidth || innerWidth;
    const r = ui.root.getBoundingClientRect();
    const right = prefs.side === 'right';
    const gap = (beside ? beside.getBoundingClientRect().width : RAIL_W) + 10;
    const room = right ? r.right - gap - 8 : vw - r.left - gap - 8;
    ui.tip.style.maxWidth = Math.max(160, Math.min(300, room)) + 'px';
    if (right) { ui.tip.style.left = 'auto'; ui.tip.style.right = (vw - r.right + gap) + 'px'; }
    else { ui.tip.style.right = 'auto'; ui.tip.style.left = (r.left + gap) + 'px'; }
    if (ui.tip.hidden) { // arriving (not moving between markers): ease in from the side it points to
      ui.tip.classList.remove('enter');
      void ui.tip.offsetWidth;
      ui.tip.classList.add('enter');
    }
    ui.tip.hidden = false;
    const a = anchor.getBoundingClientRect();
    const t = ui.tip.getBoundingClientRect();
    const y = clamp(a.top + a.height / 2 - t.height / 2, 8, innerHeight - t.height - 8);
    ui.tip.style.top = y + 'px';
    ui.tip.setAttribute('data-side', prefs.side);
    ui.tip.style.setProperty('--ay', clamp(a.top + a.height / 2 - y, 10, t.height - 10) + 'px');
  }
  function hideTipSoon() { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 80); }
  function hideTip() { if (ui) ui.tip.hidden = true; }

  function toast(msg) {
    if (!ui) return;
    ui.toast.textContent = msg;
    ui.toast.setAttribute('data-side', prefs.side);
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (ui) ui.toast.hidden = true; }, 2600);
  }

  // ---------------------------------------------------------------- preferences

  function loadPrefs() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get('prefs', (res) => {
          const stored = res && res.prefs && typeof res.prefs === 'object' ? res.prefs : {};
          resolve(sanitizePrefs(stored));
        });
      } catch { resolve({ ...DEFAULT_PREFS }); }
    });
  }

  function sanitizePrefs(p) {
    const out = { ...DEFAULT_PREFS };
    if (['expanded', 'timeline', 'collapsed'].includes(p.mode)) out.mode = p.mode;
    if (['expanded', 'timeline'].includes(p.lastOpenMode)) out.lastOpenMode = p.lastOpenMode;
    if (p.side === 'left' || p.side === 'right') out.side = p.side;
    if (Number.isFinite(p.width)) out.width = clamp(Math.round(p.width), MIN_W, MAX_W);
    if (Number.isFinite(p.top)) out.top = Math.max(0, Math.round(p.top));
    if (typeof p.autoScan === 'boolean') out.autoScan = p.autoScan;
    if (typeof p.fillGaps === 'boolean') out.fillGaps = p.fillGaps;
    if (typeof p.remember === 'boolean') out.remember = p.remember;
    return out;
  }

  function savePrefs() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!extAlive()) return;
      try { chrome.storage.local.set({ prefs }); } catch { /* extension context gone */ }
    }, 250);
  }

  function setMode(mode) {
    prefs.mode = mode;
    if (mode !== 'collapsed') prefs.lastOpenMode = mode;
    flyout = false;
    savePrefs();
    hideTip();
    layout();
  }

  // ---------------------------------------------------------------- UI

  function buildUi() {
    host = document.createElement('threadline-root');
    host.setAttribute('data-theme', 'light');
    shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);

    const root = el('div', 'root');
    root.hidden = true;
    root.setAttribute('role', 'navigation');
    root.setAttribute('aria-label', 'Prompts in this conversation');

    // Expanded panel
    const panel = el('div', 'panel');
    const head = el('div', 'head');
    const title = el('div', 'title');
    title.append(el('span', 'title-text', 'Prompts'), el('span', 'count'));
    const tools = el('div', 'tools');
    const railBtn = iconButton('rail', 'Switch to compact timeline');
    const sideBtn = iconButton('swap', 'Move panel to the other side');
    const collapseBtn = iconButton('minus', 'Collapse panel');
    const closeFlyBtn = iconButton('close', 'Close list', 'fly-only');
    tools.append(railBtn, sideBtn, collapseBtn, closeFlyBtn);
    head.append(title, tools);

    const searchWrap = el('label', 'search');
    searchWrap.appendChild(icon('search'));
    const search = el('input');
    search.type = 'search';
    search.placeholder = 'Filter prompts';
    search.setAttribute('aria-label', 'Filter prompts');
    search.autocomplete = 'off';
    search.spellcheck = false;
    searchWrap.appendChild(search);
    const clear = iconButton('close', 'Clear filter', 'clear');
    clear.hidden = true;
    searchWrap.appendChild(clear);

    const more = el('button', 'more');
    more.type = 'button';
    more.hidden = true;
    more.appendChild(icon('findall'));
    const moreText = el('span', 'more-text', 'Find earlier prompts');
    more.appendChild(moreText);
    const list = el('ol', 'list');
    const empty = el('p', 'empty');
    empty.hidden = true;
    const resize = el('div', 'resize');
    resize.setAttribute('aria-hidden', 'true');
    panel.append(resize, head, searchWrap, more, list, empty);

    // Compact rail
    const rail = el('div', 'rail');
    const expandBtn = iconButton('list', 'Show the prompt list');
    const railCount = el('span', 'rail-count');
    railCount.title = 'Drag to move';
    const track = el('div', 'track');
    const railCollapse = iconButton('minus', 'Collapse panel');
    const railMore = iconButton('findall', 'Find all prompts in this chat', 'rail-more');
    railMore.hidden = true;
    rail.append(expandBtn, railCount, railMore, track, railCollapse);

    // Collapsed tab
    const tab = el('button', 'tab');
    tab.type = 'button';
    tab.title = 'Show prompts';
    tab.setAttribute('aria-label', 'Show prompts');
    tab.appendChild(icon('list'));
    const tabPos = el('span', 'tab-pos');
    const tabCount = el('span', 'tab-count');
    tab.append(tabPos, tabCount);

    root.append(panel, rail, tab);

    const tip = el('div', 'tip');
    tip.hidden = true;
    tip.setAttribute('role', 'tooltip');
    const tipNum = el('div', 'tip-num');
    const tipTxt = el('div', 'tip-txt');
    tip.append(tipNum, tipTxt);

    const cover = el('div', 'cover');
    cover.hidden = true;
    cover.setAttribute('role', 'status');
    const coverCard = el('div', 'cover-card');
    const coverSpin = el('span', 'spin');
    coverSpin.setAttribute('aria-hidden', 'true');
    const coverText = el('div', 'cover-text');
    coverText.append(el('div', 'cover-title', 'Finding all prompts in this chat'), el('div', 'cover-count'));
    const coverStop = el('button', 'cover-stop', 'Stop');
    coverStop.type = 'button';
    coverCard.append(coverSpin, coverText, coverStop);
    cover.appendChild(coverCard);

    const toastEl = el('div', 'toast');
    toastEl.hidden = true;
    toastEl.setAttribute('role', 'status');

    shadow.append(cover, root, tip, toastEl);
    // Keep keystrokes, text input and paste inside the panel so ChatGPT's page-wide
    // shortcuts (e.g. "type anywhere to focus the composer") do not react to them.
    for (const type of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'paste', 'copy', 'cut']) {
      shadow.addEventListener(type, (e) => e.stopPropagation());
    }
    ui = {
      root, panel, head, list, track, empty, search, count: title.lastChild, railCount, tabCount, tabPos,
      tip, tipNum, tipTxt, toast: toastEl, expandBtn, clear, more, moreText, railMore,
      cover, coverCount: coverText.lastChild, coverTitle: coverText.firstChild
    };

    // Behaviour
    const findAllPrompts = async () => {
      if (bg && bg.quiet) { bg.quiet = false; render(); } // a quiet re-check is already loading it
      if (bg || scanning) return; if (!(await backgroundLoad())) findAll(); };
    more.addEventListener('click', findAllPrompts);
    railMore.addEventListener('click', findAllPrompts);
    cover.addEventListener('click', () => { if (scanCancel) scanCancel('stop'); });
    railBtn.addEventListener('click', () => setMode('timeline'));
    collapseBtn.addEventListener('click', () => setMode('collapsed'));
    railCollapse.addEventListener('click', () => setMode('collapsed'));
    closeFlyBtn.addEventListener('click', () => { flyout = false; layout(); });
    sideBtn.addEventListener('click', () => {
      prefs.side = prefs.side === 'right' ? 'left' : 'right';
      savePrefs();
      layout();
    });
    expandBtn.addEventListener('click', () => {
      if (fitsExpanded && !narrow) setMode('expanded');
      else { flyout = true; layout(); search.focus(); }
    });
    tab.addEventListener('click', () => {
      if (narrow) { flyout = true; layout(); search.focus(); }
      else setMode(prefs.lastOpenMode || 'expanded');
    });
    search.addEventListener('input', () => { query = search.value; applyFilter(); });
    clear.addEventListener('click', (e) => {
      e.preventDefault(); // the field is inside a <label>
      search.value = ''; query = ''; applyFilter(); search.focus();
    });
    list.addEventListener('scroll', updateListFades, { passive: true });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (search.value) { search.value = ''; query = ''; applyFilter(); } else if (flyout) { flyout = false; layout(); }
        e.stopPropagation();
      } else if (e.key === 'ArrowDown') {
        const first = ui.list.querySelector('li:not([hidden]) .item');
        if (first) { first.focus(); e.preventDefault(); }
      } else if (e.key === 'Enter') {
        const first = items.find((it) => it.li && !it.li.hidden);
        if (first) jumpTo(first.index);
      }
    });
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const visible = Array.from(list.querySelectorAll('li:not([hidden]) .item'));
      const i = visible.indexOf(shadow.activeElement);
      const n = visible[i + (e.key === 'ArrowDown' ? 1 : -1)];
      if (n) { n.focus(); e.preventDefault(); } else if (e.key === 'ArrowUp' && i === 0) { search.focus(); e.preventDefault(); }
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && flyout) { flyout = false; layout(); e.stopPropagation(); }
    });
    track.addEventListener('scroll', hideTip, { passive: true });

    makeVerticalDrag(head);
    makeVerticalDrag(railCount);
    makeResizable(resize);

    document.documentElement.appendChild(host);
  }

  function makeVerticalDrag(handle) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input')) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const startY = e.clientY;
      const startTop = ui.root.getBoundingClientRect().top;
      ui.root.classList.add('dragging');
      const move = (ev) => { prefs.top = Math.round(startTop + ev.clientY - startY); layout(); };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        ui.root.classList.remove('dragging');
        prefs.top = Math.round(ui.root.getBoundingClientRect().top);
        savePrefs();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input')) return;
      prefs.top = null; savePrefs(); layout(); // double-click restores the default position
    });
  }

  function makeResizable(handle) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startW = ui.panel.getBoundingClientRect().width;
      ui.root.classList.add('dragging');
      const move = (ev) => {
        const dx = ev.clientX - startX;
        prefs.width = clamp(Math.round(prefs.side === 'right' ? startW - dx : startW + dx), MIN_W, MAX_W);
        layout();
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        ui.root.classList.remove('dragging');
        savePrefs();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  // ---------------------------------------------------------------- observers

  function onMutations(records) {
    let relevant = false;
    for (const r of records) {
      let t = r.target;
      if (r.type === 'attributes') { // only ChatGPT resizing a message block matters
        if (t.nodeType === 1 && t.hasAttribute('data-virtualized-turn')) relevant = true;
        continue;
      }
      if (t.nodeType !== 1) t = t.parentElement;
      if (!t || t === host) continue;
      if (t.closest('[' + GHOST_ATTR + ']')) continue; // our own snapshots
      // Only the conversation matters; other extensions' overlays and the sidebar change constantly.
      const m = mainNow();
      if (m && !m.contains(t) && !t.contains(m)) continue;
      if (t.closest(EDITOR_SEL)) continue; // typing in the composer is not a conversation change
      relevant = true;
      const x = t.closest(USER_SEL) || t.closest(TURN_SEL);
      if (x) dirty.add(resolveTurn(x));
    }
    if (relevant) schedule();
  }

  function onNavigate() {
    if (running) {
      const prev = convKey;
      // A chat you just started moves from its local id to its real one with the same messages
      // on screen: list them again at once, so the panel never blinks. Otherwise clear the old
      // chat's list at once; the new chat's prompts follow in the next update.
      if (checkRoute()) { if (isLocalKey(prev) || isLocalKey(convKey)) update(true); else render(); }
    }
    schedule();
  }

  function onScroll() { scheduleActive(); hideTip(); }

  function onVisibility() {
    if (document.hidden) saveMemoryNow();
    if (!document.hidden && hiddenPending) { hiddenPending = false; schedule(); }
  }

  function onOutsidePointer(e) {
    if (!flyout) return;
    if (e.composedPath().includes(host)) return;
    flyout = false;
    layout();
  }

  // ---------------------------------------------------------------- lifecycle

  async function start(fromToolbar = false) {
    if (running) return;
    running = true;
    prefs = await loadPrefs();
    if (!running) return;
    buildUi();
    applyTheme();

    bodyObserver = new MutationObserver(onMutations);
    bodyObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });

    themeObserver = new MutationObserver(() => { applyTheme(); });
    const themeOpts = { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] };
    themeObserver.observe(document.documentElement, themeOpts);
    themeObserver.observe(document.body, themeOpts);
    darkQuery = matchMedia('(prefers-color-scheme: dark)');
    on(darkQuery, 'change', applyTheme);

    resizeObserver = new ResizeObserver(() => requestLayout());
    ensureObservedLayoutTargets();

    on(document, 'scroll', onScroll, { capture: true, passive: true });
    on(window, 'wheel', (e) => { lastWheelAt = performance.now(); if (isRealInput(e)) lastUserInputAt = lastWheelAt; }, { capture: true, passive: true });
    const noteInput = (e) => { if (!(host && e.composedPath().includes(host)) && isRealInput(e)) lastUserInputAt = performance.now(); };
    for (const t of ['keydown', 'pointerdown', 'touchstart']) on(window, t, noteInput, { capture: true, passive: true });
    on(window, 'resize', requestLayout, { passive: true });
    on(window, 'popstate', onNavigate);
    if (window.navigation && typeof window.navigation.addEventListener === 'function') {
      on(window.navigation, 'currententrychange', onNavigate);
    }
    on(document, 'visibilitychange', onVisibility);
    on(document, 'pointerdown', onOutsidePointer, true);
    try {
      const onStorage = (changes, area) => {
        if (area !== 'local' || !changes.prefs) return;
        prefs = sanitizePrefs(changes.prefs.newValue || {});
        if (!prefs.fillGaps) destroySnapshots(); else updateSnapshots();
        if (!prefs.remember) clearTimeout(memoryTimer);
        layout();
      };
      chrome.storage.onChanged.addListener(onStorage);
      cleanups.push(() => { try { chrome.storage.onChanged.removeListener(onStorage); } catch { /* gone */ } });
    } catch { /* storage unavailable */ }

    convKey = computeConvKey();
    loadMemory(convKey);
    pruneMemory();
    update(true);
    layout();
    if (fromToolbar && !items.length && !announcedOnStart) toast('Threadline is on. Your prompts will appear here as you chat.');
    announcedOnStart = true;
  }

  function stop() {
    running = false;
    clearTimeout(debounceTimer);
    clearTimeout(saveTimer);
    clearTimeout(tipTimer);
    clearTimeout(toastTimer);
    cancelAnimationFrame(activeRaf);
    cancelAnimationFrame(layoutRaf);
    debounceTimer = saveTimer = tipTimer = toastTimer = activeRaf = layoutRaf = 0;
    firstScheduledAt = 0;
    if (bodyObserver) bodyObserver.disconnect();
    if (themeObserver) themeObserver.disconnect();
    if (resizeObserver) resizeObserver.disconnect();
    bodyObserver = themeObserver = resizeObserver = null;
    observedMain = observedComposer = null;
    while (cleanups.length) cleanups.pop()();
    if (host) host.remove();
    host = shadow = ui = null;
    if (scanCancel) scanCancel('switch');
    clearTimeout(autoScanTimer);
    if (wheelGuardOff) wheelGuardOff();
    destroySnapshots();
    stopBackground();
    items = [];
    recByKey = new Map();
    dirty = new Set();
    activeIndex = -1;
    markedRec = null;
    scroller = null;
    flyout = false;
    query = '';
    scanning = false;
    renderedVersion = -1;
    announcedOnStart = false;
  }

  function toggle() {
    if (running) stop(); else start(true);
  }

  // ---------------------------------------------------------------- styles

  // Styles follow DESIGN.md (tokens, thread motif, two elevation levels, one opening motion).
  const CSS = `
:host { all: initial; }
.root, .tip, .toast, .cover {
  --surface: #FFFFFF;
  --sunken: #F4F5F8;
  --hover: #EEF0F5;
  --ink: #171A24;
  --muted: #636A7C;
  --faint: #A9AEBC;
  --line: #E4E6EC;
  --accent: #3D4FD6;
  --accent-ink: #FFFFFF;
  --wash: #ECEEFC;
  --thread: color-mix(in srgb, var(--accent) 55%, var(--surface));
  --ink-ahead: color-mix(in srgb, var(--ink) 80%, var(--surface));
  --row-lh: 18px;
  --shadow: 0 1px 2px rgba(23, 26, 36, 0.06), 0 8px 24px rgba(23, 26, 36, 0.08);
  --shadow-over: 0 2px 6px rgba(23, 26, 36, 0.08), 0 18px 44px rgba(23, 26, 36, 0.18);
  --ease-open: cubic-bezier(0.2, 0.8, 0.2, 1);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.45;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
:host([data-theme="dark"]) .root, :host([data-theme="dark"]) .tip, :host([data-theme="dark"]) .toast, :host([data-theme="dark"]) .cover {
  --surface: #25262D;
  --sunken: #1C1D23;
  --hover: #2E2F37;
  --ink: #ECEDF2;
  --muted: #9DA3B4;
  --faint: #5D6170;
  --line: #34353D;
  --accent: #A3ADFF;
  --accent-ink: #151833;
  --wash: #2E3150;
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.30), 0 10px 28px rgba(0, 0, 0, 0.36);
  --shadow-over: 0 2px 8px rgba(0, 0, 0, 0.35), 0 20px 48px rgba(0, 0, 0, 0.5);
}
*, *::before, *::after { box-sizing: inherit; }
[hidden] { display: none !important; }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; margin: 0; cursor: pointer; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 8px; }
svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; flex: none; }

.root { position: fixed; z-index: 40; display: flex; flex-direction: column; }
.root[data-side="right"] { align-items: flex-end; --dx: 6px; }
.root[data-side="left"] { align-items: flex-start; --dx: -6px; }
.panel, .rail, .tab { display: none; }
.root[data-view="expanded"] .panel { display: flex; }
.root[data-view="timeline"] .rail, .root[data-view="slim"] .rail { display: flex; }
.root[data-view="collapsed"] .tab { display: inline-flex; }

/* ---- expanded list ---- */
.panel {
  --progress: 0;
  position: relative;
  flex-direction: column;
  width: var(--w);
  max-height: var(--maxh, 70vh);
  min-height: 0;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: var(--shadow);
  overflow: hidden;
  transform-origin: top right;
  animation: pn-open 160ms var(--ease-open);
}
.root[data-side="left"] .panel { transform-origin: top left; }
.root.flyout .panel { box-shadow: var(--shadow-over); }
:host([data-theme="dark"]) .panel, :host([data-theme="dark"]) .rail, :host([data-theme="dark"]) .tab {
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.045), var(--shadow);
}
/* Reading progress: a cobalt line along the top edge, as far as the current prompt. */
.panel::before {
  content: ""; position: absolute; z-index: 2; top: 0; left: 0; height: 2px; width: 100%;
  background: var(--accent); transform-origin: left center; transform: scaleX(var(--progress));
  opacity: 0; transition: transform 220ms var(--ease-open), opacity 160ms ease-out; pointer-events: none;
}
.panel.has-progress::before { opacity: 1; }
/* While the whole chat loads in the background, the same line sweeps instead. */
.panel.loading::before {
  opacity: 1; width: 38%; transform: none;
  background: linear-gradient(90deg, transparent, var(--accent) 35%, var(--accent) 65%, transparent);
  animation: pn-sweep 1.3s cubic-bezier(0.45, 0, 0.55, 1) infinite;
}
@keyframes pn-sweep { from { translate: -100% 0; } to { translate: 265% 0; } }
.root[data-side="left"] .panel::before { transform-origin: left center; }
@keyframes pn-open {
  from { opacity: 0; transform: translateX(var(--dx)) scale(0.98); }
  to { opacity: 1; transform: none; }
}

.head, .search { flex: none; }
.head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 11px 6px 8px 14px; cursor: grab; user-select: none; touch-action: none;
}
.root.dragging .head, .root.dragging .rail-count { cursor: grabbing; }
.title { display: flex; align-items: baseline; gap: 6px; min-width: 0; overflow: hidden; }
.title-text { font-size: 13.5px; font-weight: 650; letter-spacing: -0.01em; }
.count {
  color: var(--muted); font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
}
.tools { flex: none; }
.tools { display: flex; }
.ib {
  width: 26px; height: 28px; display: inline-grid; place-items: center; border-radius: 8px; color: var(--muted);
  transition: background-color 120ms ease-out, color 120ms ease-out;
}
.ib:hover { background: var(--hover); color: var(--ink); }
.ib:active { transform: scale(0.94); }
.fly-only { display: none; }
.root.flyout .tools .fly-only { display: inline-grid; }
.root.flyout .tools .ib:not(.fly-only) { display: none; }

.search {
  display: flex; align-items: center; gap: 8px;
  margin: 0 8px 6px; padding: 0 4px 0 10px; height: 32px;
  background: var(--sunken); border-radius: 8px; color: var(--muted);
  box-shadow: inset 0 0 0 1px transparent;
  transition: background-color 120ms ease-out, box-shadow 120ms ease-out;
}
.search:focus-within { background: var(--surface); box-shadow: inset 0 0 0 1px var(--accent), 0 0 0 3px var(--wash); }
.search > svg { transition: color 120ms ease-out; }
.search:focus-within > svg { color: var(--accent); }
.search > svg { width: 14px; height: 14px; }
.search input { all: unset; flex: 1; min-width: 0; height: 100%; font-size: 13px; color: var(--ink); }
.search input::placeholder { color: var(--muted); }
.search input::-webkit-search-cancel-button { -webkit-appearance: none; display: none; }
.search .clear { width: 24px; height: 24px; border-radius: 6px; }
.search .clear svg { width: 12px; height: 12px; stroke-width: 2; }

.list {
  --ft: 0px; --fb: 0px;
  list-style: none; margin: 0; padding: 2px 6px 6px; overflow-y: auto; min-height: 0; flex: 1;
  position: relative; overscroll-behavior: contain;
  scrollbar-width: thin; scrollbar-color: var(--faint) transparent;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--ft), #000 calc(100% - var(--fb)), transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0, #000 var(--ft), #000 calc(100% - var(--fb)), transparent 100%);
}
.list.fade-top { --ft: 18px; }
.list.fade-bottom { --fb: 18px; }

/* Row: [ordinal][thread][preview + details], one grid row so nothing pads it out. */
.list li + li { margin-top: 1px; }
.item {
  position: relative; display: grid; grid-template-columns: 22px 14px 1fr; column-gap: 6px; align-items: start;
  width: 100%; text-align: left; padding: 5px 8px 5px 0; border-radius: 8px;
  transition: background-color 120ms ease-out, transform 120ms ease-out;
}
.item:hover { background: var(--hover); }
.item:active { transform: scale(0.985); }
.item:focus-visible { outline-offset: -2px; }
.num { transition: color 120ms ease-out; }
.item:hover .num { color: var(--ink); }
.item.active { background: var(--wash); }
.num {
  grid-column: 1; text-align: right; color: var(--muted);
  font-size: 11px; font-weight: 500; line-height: var(--row-lh); font-variant-numeric: tabular-nums;
}
.item.active .num { color: var(--accent); font-weight: 650; }
.body { grid-column: 3; min-width: 0; display: flex; flex-direction: column; }
.txt {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: var(--row-lh);
  overflow: hidden; word-break: break-word; color: var(--ink);
}
.item.active .txt:not(.placeholder) { font-weight: 500; }
/* Prompts still ahead of the one you are reading sit a shade quieter, like the thread. */
.list li.cur ~ li .txt { color: var(--ink-ahead); }
.list li.cur ~ li .item:hover .txt { color: var(--ink); }
.txt.placeholder, .list li.cur ~ li .txt.placeholder { color: var(--muted); font-style: italic; }
.meta { color: var(--muted); font-size: 11px; line-height: 1.3; margin-top: 1px; }
.empty { margin: 4px 14px 14px; color: var(--muted); font-size: 12px; }

/* The thread: travelled in cobalt, current node haloed, the rest faint. */
.node { grid-column: 2; align-self: stretch; position: relative; }
.node::before {
  content: ""; position: absolute; left: 50%; top: -6px; bottom: -6px; width: 1.5px;
  transform: translateX(-50%); background: var(--thread);
}
.node::after {
  content: ""; position: absolute; left: 50%; top: 5.5px; width: 7px; height: 7px; margin-left: -3.5px;
  border-radius: 50%; background: var(--thread);
  transition: transform 160ms var(--ease-open);
}
/* The dot you would jump to swells a little under the pointer. */
.item:hover .node::after { transform: scale(1.3); }
.list li:first-child .node::before { top: 9px; }
.list li:last-child .node::before { bottom: auto; height: 15px; }
.list li.cur .node::before { background: linear-gradient(to bottom, var(--thread) 15px, var(--line) 15px); }
.list li.cur .node::after {
  animation: pn-arrive 420ms var(--ease-open);
  top: 4.5px; width: 9px; height: 9px; margin-left: -4.5px; background: var(--accent);
  box-shadow: 0 0 0 3px var(--wash), 0 0 0 4px color-mix(in srgb, var(--accent) 25%, transparent);
}
.list li.cur ~ li .node::before, .list:not(.has-cur) .node::before { background: var(--line); }
/* Becoming current: the dot arrives with a short pop and its halo opens. */
@keyframes pn-arrive {
  0% { transform: scale(0.4); box-shadow: 0 0 0 0 var(--wash), 0 0 0 0 transparent; }
  55% { transform: scale(1.2); }
  100% { transform: scale(1); }
}
.list li.cur:first-child .node::before { background: var(--line); }
.list li.cur:last-child .node::before { background: var(--thread); }
.list li.cur ~ li .node::after, .list:not(.has-cur) .node::after {
  background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--faint);
}

.resize { position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize; z-index: 1; touch-action: none; }
.root[data-side="right"] .resize { left: 0; }
.root[data-side="left"] .resize { right: 0; }
.resize::after {
  content: ""; position: absolute; top: 16px; bottom: 16px; left: 3px; width: 2px; border-radius: 2px;
  background: transparent; transition: background-color 120ms ease-out;
}
.resize:hover::after, .root.dragging .resize::after { background: var(--thread); }
.root.flyout .resize { display: none; }

/* Prompts ChatGPT has not shown yet: a quiet call to find them, and dotted thread over the gaps. */
.more {
  flex: none; display: flex; align-items: center; gap: 8px; margin: 0 8px 6px; padding: 7px 10px;
  width: calc(100% - 16px); text-align: left; border-radius: 8px; color: var(--accent);
  font-size: 12px; font-weight: 550;
  border: 1px dashed color-mix(in srgb, var(--accent) 45%, var(--line));
  transition: background-color 120ms ease-out;
}
.more:hover { background: var(--wash); }
.more-text { min-width: 0; }
.more.busy {
  cursor: default; border: 1px solid transparent; background: var(--sunken); color: var(--muted);
  font-weight: 500; white-space: nowrap;
}
.more.busy .more-text { overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
.more.busy:hover { background: var(--sunken); }
.more.busy svg { display: none; }
.more.busy::before {
  content: ""; flex: none; width: 12px; height: 12px; border-radius: 50%;
  border: 1.5px solid var(--line); border-top-color: var(--accent); animation: pn-spin 800ms linear infinite;
}
.more svg { width: 14px; height: 14px; }
.list li.gap-before::before {
  content: ""; display: block; height: 12px; margin-left: 34px;
  border-left: 1.5px dotted var(--faint);
}
.mk.gap-before::before { background: repeating-linear-gradient(to bottom, var(--faint) 0 2px, transparent 2px 4px); }
.rail .rail-more { color: var(--accent); }

/* Covering card shown while all prompts are being found, so the chat does not flicker. */
.cover {
  position: fixed; z-index: 39; display: grid; place-items: center; cursor: default;
  animation: pn-fade 120ms ease-out;
}
@keyframes pn-fade { from { opacity: 0; } to { opacity: 1; } }
.cover-card {
  display: flex; align-items: center; gap: 12px; padding: 12px 12px 12px 16px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-over);
}
.spin {
  width: 16px; height: 16px; border-radius: 50%; flex: none;
  border: 2px solid var(--line); border-top-color: var(--accent);
  animation: pn-spin 800ms linear infinite;
}
@keyframes pn-spin { to { transform: rotate(360deg); } }
.cover-title { font-weight: 600; }
.cover-count { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.cover-stop {
  margin-left: 6px; padding: 5px 10px; border-radius: 8px; border: 1px solid var(--line);
  font-size: 12px; font-weight: 550; color: var(--ink);
}
.cover-stop:hover { background: var(--hover); }

/* ---- compact timeline rail ---- */
.rail {
  flex-direction: column; align-items: center; width: 36px; max-height: var(--maxh, 70vh); min-height: 0;
  padding: 4px 0; gap: 2px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 999px; box-shadow: var(--shadow);
}
.rail .ib { width: 28px; height: 28px; border-radius: 50%; }
.rail-count {
  font-size: 11px; font-weight: 650; color: var(--accent); font-variant-numeric: tabular-nums;
  padding: 0 4px 2px; cursor: grab; user-select: none; touch-action: none;
}
.track {
  position: relative; flex: 1 1 auto; min-height: 0; width: 100%; overflow-y: auto;
  scrollbar-width: none; display: flex; flex-direction: column; align-items: center; padding: 6px 0;
  overscroll-behavior: contain;
}
.track::-webkit-scrollbar { display: none; }
.mk { position: relative; flex: none; width: 100%; height: 13px; display: grid; place-items: center; }
.mk::before {
  content: ""; position: absolute; top: 0; bottom: 0; left: 50%; width: 1.5px;
  transform: translateX(-50%); background: var(--thread);
}
.mk:first-child::before { top: 50%; }
.mk:last-child::before { bottom: 50%; }
.mk.active::before { background: linear-gradient(to bottom, var(--thread) 50%, var(--line) 50%); }
.mk.active:last-child::before { background: var(--thread); }
.mk.active ~ .mk::before, .track:not(.has-cur) .mk::before { background: var(--line); }
.tick {
  position: relative; height: 2px; border-radius: 2px; background: var(--faint);
  transition: background-color 120ms ease-out, height 120ms ease-out, width 120ms ease-out, transform 180ms var(--ease-open);
}
/* Dock-style magnification: the marker under the pointer and its neighbours widen. */
.mk:hover .tick { transform: scaleX(1.55); }
.mk:has(+ .mk:hover) .tick, .mk:hover + .mk .tick { transform: scaleX(1.28); }
.mk:has(+ .mk + .mk:hover) .tick, .mk:hover + .mk + .mk .tick { transform: scaleX(1.1); }
.mk.active:hover .tick { transform: scaleX(1.2); }
.mk.active .tick { animation: pn-tick 360ms var(--ease-open); }
@keyframes pn-tick { from { transform: scaleX(0.4); } to { transform: scaleX(1); } }
.mk.active ~ .mk .tick { opacity: 0.7; }
.mk.branch .tick { background: repeating-linear-gradient(90deg, var(--faint) 0 3px, transparent 3px 5px); }
.mk:hover .tick { background: var(--ink); opacity: 1; }
.mk.active .tick { background: var(--accent); height: 4px; width: 22px !important; opacity: 1; }
.mk.dim .tick { opacity: 0.2; }
.mk:focus-visible { outline-offset: -2px; }

/* ---- slim edge strip: the rail reduced to its thread; widens on hover or keyboard focus ---- */
.root[data-view="slim"] .rail { transition: width 140ms ease-out; }
.root[data-view="slim"] .rail:not(:hover):not(:focus-within) { width: 10px; padding: 6px 0; border-radius: 5px; box-shadow: none; }
.root[data-view="slim"] .rail:not(:hover):not(:focus-within) > .ib,
.root[data-view="slim"] .rail:not(:hover):not(:focus-within) .rail-count { display: none; }
.root[data-view="slim"] .rail:not(:hover):not(:focus-within) .mk .tick { width: 4px !important; }
.root[data-view="slim"] .rail:not(:hover):not(:focus-within) .mk.active .tick { width: 6px !important; }

.root[data-view="timeline"] .rail { animation: pn-open 160ms var(--ease-open); }
.rail-count { transition: color 120ms ease-out; }

/* ---- collapsed pill ---- */
.root[data-view="collapsed"] .tab { animation: pn-open 160ms var(--ease-open); }
.tab {
  align-items: center; gap: 6px; height: 32px; padding: 0 12px 0 10px; border-radius: 999px;
  background: var(--surface); border: 1px solid var(--line); box-shadow: var(--shadow); color: var(--muted);
  font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums;
  transition: color 120ms ease-out, border-color 120ms ease-out;
}
.tab:hover { color: var(--ink); border-color: color-mix(in srgb, var(--accent) 40%, var(--line)); }
.tab-pos { color: var(--accent); font-weight: 650; }
.tab-pos::after { content: "/"; color: var(--faint); font-weight: 400; margin-left: 6px; }
.tab-pos:empty { display: none; }

/* ---- tooltip & toast ---- */
.tip {
  position: fixed; z-index: 41; max-width: 300px; padding: 8px 11px 9px; pointer-events: none;
  background: var(--surface); border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow-over);
}
.tip::after {
  content: ""; position: absolute; top: calc(var(--ay, 50%) - 5px); width: 9px; height: 9px;
  background: var(--surface); border: solid var(--line); border-width: 1px 1px 0 0;
}
.tip[data-side="right"]::after { right: -5.5px; transform: rotate(45deg); }
.tip[data-side="left"]::after { left: -5.5px; transform: rotate(-135deg); }
.tip.enter { animation: pn-tip 150ms var(--ease-open); }
.tip[data-side="left"].enter { --tx: -6px; }
@keyframes pn-tip { from { opacity: 0; transform: translateX(var(--tx, 6px)); } to { opacity: 1; transform: none; } }
.tip-num { color: var(--accent); font-size: 11px; font-weight: 600; margin-bottom: 3px; font-variant-numeric: tabular-nums; }
.tip-txt { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
.toast {
  position: fixed; z-index: 41; top: 70px; right: 18px; max-width: 290px;
  --dx: 0px;
  display: flex; gap: 10px; align-items: flex-start; padding: 10px 14px 10px 12px;
  background: var(--surface); border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow-over);
  animation: pn-open 160ms var(--ease-open);
}
.toast[data-side="left"] { right: auto; left: 18px; }
.toast::before {
  content: ""; flex: none; width: 8px; height: 8px; margin-top: 6px; border-radius: 50%;
  background: var(--accent); box-shadow: 0 0 0 3px var(--wash);
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}
`;

  // ---------------------------------------------------------------- go

  globalThis.__threadline = Object.freeze({ toggle, alive: extAlive, dispose: stop });
  start();
})();
