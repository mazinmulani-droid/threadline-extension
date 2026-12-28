/*
 * Test-only: a small simulation of ChatGPT's conversation DOM and SPA behaviour.
 *
 * Two markups, both observed on chatgpt.com:
 *  - default ("app"): article[data-turn][data-turn-id] > [data-message-author-role], inner scroller
 *  - ?markup=mweb (signed-out build, Dec 2026): ol[data-conversation-transcript] >
 *    li[data-message-role][id] with the prompt in button[data-user-message-bubble] >
 *    p[data-user-message-copy]; the whole window scrolls.
 */
(() => {
  if (new URLSearchParams(location.search).get('markup') === 'virtual') { setupVirtual(); return; }
  const MWEB = new URLSearchParams(location.search).get('markup') === 'mweb';
  if (MWEB) document.documentElement.classList.add('mweb');
  let thread = document.getElementById('thread');
  if (MWEB) {
    const ol = document.createElement('ol');
    ol.id = 'thread';
    ol.setAttribute('aria-label', 'Conversation');
    ol.setAttribute('data-conversation-transcript', '');
    ol.setAttribute('role', 'list');
    thread.replaceWith(ol);
    thread = ol;
  }
  const scroller = MWEB ? document.scrollingElement : document.getElementById('scroller');
  const WORDS = 'alpha river quantum garden lattice orbit maple vector cipher harbor prism ember tundra signal canyon velvet'.split(' ');
  const USER_TURN_SEL = '[data-turn="user"], [data-message-role="user"]';
  let turnSeq = 0;
  let virtualize = false;

  function promptText(i, seed) {
    const n = 4 + ((i * 7 + seed) % 40);
    const words = [];
    for (let k = 0; k < n; k++) words.push(WORDS[(i * 3 + k * 5 + seed) % WORDS.length]);
    return 'Q' + (i + 1) + ' ' + words.join(' ');
  }

  function branchCounter(branch) {
    const br = document.createElement('div');
    br.className = 'branch';
    const prev = document.createElement('button'); prev.textContent = '‹'; prev.setAttribute('aria-label', 'Previous response');
    const ctr = document.createElement('div');
    // React renders "{index}/{total}" as separate text nodes; mimic that.
    ctr.append(document.createTextNode(String(branch[0])), document.createTextNode('/'), document.createTextNode(String(branch[1])));
    const next = document.createElement('button'); next.textContent = '›'; next.setAttribute('aria-label', 'Next response');
    br.append(prev, ctr, next);
    return br;
  }

  function userTurnApp(text, opts) {
    const id = 't' + (++turnSeq);
    const a = document.createElement('article');
    a.setAttribute('data-testid', 'conversation-turn-' + turnSeq);
    a.setAttribute('data-turn-id', id);
    a.setAttribute('data-turn', 'user');
    const h = document.createElement('h5');
    h.className = 'sr-only';
    h.textContent = 'You said:';
    const msg = document.createElement('div');
    msg.setAttribute('data-message-author-role', 'user');
    msg.setAttribute('data-message-id', 'm-' + id);
    if (opts.image) {
      const img = document.createElement('img');
      img.className = 'att';
      img.alt = '';
      msg.appendChild(img);
    }
    if (text) {
      const b = document.createElement('div');
      b.className = 'bubble';
      b.textContent = text;
      msg.appendChild(b);
    }
    a.append(h, msg);
    if (opts.branch) a.appendChild(branchCounter(opts.branch));
    return a;
  }

  function userTurnMweb(text, opts) {
    const li = document.createElement('li');
    li.setAttribute('data-message-role', 'user');
    li.id = 'u-' + (++turnSeq) + '-0000-4000-8000-000000000000';
    const wrap = document.createElement('div');
    wrap.setAttribute('data-submit-message-animation-target', '');
    if (opts.image) {
      const img = document.createElement('img');
      img.className = 'att';
      img.alt = '';
      wrap.appendChild(img);
    }
    if (text) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bubble';
      b.setAttribute('data-user-message-bubble', '');
      const p = document.createElement('p');
      p.setAttribute('data-user-message-copy', '');
      p.dir = 'auto';
      p.textContent = text;
      b.appendChild(p);
      wrap.appendChild(b);
    }
    // Action buttons with visible labels: their text must not leak into previews.
    const actions = document.createElement('div');
    actions.setAttribute('data-user-message-actions', '');
    for (const label of ['Copy', 'Select']) { const x = document.createElement('button'); x.textContent = label; actions.appendChild(x); }
    li.append(wrap, actions);
    if (opts.branch) li.appendChild(branchCounter(opts.branch));
    return li;
  }

  const userTurn = (text, opts = {}) => (MWEB ? userTurnMweb(text, opts) : userTurnApp(text, opts));

  function assistantTurn(text, lines = 6) {
    const id = 't' + (++turnSeq);
    const a = document.createElement(MWEB ? 'li' : 'article');
    let msg;
    if (MWEB) {
      a.setAttribute('data-message-role', 'assistant');
      a.id = 'a-' + id;
      msg = document.createElement('div');
      msg.setAttribute('data-assistant-markdown', '');
      a.appendChild(msg);
    } else {
      a.setAttribute('data-turn-id', id);
      a.setAttribute('data-turn', 'assistant');
      const h = document.createElement('h6'); h.className = 'sr-only'; h.textContent = 'ChatGPT said:';
      msg = document.createElement('div');
      msg.setAttribute('data-message-author-role', 'assistant');
      msg.setAttribute('data-message-id', 'm-' + id);
      a.append(h, msg);
    }
    for (let i = 0; i < lines; i++) {
      const p = document.createElement('p');
      p.textContent = text + ' — paragraph ' + (i + 1) + '. ' + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(2);
      msg.appendChild(p);
    }
    a._content = msg;
    return a;
  }

  function setPath(path) { history.pushState({}, '', path + (MWEB ? '?markup=mweb' : '')); }

  const mock = {
    markup: MWEB ? 'mweb' : 'app',
    userTurnSelector: USER_TURN_SEL,
    /** Replace the conversation like ChatGPT does on SPA navigation. */
    loadConversation(id, n, opts = {}) {
      setPath(opts.project ? '/g/g-p-123abc-my-project/c/' + id : (MWEB ? '/uc/' : '/c/') + id);
      const frag = document.createDocumentFragment();
      for (let i = 0; i < n; i++) {
        frag.appendChild(userTurn(promptText(i, opts.seed || 0) + (opts.tag ? ' ' + opts.tag : '')));
        frag.appendChild(assistantTurn('Answer ' + (i + 1), opts.lines || 4));
      }
      thread.replaceChildren(frag);
      scroller.scrollTop = 0;
      if (virtualize) mock.applyVirtualization();
    },
    goHome() { setPath('/'); thread.replaceChildren(); },
    addPrompt(text, opts) {
      const u = userTurn(text, opts);
      thread.appendChild(u);
      return u;
    },
    /** Stream an assistant reply in many small DOM insertions. */
    streamAnswer(chunks = 60, everyMs = 15) {
      const a = assistantTurn('Streaming', 0);
      thread.appendChild(a);
      const msg = a._content;
      return new Promise((resolve) => {
        let i = 0;
        const t = setInterval(() => {
          const s = document.createElement('span');
          s.textContent = 'token' + i + ' ';
          msg.appendChild(s);
          if (++i >= chunks) { clearInterval(t); resolve(); }
        }, everyMs);
      });
    },
    /** Edit prompt k (0-based among user turns): new text, version counter, later turns replaced. */
    editPrompt(k, text) {
      const users = thread.querySelectorAll(USER_TURN_SEL);
      const old = users[k];
      const fresh = userTurn(text, { branch: [2, 2] });
      let n = old.nextSibling;
      while (n) { const nx = n.nextSibling; n.remove(); n = nx; }
      old.replaceWith(fresh);
      thread.appendChild(assistantTurn('Answer to edited prompt', 3));
      return fresh;
    },
    setDark(on, { useClass = false } = {}) {
      document.body.classList.toggle('dark-bg', on);
      if (useClass) document.documentElement.classList.toggle('dark', on);
      else document.documentElement.classList.remove('dark');
    },
    /** Simulate lazy mounting: turns far from the viewport keep their height but lose their contents. */
    enableVirtualization(on) {
      virtualize = on;
      if (on) mock.applyVirtualization();
      else Array.from(thread.children).filter((a) => a.dataset.stash).forEach(restore);
    },
    applyVirtualization() {
      const vh = innerHeight;
      for (const a of thread.children) {
        const r = a.getBoundingClientRect();
        const far = r.bottom < -vh || r.top > 2 * vh;
        if (far && !a.dataset.stash) {
          a.style.height = r.height + 'px';
          a.dataset.stash = '1';
          a._kids = Array.from(a.childNodes);
          a.replaceChildren();
        } else if (!far && a.dataset.stash) restore(a);
      }
    },
    scroller,
    thread
  };
  function restore(a) { a.replaceChildren(...a._kids); a.style.height = ''; delete a.dataset.stash; }
  (MWEB ? window : scroller).addEventListener('scroll', () => { if (virtualize) requestAnimationFrame(mock.applyVirtualization); }, { passive: true });

  window.mock = mock;
  mock.loadConversation('conv-one', 30);
})();


/*
 * ?markup=virtual — the current signed-in app (observed December 2026):
 *   [data-thread-user-message-navigation-content] (full height)
 *     div[data-virtualized-turn] style="height; contain: size; overflow-y: clip; margin-top"
 *       div[data-turn-key=<prompt id>]
 *         h4[data-conversation-role=user] "You said:"
 *         div[data-transcript-key=user-message-…] > div[data-user-message-bubble] > div[dir=auto]
 *         h4[data-conversation-role=assistant], div[data-transcript-key=assistant-message-0][data-turn-response=answer]
 * Only turns near the viewport are in the page; the rest are removed and replaced by space of the
 * same height. The conversation opens scrolled to the bottom, and the inner element scrolls.
 */
function setupVirtual() {
  document.documentElement.classList.add('virtual');
  // Test switch: make Threadline's hidden copy fail to show a chat (to test the fallback).
  if (window.top !== window && localStorage.getItem('mock:blockFrames') === '1') { window.mock = null; return; }
  const scroller = document.getElementById('scroller');
  scroller.setAttribute('data-app-action-timeline-scroll', '');
  const old = document.getElementById('thread');
  // thread element (full height) > loading area (while older batches remain) > container > window
  const nav = document.createElement('div');
  nav.id = 'thread';
  nav.setAttribute('data-thread-user-message-navigation-content', '');
  const loader = document.createElement('div');
  loader.className = 'older-loader';
  loader.style.height = '56px';
  const spinnerWrap = document.createElement('div');
  spinnerWrap.setAttribute('role', 'status');
  const spinner = document.createElement('div');
  spinner.setAttribute('data-loading-indicator', ''); // as on chatgpt.com
  spinner.style.cssText = 'width:24px;height:24px;margin:16px auto;border-radius:50%;border:2px solid #888;';
  spinnerWrap.appendChild(spinner);
  loader.appendChild(spinnerWrap);
  const cont = document.createElement('div');
  cont.style.position = 'relative';
  cont.style.display = 'flow-root'; // like ChatGPT: the window's margin-top stays inside the container
  const win = document.createElement('div');
  cont.appendChild(win);
  // As measured in a Project chat: thread > wrapper[data-thread-find-target] > (loading area, container).
  const target = document.createElement('div');
  target.setAttribute('data-chatgpt-conversation-selection-target', '');
  target.setAttribute('data-thread-find-target', '');
  target.append(loader, cont);
  nav.append(target);
  old.replaceWith(nav);
  // After you send, ChatGPT adds room below the chat so your new prompt can sit at the top.
  const spacer = document.createElement('div');
  spacer.className = 'live-spacer';
  spacer.style.height = '0px';
  nav.after(spacer);
  let live = false;
  const WORDS = 'alpha river quantum garden lattice orbit maple vector cipher harbor prism ember tundra signal canyon velvet'.split(' ');
  const GAP = 12;
  let turns = [];
  let currentId = null;
  const saved = {
    has: (id) => localStorage.getItem('mock:conv:' + id) !== null,
    get: (id) => JSON.parse(localStorage.getItem('mock:conv:' + id)).turns,
    page: (id) => JSON.parse(localStorage.getItem('mock:conv:' + id)).page,
    set: (id, t, pg) => localStorage.setItem('mock:conv:' + id, JSON.stringify({ turns: t, page: pg === Infinity ? null : pg }))
  };
  const persist = () => { if (currentId) saved.set(currentId, turns, page); };
  let from = 0; // first loaded turn (older ones are still "on the server")
  let page = Infinity;
  let fetching = false;
  let seq = 0;
  const mountedEls = new Map();
  let raf = 0;

  const promptText = (i, seed) => {
    const n = 4 + ((i * 7 + seed) % 40);
    const w = [];
    for (let k = 0; k < n; k++) w.push(WORDS[(i * 3 + k * 5 + seed) % WORDS.length]);
    return 'Q' + (i + 1) + ' ' + w.join(' ');
  };
  const heightOf = (t) => 120 + Math.ceil((t.text || '').length / 55) * 24 + (t.image ? 110 : 0) + t.lines * 52;
  const loaded = () => turns.slice(from);
  const tops = () => { const out = []; let y = 0; for (const t of loaded()) { out.push(y); y += t.h + GAP; } return out; };
  const total = () => loaded().reduce((a, t) => a + t.h + GAP, 0);
  const contTop = () => cont.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

  function buildTurn(t) {
    const w = document.createElement('div');
    w.setAttribute('data-virtualized-turn', '');
    const turn = document.createElement('div');
    turn.setAttribute('data-turn-key', t.tempKey || t.key);
    if (t.noUser) { // the answer is in, the prompt part not rendered yet
      const ans = document.createElement('div'); ans.setAttribute('data-turn-response', 'answer'); ans.textContent = 'Answer ' + t.key.slice(-4);
      turn.appendChild(ans); w.appendChild(turn); return w;
    }
    const h4 = document.createElement('h4'); h4.className = 'sr-only'; h4.setAttribute('data-conversation-role', 'user'); h4.textContent = 'You said:';
    const ub = document.createElement('div'); ub.setAttribute('data-transcript-key', 'user-message-' + t.key.slice(0, 6) + '-0'); ub.className = 'user-block';
    // Prompts sent in this tab keep the chat's first, local id (measured on chatgpt.com).
    ub.setAttribute('data-chatgpt-selection-conversation-id', t.conv || currentId || '');
    if (t.image) { const img = document.createElement('img'); img.className = 'att'; img.alt = ''; ub.appendChild(img); }
    if (t.text) {
      const bub = document.createElement('div'); bub.className = 'bubble'; bub.setAttribute('data-user-message-bubble', 'true');
      const d = document.createElement('div'); d.dir = 'auto'; d.textContent = t.text; bub.appendChild(d); ub.appendChild(bub);
    }
    if (t.branch) {
      const br = document.createElement('div'); br.className = 'branch';
      const c = document.createElement('div'); c.append(document.createTextNode(String(t.branch[0])), document.createTextNode('/'), document.createTextNode(String(t.branch[1])));
      br.appendChild(c); ub.appendChild(br);
    }
    const ah = document.createElement('h4'); ah.className = 'sr-only'; ah.setAttribute('data-conversation-role', 'assistant'); ah.textContent = 'ChatGPT said:';
    const ans = document.createElement('div'); ans.setAttribute('data-transcript-key', 'assistant-message-0'); ans.setAttribute('data-turn-response', 'answer');
    for (let i = 0; i < t.lines; i++) { const p = document.createElement('p'); p.textContent = 'Answer ' + t.key.slice(-4) + ' — paragraph ' + (i + 1) + '. Lorem ipsum dolor sit amet, consectetur adipiscing elit.'; ans.appendChild(p); }
    turn.append(h4, ub, ah, ans);
    w.appendChild(turn);
    return w;
  }

  function render() {
    raf = 0;
    const L = loaded();
    loader.style.display = from > 0 ? '' : 'none';
    cont.style.height = total() + 'px';
    const last = L[L.length - 1];
    spacer.style.height = (live && last ? Math.max(0, scroller.clientHeight - last.h - 60) : 0) + 'px';
    const T = tops();
    const vt = scroller.scrollTop - contTop();
    const vh = scroller.clientHeight;
    let a = -1;
    let b = -1;
    for (let i = 0; i < L.length; i++) {
      if (T[i] + L[i].h >= vt - vh * 0.5 && T[i] <= vt + vh * 1.5) { if (a < 0) a = i; b = i; }
    }
    const want = a < 0 ? [] : L.slice(a, b + 1);
    win.style.marginTop = (a < 0 ? 0 : T[a]) + 'px';
    const wantKeys = new Set(want.map((t) => t.key));
    for (const [k, w] of mountedEls) if (!wantKeys.has(k)) { w.remove(); mountedEls.delete(k); }
    let prev = null;
    want.forEach((t, i) => {
      let w = mountedEls.get(t.key);
      if (!w || w._v !== t.v) { if (w) w.remove(); w = buildTurn(t); w._v = t.v; mountedEls.set(t.key, w); }
      if (t.growOnce && !t.grown) { // like images in an answer finishing loading after it appears
        t.grown = true;
        setTimeout(() => {
          const el = mountedEls.get(t.key);
          const above = el && el.getBoundingClientRect().bottom < scroller.getBoundingClientRect().top + 80;
          t.h += t.growOnce; t.v++; render();
          // ChatGPT keeps the view steady when something above grows (measured: the scroll position
          // moves together with the height change).
          if (t.compensate && above) scroller.scrollTop += t.growOnce;
        }, 700);
      }
      w.style.cssText = 'height: ' + t.h + 'px; contain: size; overflow-y: clip; margin-top: ' + (i === 0 ? 0 : GAP) + 'px;';
      if (prev ? prev.nextSibling !== w : win.firstChild !== w) win.insertBefore(w, prev ? prev.nextSibling : win.firstChild);
      prev = w;
    });
    // Near the top: fetch the next older batch after a short "network" delay, keeping the view steady.
    if (from > 0 && !fetching && scroller.scrollTop < 300) {
      fetching = true;
      setTimeout(() => {
        const before = scroller.scrollHeight;
        from = Math.max(0, from - page);
        fetching = false;
        render();
        scroller.scrollTop += scroller.scrollHeight - before;
        render();
      }, 400);
    }
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(render); };
  scroller.addEventListener('scroll', schedule, { passive: true });
  const key = () => (++seq).toString(16).padStart(8, '0') + '-' + Math.random().toString(16).slice(2, 6) + '-4a1b-9c2d-' + Date.now().toString(16).slice(-8);
  const makeTurn = (text, opts = {}) => { const t = { key: key(), text, image: !!opts.image, branch: opts.branch || null, lines: opts.lines || 4, v: 0 }; if (opts.conv) t.conv = opts.conv; t.h = heightOf(t); return t; };
  const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, () => Math.floor(Math.random() * 16).toString(16));
  /** Put turn i's top just under the header, as ChatGPT does with a prompt you just sent. */
  const toPrompt = (i) => { render(); scroller.scrollTop = contTop() + tops()[i - from] - 64; render(); };
  const toBottom = () => { render(); scroller.scrollTop = scroller.scrollHeight; render(); };

  window.mock = {
    markup: 'virtual',
    userTurnSelector: '[data-turn-key]',
    scroller,
    thread: nav,
    container: cont,
    loadConversation(id, n, opts = {}) {
      history.pushState({}, '', '/c/' + id + '?markup=virtual');
      mock.temporary = false;
      const show = () => {
        // Like ChatGPT: the chat you leave stays in the page, hidden in its own scroll area.
        if (currentId && mountedEls.size) {
          const hiddenHost = document.createElement('div');
          hiddenHost.setAttribute('data-app-action-timeline-scroll', '');
          hiddenHost.className = 'old-chat';
          hiddenHost.style.cssText = 'height:0;overflow:hidden;visibility:hidden;';
          for (const w of mountedEls.values()) hiddenHost.appendChild(w);
          document.querySelectorAll('.old-chat').forEach((h) => h.remove()); // keep only the last one
          document.querySelector('main').appendChild(hiddenHost);
        }
        mountedEls.clear();
        live = false;
        document.querySelectorAll('.pre-turn').forEach((n) => n.remove());
        // A chat keeps its prompts (and ids) when you come back to it.
        if (!opts.fresh && saved.has(id) && saved.get(id).length === n) {
          turns = saved.get(id);
          for (const t of turns) delete t.conv; // reopened from the server: tagged with the real id
        }
        else {
          turns = [];
          for (let i = 0; i < n; i++) turns.push(makeTurn(promptText(i, opts.seed || 0) + (opts.tag ? ' ' + opts.tag : ''), { lines: opts.lines || 4 }));
        }
        currentId = id;
        page = opts.page || Infinity;
        persist();
        from = page === Infinity ? 0 : Math.max(0, n - page);
        fetching = false;
        if (opts.atTop) { render(); scroller.scrollTop = 0; render(); } else toBottom();
      };
      // ChatGPT changes the address first and swaps the messages a moment later.
      if (opts.slowSwitch) setTimeout(show, opts.slowSwitch); else show();
    },
    /** Open the chat named in the address (what happens inside Threadline's hidden copy). */
    openFromAddress() {
      const m = /\/c\/([^/?#]+)/.exec(location.pathname);
      if (!m) return false;
      if (!saved.has(m[1])) { render(); return true; } // a chat the "server" does not have: nothing to show
      currentId = m[1];
      turns = saved.get(m[1]);
      for (const t of turns) delete t.conv; // loaded from the server: tagged with the real id
      page = saved.page(m[1]) || Infinity;
      from = page === Infinity ? 0 : Math.max(0, turns.length - page);
      toBottom();
      return true;
    },
    addPrompt(text, opts) { turns.push(makeTurn(text, opts)); persist(); toBottom(); },
    /** "New chat": the address goes home and the open chat is kept in the page, hidden. */
    async newChat(opts = {}) {
      mock.temporary = Boolean(opts.temporary);
      history.pushState({}, '', '/?markup=virtual' + (mock.temporary ? '&temporary-chat=true' : ''));
      // Like a chat switch: the address changes first, the chat you left is hidden a moment later.
      if (opts.slowSwitch) await new Promise((r) => setTimeout(r, opts.slowSwitch));
      if (currentId && mountedEls.size) {
        const hiddenHost = document.createElement('div');
        hiddenHost.setAttribute('data-app-action-timeline-scroll', '');
        hiddenHost.className = 'old-chat';
        hiddenHost.style.cssText = 'height:0;overflow:hidden;visibility:hidden;';
        for (const w of mountedEls.values()) hiddenHost.appendChild(w);
        document.querySelectorAll('.old-chat').forEach((h) => h.remove());
        document.querySelector('main').appendChild(hiddenHost);
      }
      mountedEls.clear();
      turns = [];
      currentId = null;
      page = Infinity;
      from = 0;
      live = false;
      render();
      scroller.scrollTop = 0;
    },
    /**
     * Send a prompt the way chatgpt.com does it (measured December 2026):
     *  - in a new chat, the prompt first shows outside any turn (no id, no chat id) for ~200 ms;
     *    then the address becomes /c/local-chatgpt%3A<uuid> and the prompt a turn tagged with that
     *    local id; ~2 s later the address gets the real id, while the turns keep the local one;
     *  - in an open chat, the new turn appears at once (tagged local unless opts.realTag);
     *  - the new prompt is scrolled to the top, with room added below; the answer then streams.
     * Resolves when the answer is complete.
     */
    async sendLive(text, opts = {}) {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const fresh = !currentId;
      if (fresh) {
        const pre = document.createElement('div');
        pre.className = 'pre-turn user-block';
        pre.setAttribute('data-transcript-key', 'user-message-pre-0');
        const h4 = document.createElement('h4'); h4.className = 'sr-only'; h4.setAttribute('data-conversation-role', 'user'); h4.textContent = 'You said:';
        const bub = document.createElement('div'); bub.className = 'bubble'; bub.setAttribute('data-user-message-bubble', 'true');
        const d = document.createElement('div'); d.dir = 'auto'; d.textContent = text; bub.appendChild(d);
        pre.append(h4, bub);
        target.appendChild(pre);
        await wait(opts.preMs || 200);
        pre.remove();
        const localId = 'local-chatgpt:' + uuid();
        history.pushState({}, '', '/c/' + encodeURIComponent(localId) + '?markup=virtual' + (mock.temporary ? '&temporary-chat=true' : ''));
        currentId = localId;
        mock.localId = localId;
      }
      const conv = opts.realTag ? undefined : (mock.localId && turns.every((t) => t.conv === mock.localId) ? mock.localId : 'local-chatgpt:' + uuid());
      const t = makeTurn(text, { lines: 1, conv });
      turns.push(t);
      live = true;
      toPrompt(turns.length - 1);
      if (fresh) {
        setTimeout(() => {
          const realId = 'live-' + uuid().slice(0, 13);
          history.pushState({}, '', '/c/' + realId + '?markup=virtual' + (mock.temporary ? '&temporary-chat=true' : ''));
          currentId = realId;
          mock.realId = realId;
          persist();
        }, opts.idMs || 2000);
      } else persist();
      // The answer streams in: the turn grows, the view stays where it is.
      const lines = opts.lines || 6;
      for (let i = 1; i < lines; i++) { await wait(opts.everyMs || 60); t.lines++; t.h = heightOf(t); t.v++; render(); }
      persist();
      if (fresh) await wait(Math.max(0, (opts.idMs || 2000) - lines * (opts.everyMs || 60)) + 50);
    },
    /** Append prompts to a chat as if sent from another device, without showing it. */
    addElsewhere(id, texts) { const t = saved.get(id); for (const x of texts) t.push(makeTurn(x)); saved.set(id, t, saved.page(id) || Infinity); },
    streamAnswer(chunks = 40, everyMs = 20) {
      const t = turns[turns.length - 1];
      return new Promise((resolve) => {
        let i = 0;
        const iv = setInterval(() => { t.lines++; t.h = heightOf(t); t.v++; toBottom(); if (++i >= chunks) { clearInterval(iv); resolve(); } }, everyMs);
      });
    },
    editPrompt(k, text) { turns = turns.slice(0, k); turns.push(makeTurn(text, { branch: [2, 2], lines: 3 })); persist(); toBottom(); },
    setDark(on) { document.body.classList.toggle('dark-bg', on); },
    count: () => turns.length,
    loadedFrom: () => from,
    textOf: (i) => turns[i].text,
    keyOf: (i) => turns[i].key,
    turnEl: (i) => win.querySelector('[data-turn-key="' + turns[i].key + '"]'),
    /** Scroll so turn i's top sits `offset` px below the scroller's top (turn must be loaded). */
    scrollToTurn(i, offset = 80) { scroller.scrollTop = contTop() + tops()[i - from] - offset; render(); },
    /** Jump without letting the mock re-render first: shows what a fast scroll looks like. */
    jumpRaw(top) { scroller.scrollTop = top; },
    /** ChatGPT re-measuring messages after loading: every height changes. */
    remeasure(delta = 40) { for (const t of turns) t.h += delta; render(); },
    /** Turn i grows by `px` 0.7 s after it is next shown (late images), without scroll compensation. */
    growLater(i, px, compensate = false) { turns[i].growOnce = px; turns[i].grown = false; turns[i].compensate = compensate; },
    /** Silently change heights of turns that are not shown (ChatGPT re-estimating). */
    reshapeHidden(delta) { for (const t of turns) if (!mountedEls.has(t.key)) t.h += delta; render(); },
    mountedCount: () => mountedEls.size,
    /** Like ChatGPT while it loads older messages: turn i briefly shows under another id. */
    tempKey(i, ms) { const t = turns[i]; t.tempKey = 'temp-' + t.key; t.v++; render(); setTimeout(() => { delete t.tempKey; t.v++; render(); }, ms); },
    /** Turn i briefly shows without its prompt part (only the answer rendered yet). */
    hideUser(i, ms) { const t = turns[i]; t.noUser = true; t.v++; render(); setTimeout(() => { delete t.noUser; t.v++; render(); }, ms); },
    /** A busy page: changes every 150 ms inside the conversation area and outside it (other extensions). */
    busy(on) {
      clearInterval(window.__busy);
      document.querySelectorAll('.busy-node').forEach((n) => n.remove());
      if (!on) return;
      const inMain = document.createElement('div'); inMain.className = 'busy-node'; document.querySelector('main').prepend(inMain);
      const outside = document.createElement('div'); outside.className = 'busy-node'; document.body.appendChild(outside);
      let i = 0;
      window.__busy = setInterval(() => { inMain.textContent = 'tick ' + i; outside.textContent = '02:00:' + (i++ % 60); }, 150);
    }
  };
  if (!window.mock.openFromAddress()) window.mock.loadConversation('virt-one', 40);
}
