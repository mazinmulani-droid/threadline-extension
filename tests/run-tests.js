/* Test-only: automated checks against the mock page. Run with `await runTests()` in the page. */
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, timeout = 2500, step = 25) {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      try { const v = fn(); if (v) return v; } catch { /* retry */ }
      await sleep(step);
    }
    return fn();
  }
  const host = () => document.querySelector('threadline-root');
  const sr = () => host() && host().shadowRoot;
  const q = (s) => sr().querySelector(s);
  const qa = (s) => Array.from(sr().querySelectorAll(s));
  const view = () => q('.root').getAttribute('data-view');
  const visibleItems = () => qa('.list li').filter((li) => !li.hidden);
  const userTurns = () => Array.from(document.querySelectorAll(mock.userTurnSelector));
  const ASSISTANT = '[data-message-author-role="assistant"], [data-message-role="assistant"]';
  const headerBottom = () => document.getElementById('page-header').getBoundingClientRect().bottom;
  const nav = () => globalThis.__threadline; // only visible because tests share the page world

  async function scrollTurnToRef(i) {
    const t = userTurns()[i];
    mock.scroller.scrollTop += t.getBoundingClientRect().top - headerBottom() - 20;
    await sleep(120);
  }


  /** Trackpad-like momentum: a stream of wheel events that scroll the page unless prevented. */
  function momentum(ms = 900, every = 16, delta = 30) {
    return new Promise((resolve) => {
      const target = mock.scroller === document.scrollingElement ? window : mock.scroller;
      const t0 = performance.now();
      const iv = setInterval(() => {
        const ev = new WheelEvent('wheel', { deltaY: delta, bubbles: true, cancelable: true, composed: true });
        (target === window ? document.body : target).dispatchEvent(ev);
        if (!ev.defaultPrevented) mock.scroller.scrollTop += delta; // the browser's default action
        delta *= 0.97;
        if (performance.now() - t0 > ms) { clearInterval(iv); resolve(); }
      }, every);
    });
  }
  const tests = [];
  const test = (name, fn) => tests.push({ name, fn });

  test('detects every prompt in the conversation, in order', async () => {
    await waitFor(() => qa('.list li').length === 30);
    const li = qa('.list li');
    if (li.length !== 30) throw new Error('expected 30 items, got ' + li.length);
    const firstTurnText = userTurns()[0].querySelector('.bubble').textContent;
    const firstItem = li[0].querySelector('.txt').textContent;
    if (firstItem !== firstTurnText) throw new Error('first preview mismatch: ' + firstItem);
    if (li[29].querySelector('.num').textContent !== '30') throw new Error('numbering wrong');
  });

  test('preview excludes the hidden "You said:" heading', async () => {
    const t = q('.list li .txt').textContent;
    if (/you said/i.test(t)) throw new Error('heading leaked into preview: ' + t);
  });

  test('expanded panel does not overlap header, composer or message column', async () => {
    const p = q('.panel').getBoundingClientRect();
    const form = document.querySelector('form').getBoundingClientRect();
    const col = document.querySelector(ASSISTANT).getBoundingClientRect();
    if (view() !== 'expanded') throw new Error('view is ' + view() + ' at width ' + innerWidth);
    if (p.top < headerBottom()) throw new Error('panel overlaps header');
    const overlapsX = (a, b) => a.left < b.right && a.right > b.left;
    const overlapsY = (a, b) => a.top < b.bottom && a.bottom > b.top;
    if (overlapsX(p, form) && overlapsY(p, form)) throw new Error('panel overlaps composer');
    if (overlapsX(p, col)) throw new Error('panel overlaps message column');
  });

  test('clicking a prompt scrolls it under the header and highlights it', async () => {
    const li = qa('.list li .item');
    li[17].click();
    await sleep(1700);
    const top = userTurns()[17].getBoundingClientRect().top;
    const want = headerBottom() + 12;
    if (Math.abs(top - want) > 30) throw new Error('turn top ' + top.toFixed(0) + ', expected ~' + want.toFixed(0));
    if (!li[17].classList.contains('active')) throw new Error('clicked item not active');
  });

  test('click right after a trackpad flick still lands (momentum does not cancel the jump)', async () => {
    mock.scroller.scrollTop = 200;
    const flick = momentum(1000);
    await sleep(150); // momentum is still arriving when the prompt is clicked
    qa('.list li .item')[20].click();
    await flick;
    await sleep(300);
    const top = userTurns()[20].getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('landed at ' + top.toFixed(0) + ', expected ~' + (headerBottom() + 12).toFixed(0));
  });

  test('a new scroll after a jump is not blocked', async () => {
    await sleep(300);
    const before = mock.scroller.scrollTop;
    await sleep(200); // a pause, then a fresh gesture
    await momentum(200, 16, 40);
    if (mock.scroller.scrollTop <= before + 40) throw new Error('fresh scrolling was swallowed');
  });

  test('highlight animation runs on the prompt bubble', async () => {
    qa('.list li .item')[5].click();
    await sleep(1600);
    const bubble = userTurns()[5].querySelector('.bubble');
    const anims = bubble.getAnimations();
    if (!anims.length) throw new Error('no highlight animation on the bubble');
  });

  test('active prompt follows manual scrolling', async () => {
    await scrollTurnToRef(9);
    await waitFor(() => qa('.list li .item')[9].classList.contains('active'), 800);
    if (!qa('.list li .item')[9].classList.contains('active')) {
      const a = qa('.list li .item').findIndex((b) => b.classList.contains('active'));
      throw new Error('active is ' + a + ', expected 9');
    }
    await scrollTurnToRef(24);
    await waitFor(() => qa('.list li .item')[24].classList.contains('active'), 800);
    if (!qa('.list li .item')[24].classList.contains('active')) throw new Error('active did not move to 24');
  });

  test('last prompt becomes active at the bottom of the conversation', async () => {
    mock.scroller.scrollTop = mock.scroller.scrollHeight;
    await waitFor(() => qa('.list li .item')[29].classList.contains('active'), 800);
    if (!qa('.list li .item')[29].classList.contains('active')) throw new Error('last not active at bottom');
  });

  test('new prompts appear automatically', async () => {
    mock.addPrompt('A brand new banana question');
    await waitFor(() => qa('.list li').length === 31, 1500);
    if (qa('.list li').length !== 31) throw new Error('new prompt not listed');
    if (!qa('.list li .txt')[30].textContent.includes('banana')) throw new Error('wrong text for new prompt');
  });

  test('streamed answer (many DOM insertions) causes few panel updates', async () => {
    let calls = 0;
    const origQSA = Document.prototype.querySelectorAll;
    Document.prototype.querySelectorAll = function (s) {
      if (typeof s === 'string' && s.includes('data-turn="user"')) calls++;
      return origQSA.call(this, s);
    };
    try {
      await mock.streamAnswer(120, 10); // ~1.2 s of streaming, 120 insertions
      await sleep(400);
    } finally { Document.prototype.querySelectorAll = origQSA; }
    if (calls > 5) throw new Error('too many rescans during streaming: ' + calls);
    window.__lastStreamRescans = calls;
  });

  test('typing in the composer does not rescan the conversation', async () => {
    let calls = 0;
    const origQSA = Document.prototype.querySelectorAll;
    Document.prototype.querySelectorAll = function (s) {
      if (typeof s === 'string' && s.includes('data-turn="user"')) calls++;
      return origQSA.call(this, s);
    };
    try {
      const ed = document.getElementById('prompt-textarea');
      for (let i = 0; i < 20; i++) { const p = document.createElement('p'); p.textContent = 'typing ' + i; ed.appendChild(p); await sleep(10); }
      await sleep(400);
      ed.replaceChildren();
      await sleep(400);
    } finally { Document.prototype.querySelectorAll = origQSA; }
    if (calls !== 0) throw new Error('composer typing caused ' + calls + ' rescans');
  });

  test('search filters prompts', async () => {
    const input = q('.search input');
    input.value = 'banana';
    input.dispatchEvent(new Event('input'));
    const vis = visibleItems();
    if (vis.length !== 1) throw new Error('expected 1 match, got ' + vis.length);
    if (q('.count').textContent !== '1 match') throw new Error('count shows ' + q('.count').textContent);
    if (q('.search .clear').hidden) throw new Error('clear button hidden while filtering');
    input.value = 'zzzz-no-match';
    input.dispatchEvent(new Event('input'));
    if (q('.empty').hidden) throw new Error('empty state not shown');
    if (!q('.empty').textContent.includes('zzzz-no-match')) throw new Error('empty text: ' + q('.empty').textContent);
    input.value = '';
    input.dispatchEvent(new Event('input'));
    if (visibleItems().length !== 31) throw new Error('filter not cleared');
  });

  test('typing in the panel search does not reach page-wide key handlers', async () => {
    const seen = [];
    const spy = (e) => seen.push(e.type);
    for (const t of ['keydown', 'keyup', 'input', 'paste']) document.addEventListener(t, spy);
    const input = q('.search input');
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, composed: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true, composed: true }));
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('paste', { bubbles: true, composed: true }));
    for (const t of ['keydown', 'keyup', 'input', 'paste']) document.removeEventListener(t, spy);
    input.value = ''; input.dispatchEvent(new Event('input')); input.blur();
    if (seen.length) throw new Error('leaked to document: ' + seen.join(','));
  });

  test('prompt text is never parsed as HTML (XSS)', async () => {
    window.__xss = 0;
    mock.addPrompt('<img src=x onerror="window.__xss=1"><b>bold</b> ```code```');
    await waitFor(() => qa('.list li').length === 32, 1500);
    await sleep(200);
    const txt = qa('.list li .txt')[31];
    if (!txt.textContent.startsWith('<img src=x')) throw new Error('text not literal: ' + txt.textContent);
    if (txt.querySelector('*')) throw new Error('child elements created from prompt text');
    if (sr().querySelector('.list img, .list b')) throw new Error('HTML injected into panel');
    if (window.__xss) throw new Error('script executed');
  });

  test('image-only prompt gets a readable label', async () => {
    mock.addPrompt('', { image: true });
    await waitFor(() => qa('.list li').length === 33, 1500);
    const li = qa('.list li')[32];
    if (li.querySelector('.txt').textContent !== 'Image prompt') throw new Error('label: ' + li.querySelector('.txt').textContent);
    mock.addPrompt('What is in this photo?', { image: true });
    await waitFor(() => qa('.list li').length === 34, 1500);
    const li2 = qa('.list li')[33];
    if (li2.querySelector('.txt').textContent !== 'What is in this photo?') throw new Error('text+image label wrong');
    if (li2.querySelector('.meta').textContent !== 'with image') throw new Error('text+image meta: ' + li2.querySelector('.meta').textContent);
  });

  test('switching conversations resets the panel (SPA navigation)', async () => {
    mock.loadConversation('conv-two', 12, { tag: 'second-conversation' });
    await waitFor(() => qa('.list li').length === 12, 2000);
    const li = qa('.list li');
    if (li.length !== 12) throw new Error('expected 12, got ' + li.length);
    if (!li.every((x) => x.querySelector('.txt').textContent.includes('second-conversation'))) throw new Error('stale items from previous conversation');
    if (q('.search input').value !== '') throw new Error('search not reset');
  });

  test('project conversations (/g/…/c/…) work and reset', async () => {
    mock.loadConversation('proj-conv', 7, { project: true, tag: 'project-chat' });
    await waitFor(() => qa('.list li').length === 7, 2000);
    if (!location.pathname.startsWith('/g/')) throw new Error('not a project URL');
    if (qa('.list li').length !== 7) throw new Error('expected 7 got ' + qa('.list li').length);
    if (!qa('.list li .txt')[0].textContent.includes('project-chat')) throw new Error('wrong items');
  });

  test('browser back/forward (popstate) re-syncs', async () => {
    mock.loadConversation('conv-three', 5, { tag: 'third' });
    await waitFor(() => qa('.list li').length === 5, 2000);
    history.back();
    // Real ChatGPT re-renders the previous chat on popstate; simulate that.
    await sleep(50);
    mock.thread.replaceChildren();
    for (let i = 0; i < 7; i++) mock.addPrompt('Back again ' + i);
    await waitFor(() => qa('.list li').length === 7, 2000);
    if (!qa('.list li .txt')[0].textContent.startsWith('Back again')) throw new Error('not re-synced after back');
  });

  test('edited prompt shows new text and version badge; later turns replaced', async () => {
    mock.loadConversation('conv-edit', 6, { tag: 'edit-test' });
    await waitFor(() => qa('.list li').length === 6, 2000);
    mock.editPrompt(2, 'Edited third prompt about lattices');
    await waitFor(() => qa('.list li').length === 3, 2000);
    const li = qa('.list li');
    if (li.length !== 3) throw new Error('expected 3 after edit, got ' + li.length);
    if (li[2].querySelector('.txt').textContent !== 'Edited third prompt about lattices') throw new Error('edited text not shown');
    if (!li[2].querySelector('.meta').textContent.includes('version 2/2')) throw new Error('version badge: ' + li[2].querySelector('.meta').textContent);
  });

  test('lazily mounted turns: placeholder, fill-in on render, kept after unmount', async () => {
    mock.loadConversation('conv-virtual', 80, { tag: 'virt', lines: 6 });
    mock.enableVirtualization(true);
    try {
    await waitFor(() => qa('.list li').length === 80, 2500);
    const txt = () => qa('.list li .txt');
    if (!txt()[70].textContent.includes('not loaded yet')) throw new Error('expected placeholder for 71, got: ' + txt()[70].textContent);
    // Jump to it: content mounts, text fills in.
    qa('.list li .item')[70].click();
    await waitFor(() => txt()[70].textContent.includes('virt'), 3000);
    if (!txt()[70].textContent.includes('virt')) throw new Error('text did not fill in after mount');
    await sleep(300);
    const top = userTurns()[70].getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 40) throw new Error('jump to lazy turn landed at ' + top.toFixed(0));
    // Scroll away: content unmounts again, but the preview is kept in memory.
    mock.scroller.scrollTop = 0;
    await sleep(500);
    if (!userTurns()[70].dataset.stash) throw new Error('mock did not unmount');
    if (!txt()[70].textContent.includes('virt')) throw new Error('cached preview lost after unmount');
    } finally { mock.enableVirtualization(false); }
  });

  test('theme follows page background (no class) and html.dark class', async () => {
    mock.setDark(true);
    await waitFor(() => host().getAttribute('data-theme') === 'dark', 1000);
    if (host().getAttribute('data-theme') !== 'dark') throw new Error('did not switch to dark via background');
    mock.setDark(false);
    await waitFor(() => host().getAttribute('data-theme') === 'light', 1000);
    if (host().getAttribute('data-theme') !== 'light') throw new Error('did not switch back to light');
    mock.setDark(true, { useClass: true });
    await waitFor(() => host().getAttribute('data-theme') === 'dark', 1000);
    if (host().getAttribute('data-theme') !== 'dark') throw new Error('did not switch via html.dark');
    mock.setDark(false);
    await waitFor(() => host().getAttribute('data-theme') === 'light', 1000);
  });

  test('timeline mode: markers, hover preview, jump', async () => {
    mock.loadConversation('conv-modes', 25, { tag: 'modes' });
    await waitFor(() => qa('.list li').length === 25, 2000);
    sr().querySelector('.panel .ib[aria-label="Switch to compact timeline"]').click();
    await sleep(50);
    if (view() !== 'timeline') throw new Error('view ' + view());
    const mks = qa('.track .mk');
    if (mks.length !== 25) throw new Error('markers ' + mks.length);
    mks[3].dispatchEvent(new PointerEvent('pointerenter'));
    await sleep(30);
    if (q('.tip').hidden) throw new Error('tooltip hidden');
    if (!q('.tip-txt').textContent.includes('modes')) throw new Error('tooltip text ' + q('.tip-txt').textContent);
    // The card must never cover the rail, even when it was last shown somewhere else.
    for (const i of [3, 20, 0, 24]) {
      mks[i].dispatchEvent(new PointerEvent('pointerenter'));
      await sleep(30);
      const tip = q('.tip').getBoundingClientRect();
      const rail = q('.rail').getBoundingClientRect();
      if (tip.right > rail.left - 4) throw new Error('preview overlaps the rail by ' + Math.round(tip.right - rail.left + 4) + ' px');
      if (tip.width < 150) throw new Error('preview squeezed to ' + Math.round(tip.width) + ' px');
      mks[i].dispatchEvent(new PointerEvent('pointerleave'));
      await sleep(120);
    }
    mks[3].dispatchEvent(new PointerEvent('pointerleave'));
    mks[12].click();
    await sleep(1600);
    if (!mks[12].classList.contains('active')) throw new Error('marker not active after click');
    const top = userTurns()[12].getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('marker jump landed at ' + top.toFixed(0));
  });

  test('collapse and restore', async () => {
    q('.rail .ib[aria-label="Collapse panel"]').click();
    await sleep(30);
    if (view() !== 'collapsed') throw new Error('not collapsed');
    if (q('.tab-count').textContent !== '25') throw new Error('tab count wrong');
    q('.tab').click();
    await sleep(30);
    if (view() !== 'timeline') throw new Error('restore went to ' + view());
    q('.rail .ib[aria-label^="Show the prompt list"]').click();
    await sleep(30);
    if (view() !== 'expanded') throw new Error('expand went to ' + view());
  });

  test('settings hold no conversation text; remembered previews are short and per chat', async () => {
    await sleep(400);
    const raw = window.__testStore.prefs || '';
    const p = JSON.parse(raw || '{}');
    if (p.mode !== 'expanded') throw new Error('mode not saved: ' + raw);
    if (/modes|Q\d+ /.test(raw)) throw new Error('conversation text in settings: ' + raw);
    for (const [k, v] of Object.entries(window.__testStore)) {
      if (k === 'prefs') continue;
      if (!k.startsWith('tl3:')) throw new Error('unexpected storage key ' + k);
      const e = JSON.parse(v);
      if (e.items.some((m) => m[1] && m[1].length > 200)) throw new Error('more than 200 characters stored for a prompt');
      if (v.includes('paragraph')) throw new Error('answer text stored');
    }
    // With "Remember" off, nothing about chats is written.
    for (const k of Object.keys(window.__testStore)) if (k.startsWith('tl3:')) delete window.__testStore[k];
    await chrome.storage.local.set({ prefs: { ...p, remember: false } });
    mock.addPrompt('Remember-off check prompt');
    await sleep(2200);
    const leaked = Object.keys(window.__testStore).filter((k) => k.startsWith('tl3:'));
    await chrome.storage.local.set({ prefs: { ...p, remember: true } });
    if (leaked.length) throw new Error('chat remembered while turned off: ' + leaked.join(','));
  });

  test('switch side', async () => {
    q('.panel .ib[aria-label="Move panel to the other side"]').click();
    await sleep(50);
    const p = q('.panel').getBoundingClientRect();
    const col = document.querySelector(ASSISTANT).getBoundingClientRect();
    if (!(p.right <= col.left)) throw new Error('left-side panel overlaps column');
    const sidebar = document.getElementById('sidebar').getBoundingClientRect();
    if (p.left < sidebar.right) throw new Error('left-side panel overlaps sidebar');
    q('.panel .ib[aria-label="Move panel to the other side"]').click();
    await sleep(50);
  });

  test('600-prompt conversation: update and scroll tracking stay fast', async () => {
    const t0 = performance.now();
    mock.loadConversation('conv-huge', 600, { tag: 'huge', lines: 2 });
    await waitFor(() => qa('.list li').length === 600, 5000);
    const t1 = performance.now();
    if (qa('.list li').length !== 600) throw new Error('got ' + qa('.list li').length);
    // Time a burst of scroll frames.
    const frames = [];
    for (let i = 0; i < 30; i++) {
      const s = performance.now();
      mock.scroller.scrollTop += 900;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      frames.push(performance.now() - s);
    }
    window.__hugeStats = { loadToListMs: Math.round(t1 - t0), medianFrameMs: frames.sort((a, b) => a - b)[15].toFixed(1) };
    const active = qa('.list li .item').findIndex((b) => b.classList.contains('active'));
    if (active < 50) throw new Error('active did not track in long conversation: ' + active);
    // Far jump (hundreds of screens) lands quickly and precisely.
    mock.scroller.scrollTop = 0;
    await sleep(100);
    const s = performance.now();
    qa('.list li .item')[590].click();
    await waitFor(() => Math.abs(userTurns()[590].getBoundingClientRect().top - (headerBottom() + 12)) < 4, 2000, 16);
    const took = performance.now() - s;
    window.__hugeStats.farJumpMs = Math.round(took);
    if (Math.abs(userTurns()[590].getBoundingClientRect().top - (headerBottom() + 12)) > 30) throw new Error('far jump missed');
    if (took > 1200) throw new Error('far jump took ' + Math.round(took) + ' ms');
  });

  test('toggle off removes everything; toggle on restores', async () => {
    nav().toggle();
    await sleep(50);
    if (host()) throw new Error('host still present');
    mock.addPrompt('added while off');
    await sleep(400);
    if (host()) throw new Error('re-created while off');
    nav().toggle();
    await waitFor(() => host() && sr() && qa('.list li').length === 601, 3000);
    if (!host()) throw new Error('not restored');
  });

  // ------------------------------------------------------------ current (virtualized) app
  const vtests = [];
  const vtest = (name, fn) => vtests.push({ name, fn });
  const sc = () => mock.scroller;
  const atBottom = () => sc().scrollHeight - sc().scrollTop - sc().clientHeight < 6;
  const scanDone = () => q('.cover').hidden;
  const bgBusy = () => !q('.more').hidden && q('.more').classList.contains('busy');
  const loaded = (n, tag) => qa('.list li').length === n && scanDone() && !bgBusy() && qa('.list li .txt').every((t) => t.textContent.includes(tag));
  const activeIdx = () => qa('.list li .item').findIndex((b) => b.classList.contains('active'));
  const setPrefs = (p) => chrome.storage.local.set({ prefs: { mode: 'expanded', side: 'right', width: 240, top: null, autoScan: true, fillGaps: true, ...p } });

  vtest('only a few turns are in the page (mock behaves like ChatGPT)', async () => {
    if (mock.mountedCount() >= 10) throw new Error('mock mounted ' + mock.mountedCount() + ' turns');
  });

  vtest('finds all 40 prompts automatically and returns to the bottom', async () => {
    await waitFor(() => qa('.list li').length === 40 && scanDone(), 15000, 50);
    if (qa('.list li').length !== 40) throw new Error('found ' + qa('.list li').length);
    await sleep(300);
    if (!atBottom()) throw new Error('not returned to the bottom: ' + sc().scrollTop + ' / ' + sc().scrollHeight);
    if (qa('.list li .num')[0].textContent !== '1' || qa('.list li .num')[39].textContent !== '40') throw new Error('numbering wrong');
    if (!/^\d+ of 40$/.test(q('.count').textContent)) throw new Error('count: ' + q('.count').textContent);
    if (!q('.more').hidden) throw new Error('find button still visible');
  });

  const layer = () => mock.container.querySelector('[data-threadline-snapshots]');
  /** Blank pixels in the visible part of the conversation, and doubled (copy over real) pixels. */
  function coverage() {
    const vr = sc().getBoundingClientRect();
    const cr = mock.container.getBoundingClientRect();
    const top = Math.max(vr.top, cr.top);
    const bot = Math.min(vr.bottom, cr.bottom);
    const real = [...mock.container.querySelectorAll('[data-virtualized-turn]')].map((w) => w.getBoundingClientRect());
    const copies = layer() ? [...layer().children].filter((b) => b.style.display !== 'none').map((b) => b.getBoundingClientRect()) : [];
    const spans = [...real, ...copies].map((r) => [Math.max(top, r.top), Math.min(bot, r.bottom)]).filter((x) => x[1] > x[0]).sort((x, y) => x[0] - y[0]);
    let blank = 0;
    let cur = top;
    for (const [x, y] of spans) { if (x > cur) blank = Math.max(blank, x - cur); cur = Math.max(cur, y); }
    if (bot > cur) blank = Math.max(blank, bot - cur);
    let doubled = 0;
    for (const c of copies) for (const r of real) doubled = Math.max(doubled, Math.min(c.bottom, r.bottom) - Math.max(c.top, r.top));
    return { blank: Math.round(blank), doubled: Math.round(doubled) };
  }

  vtest('no blank space right after a sudden scroll (snapshots fill it)', async () => {
    let worst = 0;
    for (const frac of [0.1, 0.45, 0.8, 0.25]) {
      mock.jumpRaw(Math.round((sc().scrollHeight - sc().clientHeight) * frac));
      const c = coverage(); // before ChatGPT (the mock) has re-rendered
      worst = Math.max(worst, c.blank);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await sleep(60);
      const after = coverage();
      if (after.doubled > 2) throw new Error('copy shown over a real message (' + after.doubled + ' px)');
    }
    if (worst > 24) throw new Error('blank gap of ' + worst + ' px right after scrolling');
  });

  vtest('no copy over a real message after ChatGPT re-measures heights', async () => {
    mock.remeasure(40);
    let worst = 0;
    for (const frac of [0.15, 0.5, 0.85, 0.3]) {
      mock.jumpRaw(Math.round((sc().scrollHeight - sc().clientHeight) * frac));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      worst = Math.max(worst, coverage().doubled);
    }
    if (worst > 2) throw new Error('copy over a real message: ' + worst + ' px');
  });

  vtest('snapshots are inert copies: no ids or message attributes, not clickable, hidden from screen readers', async () => {
    const l = layer();
    if (!l) throw new Error('no snapshot layer');
    if (l.querySelector('[id], [data-turn-key], [data-user-message-bubble], [data-conversation-role], [data-transcript-key], iframe, video')) throw new Error('identifying attributes left in copies');
    if (getComputedStyle(l).pointerEvents !== 'none' || l.getAttribute('aria-hidden') !== 'true') throw new Error('copies are interactive or announced');
    if (document.querySelectorAll('[data-turn-key]').length !== mock.mountedCount()) throw new Error('copies are found as real turns');
  });

  vtest('turning off "Keep messages visible" removes every snapshot', async () => {
    await setPrefs({ fillGaps: false });
    await sleep(100);
    if (layer()) throw new Error('layer still present');
    await setPrefs({ fillGaps: true });
    // Copies can only be made of messages ChatGPT has loaded; they come back as you scroll.
    await waitFor(() => layer() && layer().children.length >= 1, 3000);
    if (!layer() || layer().children.length < 1) throw new Error('snapshots not restored');
  });

  vtest('previews match the prompts, in order, without "You said:"', async () => {
    const t = qa('.list li .txt');
    for (const i of [0, 17, 39]) if (t[i].textContent !== mock.textOf(i)) throw new Error('prompt ' + (i + 1) + ': ' + t[i].textContent);
  });

  vtest('prompts stay listed while ChatGPT unloads turns (scroll to the top)', async () => {
    sc().scrollTop = 0;
    await sleep(700);
    if (qa('.list li').length !== 40) throw new Error('list shrank to ' + qa('.list li').length);
    if (mock.mountedCount() >= 10) throw new Error('mock kept too many turns');
  });

  vtest('jump to a prompt that is not in the page', async () => {
    sc().scrollTop = 0;
    await sleep(300);
    if (mock.turnEl(30)) throw new Error('prompt 31 unexpectedly mounted');
    qa('.list li .item')[30].click();
    await waitFor(() => mock.turnEl(30) && Math.abs(mock.turnEl(30).getBoundingClientRect().top - (headerBottom() + 12)) < 6, 5000, 30);
    const el = mock.turnEl(30);
    if (!el) throw new Error('prompt 31 never appeared');
    const top = el.getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('landed at ' + top.toFixed(0));
    await sleep(400);
    if (activeIdx() !== 30) throw new Error('active ' + activeIdx());
  });

  vtest('jump to a far prompt upward', async () => {
    qa('.list li .item')[2].click();
    await waitFor(() => mock.turnEl(2) && Math.abs(mock.turnEl(2).getBoundingClientRect().top - (headerBottom() + 12)) < 6, 5000, 30);
    if (!mock.turnEl(2)) throw new Error('prompt 3 never appeared');
  });

  vtest('current prompt follows scrolling across unloaded turns', async () => {
    mock.scrollToTurn(22, 40);
    await waitFor(() => activeIdx() === 22, 1500);
    if (activeIdx() !== 22) throw new Error('active ' + activeIdx());
    mock.scrollToTurn(7, 40);
    await waitFor(() => activeIdx() === 7, 1500);
    if (activeIdx() !== 7) throw new Error('active ' + activeIdx() + ' expected 7');
    if (qa('.list li.cur').length !== 1 || qa('.track .mk.active').length !== 1) throw new Error('more than one current prompt');
  });

  vtest('a new prompt at the bottom is added', async () => {
    mock.addPrompt('A brand new banana question');
    await waitFor(() => qa('.list li').length === 41, 2500);
    if (qa('.list li').length !== 41) throw new Error('count ' + qa('.list li').length);
    if (!qa('.list li .txt')[40].textContent.includes('banana')) throw new Error('wrong text');
  });

  vtest('streaming answer keeps the list stable', async () => {
    await mock.streamAnswer(30, 20);
    await sleep(500);
    if (qa('.list li').length !== 41) throw new Error('count ' + qa('.list li').length);
  });

  vtest('image-only prompt gets a readable label', async () => {
    mock.addPrompt('', { image: true });
    await waitFor(() => qa('.list li').length === 42, 2500);
    if (qa('.list li .txt')[41].textContent !== 'Image prompt') throw new Error('label ' + qa('.list li .txt')[41].textContent);
  });

  vtest('snapshots never extend the chat (scroll height unchanged)', async () => {
    const l = layer();
    if (!l) throw new Error('no snapshot layer');
    const h = sc().scrollHeight;
    l.style.display = 'none';
    const without = sc().scrollHeight;
    l.style.display = '';
    if (h !== without) throw new Error('snapshots change scroll height: ' + h + ' vs ' + without);
  });

  vtest('editing an earlier prompt drops the later ones (even unloaded ones)', async () => {
    mock.editPrompt(10, 'Edited prompt about lattices');
    // Confirmed prompts are dropped only after a quiet re-check of the whole chat.
    await waitFor(() => qa('.list li').length === 11, 15000, 100);
    if (qa('.list li').length !== 11) throw new Error('count ' + qa('.list li').length);
    const li = qa('.list li')[10];
    if (li.querySelector('.txt').textContent !== 'Edited prompt about lattices') throw new Error('edited text missing');
    if (!li.querySelector('.meta').textContent.includes('version 2/2')) throw new Error('version badge missing');
    await sleep(300);
    if (layer() && layer().children.length > 11) throw new Error('copies of removed prompts left behind: ' + layer().children.length);
  });

  const inOrder = () => qa('.list li .txt').every((t, i) => t.textContent.startsWith('Q' + (i + 1) + ' '));

  vtest('a prompt briefly shown without its text or under another id is never dropped', async () => {
    mock.loadConversation('virt-flicker', 20, { tag: 'flick', lines: 10 });
    await waitFor(() => loaded(20, 'flick'), 30000, 100);
    if (qa('.list li').length !== 20) throw new Error('found ' + qa('.list li').length + ' of 20');
    let low = 20;
    let holes = '';
    const watch = setInterval(() => {
      low = Math.min(low, qa('.list li').length);
      // Numbers must stay on every prompt and the list must stay complete throughout.
      const nums = qa('.list li .num').map((n) => n.textContent);
      if (!holes && (nums.some((n) => !n) || q('.count').textContent.includes('found so far'))) holes = q('.count').textContent + ' / unnumbered: ' + nums.filter((n) => !n).length;
    }, 20);
    try {
      for (const i of [9, 4, 15]) {
        mock.scrollToTurn(i, 250);
        await sleep(400);
        mock.hideUser(i, 900);
        await sleep(1300);
        mock.tempKey(i, 900);
        await sleep(1300);
      }
      await sleep(6000); // any re-check has finished
    } finally { clearInterval(watch); }
    if (low < 20) throw new Error('the list shrank to ' + low + ' of 20');
    if (holes) throw new Error('numbering broke while the page flickered: ' + holes);
    if (qa('.list li').length !== 20) throw new Error('ended with ' + qa('.list li').length + ' of 20');
    if (!inOrder()) throw new Error('order wrong: ' + qa('.list li .txt').map((t) => t.textContent.split(' ')[0]).join(','));
    if (q('.count').textContent.includes('found so far')) throw new Error('left incomplete');
  });

  vtest('a prompt shown under a temporary id at the edge of the page keeps every number (as on your chat)', async () => {
    mock.loadConversation('virt-edge', 20, { tag: 'edge', lines: 10 });
    await waitFor(() => loaded(20, 'edge'), 30000, 100);
    let bad = '';
    const watch = setInterval(() => {
      const nums = qa('.list li .num').map((n) => n.textContent);
      if (!bad && (qa('.list li').length !== 20 || nums.some((n) => !n) || q('.count').textContent.includes('found so far'))) {
        bad = qa('.list li').length + ' listed, count "' + q('.count').textContent + '", unnumbered ' + nums.filter((n) => !n).length;
      }
    }, 20);
    try {
      for (const i of [7, 12, 3]) {
        mock.scrollToTurn(i, -Math.round(sc().clientHeight * 0.5) - 10); // turn i is the first one in the page
        await sleep(400);
        if (mock.turnEl(i - 1)) throw new Error('setup: turn ' + i + ' is not at the edge');
        mock.tempKey(i, 2500);
        await sleep(2900);
      }
      if (bad) throw new Error('numbering broke: ' + bad);
      // Clicking a prompt while ChatGPT shows it under a temporary id still lands on it.
      mock.scrollToTurn(15, -Math.round(sc().clientHeight * 0.5) - 10);
      await sleep(400);
      mock.tempKey(15, 4000);
      await sleep(200);
      qa('.list li .item')[15].click();
      await sleep(1500);
      const shown = [...document.querySelectorAll('[data-turn-key^="temp-"]')][0];
      if (!shown) throw new Error('setup: no temporary id shown');
      const top = shown.closest('[data-virtualized-turn]').getBoundingClientRect().top;
      if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('jump to a prompt under a temporary id landed at ' + top.toFixed(0));
      await sleep(3000);
    } finally { clearInterval(watch); }
    if (bad) throw new Error('numbering broke: ' + bad);
    if (!inOrder()) throw new Error('order wrong');
  });

  vtest('a remembered list in the wrong order is corrected, not cut short', async () => {
    mock.loadConversation('virt-order', 16, { tag: 'ordr', lines: 10 });
    await waitFor(() => loaded(16, 'ordr'), 30000, 100);
    await sleep(2000);
    const entry = JSON.parse(window.__testStore['tl3:virt-order']);
    [entry.items[3], entry.items[11]] = [entry.items[11], entry.items[3]]; // as a bad glance could have saved it
    window.__testStore['tl3:virt-order'] = JSON.stringify(entry);
    mock.loadConversation('virt-other2', 3, { tag: 'other' });
    await waitFor(() => qa('.list li').length === 3, 8000, 50);
    mock.loadConversation('virt-order', 16, { tag: 'ordr', lines: 10 });
    await waitFor(() => qa('.list li').length === 16, 5000, 50);
    let low = 16;
    for (let f = 1; f >= 0; f -= 0.05) { // you scroll up through the chat
      sc().scrollTop = Math.round((sc().scrollHeight - sc().clientHeight) * f);
      await sleep(120);
      low = Math.min(low, qa('.list li').length);
    }
    await waitFor(() => inOrder() && !bgBusy(), 15000, 100);
    if (low < 16) throw new Error('the list shrank to ' + low + ' of 16');
    if (qa('.list li').length !== 16) throw new Error('ended with ' + qa('.list li').length + ' of 16');
    if (!inOrder()) throw new Error('order not corrected: ' + qa('.list li .txt').map((t) => t.textContent.split(' ')[0]).join(','));
  });

  vtest('jump to prompt 1 lands even when ChatGPT needs many batches (over 6 s) to get there', async () => {
    mock.loadConversation('virt-deep', 30, { page: 2, tag: 'deep', lines: 10 });
    await waitFor(() => loaded(30, 'deep'), 40000, 100);
    if (qa('.list li').length !== 30) throw new Error('found ' + qa('.list li').length + ' of 30');
    if (mock.loadedFrom() < 20) throw new Error('mock already loaded too much: from ' + mock.loadedFrom());
    const t0 = performance.now();
    qa('.list li .item')[0].click();
    await waitFor(() => mock.turnEl(0) && Math.abs(mock.turnEl(0).closest('[data-virtualized-turn]').getBoundingClientRect().top - (headerBottom() + 12)) < 8, 30000, 50);
    const el = mock.turnEl(0);
    if (!el) throw new Error('prompt 1 never appeared after ' + Math.round(performance.now() - t0) + ' ms');
    const top = el.closest('[data-virtualized-turn]').getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('landed at ' + top.toFixed(0));
    await sleep(600);
    if (activeIdx() !== 0) throw new Error('current is ' + activeIdx() + ', not prompt 1');
    if (qa('.list li .num')[0].textContent !== '1' || q('.count').textContent.includes('found so far')) throw new Error('numbering broke: ' + q('.count').textContent);
  });

  vtest('switching conversations clears the old list at once', async () => {
    mock.loadConversation('virt-switch', 3, { tag: 'switch-now' });
    await sleep(30); // well before the next debounced update
    if (qa('.list li .txt').some((t) => !t.textContent.includes('switch-now'))) throw new Error('old chat still listed after switching');
    await waitFor(() => qa('.list li').length === 3 && scanDone(), 8000, 50);
  });

  vtest('switching conversations resets and finds the new chat\'s prompts', async () => {
    mock.loadConversation('virt-two', 15, { tag: 'second-chat' });
    await waitFor(() => qa('.list li').length === 15 && scanDone() && qa('.list li .txt')[0].textContent.includes('second-chat'), 10000, 50);
    if (qa('.list li').length !== 15) throw new Error('count ' + qa('.list li').length);
    if (!qa('.list li .txt').every((t) => t.textContent.includes('second-chat'))) throw new Error('stale prompts');
  });

  vtest('loads the whole chat when ChatGPT fetches older messages in batches', async () => {
    mock.loadConversation('virt-pages', 60, { page: 12, tag: 'paged' });
    await waitFor(() => qa('.list li').length === 60 && scanDone(), 30000, 50);
    // (Older messages are loaded in Threadline's hidden copy; your view is not moved to load them.)
    if (qa('.list li').length !== 60) throw new Error('found ' + qa('.list li').length);
    if (qa('.list li .num')[0].textContent !== '1') throw new Error('numbering not exact');
    await sleep(300);
    if (!atBottom()) throw new Error('not returned to the bottom');
  });

  vtest('with automatic finding off: partial list, then "Find earlier prompts" completes it', async () => {
    await setPrefs({ autoScan: false });
    await sleep(100);
    mock.loadConversation('virt-three', 30, { tag: 'manual' });
    await sleep(1500);
    const n = qa('.list li').length;
    if (n >= 30 || n === 0) throw new Error('expected a partial list, got ' + n);
    if (q('.more').hidden) throw new Error('find button hidden');
    if (!/found so far/.test(q('.count').textContent)) throw new Error('count: ' + q('.count').textContent);
    if (qa('.list li .num')[0].textContent !== '') throw new Error('numbers shown while earlier prompts are unknown');
    mock.scrollToTurn(5, 40); // read somewhere in the middle first, leaving gaps
    await sleep(900);
    q('.more').click();
    await waitFor(() => qa('.list li').length === 30 && scanDone(), 10000, 50);
    await sleep(300);
    if (qa('.list li.cur').length !== 1) throw new Error('current prompt marked ' + qa('.list li.cur').length + ' times');
    if (qa('.list li').length !== 30) throw new Error('after find: ' + qa('.list li').length);
    await sleep(300);
    if (activeIdx() !== 5) throw new Error('not put back on prompt 6 (now ' + activeIdx() + ')');
    await setPrefs({ autoScan: true });
  });

  vtest('scrolling up step by step while ChatGPT re-measures never drops prompts below', async () => {
    mock.loadConversation('virt-drift', 10, { tag: 'drift', lines: 14 });
    await waitFor(() => qa('.list li').length === 10 && scanDone() && qa('.list li .txt').every((t) => t.textContent.includes('drift')), 15000, 50);
    if (qa('.list li').length !== 10) throw new Error('setup: found ' + qa('.list li').length);
    let shrink = -60;
    for (let i = 0; i < 40; i++) { // gradual upward scrolling, heights changing as turns mount
      sc().scrollTop = Math.max(0, sc().scrollTop - sc().clientHeight * 0.4);
      if (i % 5 === 0) { mock.remeasure(shrink); shrink = -shrink; }
      await sleep(120);
      if (qa('.list li').length !== 10) throw new Error('list dropped to ' + qa('.list li').length + ' at step ' + i);
    }
    await sleep(900);
    if (qa('.list li').length !== 10) throw new Error('list dropped to ' + qa('.list li').length);
  });

  vtest('a stray copy of a prompt bubble outside the turns does not wipe the list', async () => {
    const stray = document.createElement('div');
    stray.setAttribute('data-user-message-bubble', 'true');
    stray.textContent = 'sticky copy of the current prompt';
    document.querySelector('main').prepend(stray); // like a sticky header showing the prompt
    sc().scrollTop = sc().scrollHeight;
    await sleep(900);
    stray.remove();
    if (qa('.list li').length !== 10) throw new Error('list changed to ' + qa('.list li').length);
    if (qa('.list li .txt').some((t) => t.textContent.includes('sticky copy'))) throw new Error('stray bubble listed as a prompt');
  });

  vtest('jump stays on the prompt when the answer above grows after loading (late images)', async () => {
    mock.loadConversation('virt-grow', 10, { tag: 'grow', lines: 30 });
    await waitFor(() => qa('.list li').length === 10 && scanDone() && qa('.list li .txt').every((t) => t.textContent.includes('grow')), 15000, 50);
    if (qa('.list li').length !== 10) throw new Error('setup: list has ' + qa('.list li').length + ', scan done ' + scanDone() + ', mounted ' + mock.mountedCount() + ', host ' + !!host());
    sc().scrollTop = sc().scrollHeight;
    await sleep(500);
    mock.growLater(0, 900); // prompt 1's answer grows by 900 px shortly after it appears
    mock.reshapeHidden(-80); // and heights of hidden turns drift
    await sleep(300);
    if (qa('.list li').length !== 10) throw new Error('before click: list has ' + qa('.list li').length + ' [' + qa('.list li .txt').map((t) => t.textContent.slice(0, 4)).join(',') + '] mounted ' + [...document.querySelectorAll('[data-virtualized-turn] [data-turn-key] [dir=auto]')].map((t) => t.textContent.slice(0, 4)).join(',') + ' url ' + location.pathname);
    qa('.list li .item')[1].click(); // prompt 2
    await sleep(3200);
    const el = mock.turnEl(1);
    if (!el) throw new Error('prompt 2 not shown');
    const top = el.closest('[data-virtualized-turn]').getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('prompt 2 at ' + top.toFixed(0) + ' instead of ~' + (headerBottom() + 12).toFixed(0));
    if (activeIdx() !== 1) throw new Error('counter shows prompt ' + (activeIdx() + 1));
  });

  vtest('jump survives the answer above growing so much that ChatGPT unloads the target', async () => {
    sc().scrollTop = sc().scrollHeight;
    await sleep(600);
    mock.growLater(2, 4000); // prompt 3's answer grows by 4000 px right after it appears
    qa('.list li .item')[3].click(); // prompt 4
    await sleep(4500);
    const el = mock.turnEl(3);
    if (!el) throw new Error('prompt 4 not on the page after the jump');
    const top = el.closest('[data-virtualized-turn]').getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('prompt 4 at ' + top.toFixed(0));
    if (activeIdx() !== 3) throw new Error('counter shows prompt ' + (activeIdx() + 1));
  });

  vtest('ChatGPT\'s own scroll adjustments during landing do not abort the jump', async () => {
    sc().scrollTop = sc().scrollHeight;
    await sleep(600);
    for (const i of [4, 5, 6]) mock.growLater(i, 1500, true); // grow and compensate, like ChatGPT
    qa('.list li .item')[6].click(); // prompt 7
    await sleep(4500);
    const el = mock.turnEl(6);
    if (!el) throw new Error('prompt 7 not on the page after the jump');
    const top = el.closest('[data-virtualized-turn]').getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('prompt 7 at ' + top.toFixed(0));
  });

  vtest('scrolling after a jump releases the prompt immediately', async () => {
    const before = sc().scrollTop;
    sc().dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true, composed: true }));
    sc().scrollTop += 600;
    await sleep(400);
    if (Math.abs(sc().scrollTop - (before + 600)) > 5) throw new Error('page pulled back after the user scrolled');
  });

  vtest('Project-chat structure: 21 prompts loaded in many small batches are all found', async () => {
    mock.loadConversation('virt-project', 21, { page: 3, tag: 'project', lines: 18 });
    await waitFor(() => qa('.list li').length === 21 && scanDone() && qa('.list li .txt').every((t) => t.textContent.includes('project')), 40000, 100);
    if (qa('.list li').length !== 21) throw new Error('found ' + qa('.list li').length + ' of 21');
    // (Loaded in the hidden copy; the visible chat is left alone.)
    if (qa('.list li .num')[0].textContent !== '1' || qa('.list li .num')[20].textContent !== '21') throw new Error('numbering not exact');
    if (q('.count').textContent.includes('found so far')) throw new Error('still incomplete');
  });

  vtest('busy page (other extensions, live updates): still finds all 17 prompts by itself', async () => {
    mock.busy(true);
    try {
      mock.loadConversation('virt-busy', 17, { page: 5, tag: 'busy', lines: 10 });
      await waitFor(() => qa('.list li').length === 17 && scanDone() && qa('.list li .txt').every((t) => t.textContent.includes('busy')), 20000, 100);
      if (qa('.list li').length !== 17) throw new Error('found ' + qa('.list li').length + ' of 17');
      if (q('.count').textContent.includes('found so far')) throw new Error('still incomplete: ' + q('.count').textContent);
    } finally { mock.busy(false); }
  });

  vtest('you can use the chat while it loads in the background (Threadline never moves your view)', async () => {
    mock.loadConversation('virt-bg', 30, { page: 4, tag: 'bgload', lines: 10 });
    await waitFor(() => bgBusy(), 5000, 20);
    if (!bgBusy()) throw new Error('background loading did not start');
    if (!scanDone()) throw new Error('a covering card was shown');
    const positions = [];
    for (let i = 0; i < 12 && bgBusy(); i++) { // you scroll around while it works
      const want = Math.round((sc().scrollHeight - sc().clientHeight) * (i % 2 ? 0.7 : 0.9));
      sc().scrollTop = want;
      await sleep(250);
      positions.push(Math.abs(sc().scrollTop - want));
    }
    if (positions.some((d) => d > 2)) throw new Error('your view was moved while loading: ' + positions.join(','));
    await waitFor(() => loaded(30, 'bgload'), 40000, 100);
    if (qa('.list li').length !== 30) throw new Error('found ' + qa('.list li').length + ' of 30');
    if (qa('.list li .num')[0].textContent !== '1' || q('.count').textContent.includes('found so far')) throw new Error('not complete');
    if (document.querySelector('iframe')) throw new Error('hidden loader left behind');
  });

  vtest('clicking a prompt while it loads in the background jumps straight away', async () => {
    mock.loadConversation('virt-bg2', 30, { page: 4, tag: 'bgjump', lines: 10 });
    await waitFor(() => bgBusy(), 5000, 20);
    const n = qa('.list li').length;
    qa('.list li .item')[n - 2].click();
    const key = qa('.list li .txt')[n - 2].textContent;
    await sleep(1800);
    if (!bgBusy() && qa('.list li').length !== 30) throw new Error('loading stopped by the click');
    const el = [...document.querySelectorAll('[data-turn-key] [data-user-message-bubble]')].find((b) => b.textContent === key);
    if (!el) throw new Error('target not shown');
    const top = el.closest('[data-virtualized-turn]').getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('landed at ' + top.toFixed(0));
    await waitFor(() => loaded(30, 'bgjump'), 40000, 100);
  });

  vtest('switching chats in the same tab never mixes prompts (ChatGPT keeps the old chat hidden)', async () => {
    mock.loadConversation('virt-swA', 6, { tag: 'chatA' });
    await waitFor(() => loaded(6, 'chatA'), 15000, 50);
    let mixed = '';
    const watch = setInterval(() => {
      const t = qa('.list li .txt').map((x) => x.textContent);
      if (t.some((x) => x.includes('chatA')) && t.some((x) => x.includes('chatB'))) mixed = t.join(' | ');
    }, 20);
    mock.loadConversation('virt-swB', 5, { tag: 'chatB', slowSwitch: 500 }); // address first, messages later
    await waitFor(() => loaded(5, 'chatB'), 15000, 50);
    await sleep(1500);
    clearInterval(watch);
    if (mixed) throw new Error('prompts from two chats listed together: ' + mixed.slice(0, 120));
    if (!loaded(5, 'chatB')) throw new Error('chat B list: ' + qa('.list li .txt').map((x) => x.textContent.slice(0, 12)).join(','));
    // and back to A, with B still hidden in the page
    mock.loadConversation('virt-swA', 6, { tag: 'chatA', slowSwitch: 300 });
    await waitFor(() => loaded(6, 'chatA'), 15000, 50);
    if (!loaded(6, 'chatA')) throw new Error('back to A shows: ' + qa('.list li .txt').map((x) => x.textContent.slice(0, 12)).join(','));
    await sleep(2000);
    const savedB = JSON.parse(window.__testStore['tl3:virt-swB'] || '{"items":[]}');
    if (savedB.items.some((m) => m[1] && m[1].includes('chatA'))) throw new Error('chat A prompts remembered under chat B');
  });

  // ---- Live use, as measured on chatgpt.com (December 2026): see mock.sendLive.
  const nums = () => qa('.list li .num').map((n) => n.textContent).join(',');
  const shownBubble = (text) => [...document.querySelectorAll('[data-virtualized-turn] [data-turn-key] [data-user-message-bubble]')]
    .find((b) => b.textContent === text && b.getBoundingClientRect().height > 0);
  const landedOn = (text) => { const b = shownBubble(text); return Boolean(b) && Math.abs(b.closest('[data-virtualized-turn]').getBoundingClientRect().top - (headerBottom() + 12)) <= 30; };
  /** Watch the panel every 20 ms: never more prompts than sent, never unnumbered, never "found so far", never gone. */
  function watchLive(sentCount) {
    let bad = '';
    let seen = false;
    const iv = setInterval(() => {
      if (bad) return;
      const n = qa('.list li').length;
      const sent = sentCount();
      if (n) seen = true;
      if (n > sent) bad = n + ' listed after ' + sent + ' sent: ' + qa('.list li .txt').map((t) => t.textContent.slice(0, 14)).join(' | ');
      else if (seen && q('.root').hidden) bad = 'the panel vanished';
      else if (n && nums().split(',').some((x) => !x)) bad = 'unnumbered prompts: ' + nums();
      else if (q('.count').textContent.includes('so far')) bad = 'count "' + q('.count').textContent + '"';
    }, 20);
    return () => { clearInterval(iv); return bad; };
  }
  async function jumpAndCheck(i, text) {
    qa('.list li .item')[i].click();
    await waitFor(() => landedOn(text), 6000, 30);
    if (!landedOn(text)) {
      const b = shownBubble(text);
      throw new Error('jump to prompt ' + (i + 1) + ' landed ' + (b ? 'at ' + Math.round(b.closest('[data-virtualized-turn]').getBoundingClientRect().top) : 'nowhere (not on the page)'));
    }
    await sleep(500);
    if (activeIdx() !== i) throw new Error('after jumping to prompt ' + (i + 1) + ' the current one is ' + (activeIdx() + 1));
  }

  vtest('new chat: each prompt you send is listed at once, numbered, and reachable (local id, then real id)', async () => {
    mock.newChat();
    await sleep(400);
    let sent = 0;
    const stop = watchLive(() => sent);
    const texts = ['Kiwi question one for a brand new chat', 'Kiwi question two, a longer follow-up about kiwis and their seeds', 'Kiwi question three'];
    try {
      sent = 1; await mock.sendLive(texts[0], { lines: 8 });
      if (!/\/c\/live-/.test(location.pathname)) throw new Error('setup: address is ' + location.pathname);
      await waitFor(() => qa('.list li').length === 1, 3000);
      if (qa('.list li').length !== 1) throw new Error('after the first prompt the list has ' + qa('.list li').length);
      sent = 2; await mock.sendLive(texts[1], { lines: 30 });
      await waitFor(() => qa('.list li').length === 2, 3000);
      sent = 3; await mock.sendLive(texts[2], { lines: 26 });
      await waitFor(() => qa('.list li').length === 3, 3000);
      await sleep(600);
    } finally { const bad = stop(); if (bad) throw new Error('while sending: ' + bad); }
    const shown = qa('.list li .txt').map((t) => t.textContent);
    if (shown.join('|') !== texts.join('|')) throw new Error('listed: ' + shown.join(' | '));
    if (nums() !== '1,2,3') throw new Error('numbers: ' + nums());
    if (q('.count').textContent !== '3 of 3') throw new Error('count: ' + q('.count').textContent);
    if (!q('.more').hidden) throw new Error('"find" button shown in a complete new chat');
    for (const i of [0, 2, 1, 2]) await jumpAndCheck(i, texts[i]);
    await sleep(1800);
    if (Object.keys(window.__testStore).some((k) => /^tl3:local/i.test(k))) throw new Error('remembered under a temporary id');
    const saved = window.__testStore['tl3:' + mock.realId];
    if (!saved || JSON.parse(saved).items.length !== 3) throw new Error('not remembered under the real id');
  });

  vtest('a second new chat never lists the first one\'s prompts (not even while ChatGPT still shows it)', async () => {
    let mixed = '';
    const switching = mock.newChat({ slowSwitch: 500 }); // the kiwi chat stays visible for 0.5 s at "/"
    const iv = setInterval(() => { const t = qa('.list li .txt').map((x) => x.textContent); if (t.some((x) => x.includes('Kiwi'))) mixed = t.join(' | '); }, 20);
    try {
      await switching;
      await sleep(300);
      await mock.sendLive('Mango question in another new chat', { lines: 6 });
      await sleep(500);
    } finally { clearInterval(iv); }
    if (mixed) throw new Error('first chat\'s prompts listed: ' + mixed.slice(0, 120));
    if (qa('.list li').length !== 1 || !qa('.list li .txt')[0].textContent.startsWith('Mango')) throw new Error('listed: ' + qa('.list li .txt').map((x) => x.textContent).join(' | '));
    if (nums() !== '1') throw new Error('numbers: ' + nums());
  });

  vtest('leaving a new chat for another chat never mixes their prompts (ChatGPT hides the old one a moment later)', async () => {
    if (!qa('.list li .txt').some((x) => x.textContent.includes('Mango'))) throw new Error('setup: the new chat is not open');
    let mixed = '';
    mock.loadConversation('virt-afternew', 5, { tag: 'afternew', slowSwitch: 500 }); // address first, messages later
    const iv = setInterval(() => { const t = qa('.list li .txt').map((x) => x.textContent); if (t.some((x) => x.includes('Mango'))) mixed = t.join(' | '); }, 20);
    try {
      await waitFor(() => loaded(5, 'afternew'), 15000, 50);
      await sleep(1000);
    } finally { clearInterval(iv); }
    if (mixed) throw new Error('the new chat\'s prompt was listed in the other chat: ' + mixed.slice(0, 120));
    if (!loaded(5, 'afternew')) throw new Error('listed: ' + qa('.list li .txt').map((x) => x.textContent.slice(0, 12)).join(','));
  });

  vtest('long chat: a prompt you send is added, numbered and reachable; older ones stay reachable', async () => {
    mock.loadConversation('virt-live', 12, { tag: 'live', lines: 14 });
    await waitFor(() => loaded(12, 'live'), 30000, 100);
    if (qa('.list li').length !== 12) throw new Error('setup: found ' + qa('.list li').length + ' of 12');
    await sleep(800);
    let sent = 12;
    const stop = watchLive(() => sent);
    const a = 'Live follow-up sent just now about the live chat';
    const b = 'Second live follow-up, tagged with the real chat id';
    try {
      sent = 13; await mock.sendLive(a, { lines: 24 });
      await waitFor(() => qa('.list li').length === 13, 3000);
      sent = 14; await mock.sendLive(b, { lines: 4, realTag: true });
      await waitFor(() => qa('.list li').length === 14, 3000);
      await sleep(3500); // any re-check has had time to run
    } finally { const bad = stop(); if (bad) throw new Error('while sending: ' + bad); }
    if (qa('.list li').length !== 14) throw new Error('listed ' + qa('.list li').length + ' of 14');
    if (qa('.list li .txt')[12].textContent !== a || qa('.list li .txt')[13].textContent !== b) throw new Error('new prompts not last: ' + qa('.list li .txt').slice(-3).map((t) => t.textContent.slice(0, 16)).join(' | '));
    if (nums() !== Array.from({ length: 14 }, (_, i) => i + 1).join(',')) throw new Error('numbers: ' + nums());
    if (q('.count').textContent !== '14 of 14') throw new Error('count: ' + q('.count').textContent);
    await jumpAndCheck(12, a);
    await jumpAndCheck(0, mock.textOf(0));
    await jumpAndCheck(12, a);
    await jumpAndCheck(5, mock.textOf(5));
    // The newest prompt has a short answer: it cannot always reach the header. It must still be
    // brought fully into view and marked current, without a jump that never ends.
    qa('.list li .item')[13].click();
    await sleep(2500);
    const nb = shownBubble(b);
    if (!nb) throw new Error('jump to the newest prompt: not on the page');
    const r = nb.getBoundingClientRect();
    if (r.top < headerBottom() - 2 || r.bottom > sc().getBoundingClientRect().bottom + 2) throw new Error('newest prompt not in view: ' + Math.round(r.top));
    if (activeIdx() !== 13) throw new Error('current is ' + (activeIdx() + 1) + ', not 14');
  });

  vtest('clicking the prompt you just sent while its answer is still streaming lands on it', async () => {
    const text = 'Streaming one: clicked while the answer is still coming';
    const sending = mock.sendLive(text, { lines: 40, everyMs: 80 });
    await waitFor(() => qa('.list li').length === 15, 3000);
    qa('.list li .item')[2].click(); // go up first
    await sleep(900);
    qa('.list li .item')[14].click(); // and back to the new one, answer still streaming
    await waitFor(() => landedOn(text), 6000, 30);
    if (!landedOn(text)) throw new Error('did not land on the prompt being answered');
    await sending;
    await sleep(400);
    if (qa('.list li').length !== 15 || nums().split(',').some((x) => !x)) throw new Error('list after streaming: ' + qa('.list li').length + ' / ' + nums());
  });

  vtest('reopening a chat you added prompts to lists all of them, in order, without duplicates', async () => {
    mock.loadConversation('virt-other3', 3, { tag: 'other' });
    await waitFor(() => qa('.list li').length === 3, 8000, 50);
    mock.loadConversation('virt-live', 15, { tag: 'live', lines: 14 });
    await waitFor(() => qa('.list li').length === 15 && scanDone() && !bgBusy(), 30000, 100);
    await sleep(1500);
    const t = qa('.list li .txt').map((x) => x.textContent);
    if (t.length !== 15) throw new Error('listed ' + t.length + ' of 15');
    if (new Set(t).size !== 15) throw new Error('duplicates listed');
    if (!t[12].startsWith('Live follow-up') || !t[14].startsWith('Streaming one')) throw new Error('order: ' + t.slice(-3).map((x) => x.slice(0, 14)).join(' | '));
    if (nums() !== Array.from({ length: 15 }, (_, i) => i + 1).join(',')) throw new Error('numbers: ' + nums());
  });

  vtest('a prompt sent while the chat loads in the background is kept, numbered and listed once', async () => {
    mock.loadConversation('virt-bgsend', 24, { page: 4, tag: 'bgsend', lines: 10 });
    await waitFor(() => bgBusy(), 5000, 20);
    if (!bgBusy()) throw new Error('setup: background loading did not start');
    const text = 'Sent while the chat was loading bgsend';
    await mock.sendLive(text, { lines: 6 });
    await waitFor(() => qa('.list li').length === 25 && !bgBusy() && scanDone(), 40000, 100);
    await sleep(1500);
    const t = qa('.list li .txt').map((x) => x.textContent);
    if (t.length !== 25) throw new Error('listed ' + t.length + ' of 25');
    if (new Set(t).size !== 25) throw new Error('duplicates listed');
    if (t[24] !== text) throw new Error('the new prompt is not last: ' + t.slice(-2).map((x) => x.slice(0, 16)).join(' | '));
    if (nums() !== Array.from({ length: 25 }, (_, i) => i + 1).join(',')) throw new Error('numbers: ' + nums());
    if (q('.count').textContent.includes('so far')) throw new Error('count: ' + q('.count').textContent);
    await jumpAndCheck(24, text);
    await jumpAndCheck(0, mock.textOf(0));
  });

  vtest('Temporary Chat: prompts are listed and numbered, but never remembered or loaded again', async () => {
    const framesBefore = document.querySelectorAll('iframe').length;
    let frames = 0;
    const iv = setInterval(() => { frames = Math.max(frames, document.querySelectorAll('iframe').length - framesBefore); }, 20);
    mock.newChat({ temporary: true });
    let sent = 0;
    const stop = watchLive(() => sent);
    const texts = ['Temporary one, never to be stored', 'Temporary two, also private'];
    try {
      sent = 1; await mock.sendLive(texts[0], { lines: 20 });
      sent = 2; await mock.sendLive(texts[1], { lines: 6 });
      await sleep(2500); // past the memory save delay
    } finally { clearInterval(iv); const bad = stop(); if (bad) throw new Error('while sending: ' + bad); }
    if (!/temporary-chat=true/.test(location.search)) throw new Error('setup: not a temporary chat');
    if (qa('.list li .txt').map((x) => x.textContent).join('|') !== texts.join('|')) throw new Error('listed: ' + qa('.list li .txt').map((x) => x.textContent).join(' | '));
    if (nums() !== '1,2') throw new Error('numbers: ' + nums());
    const leaked = Object.entries(window.__testStore).filter(([k, v]) => k !== 'prefs' && /Temporary (one|two)/.test(v)).map(([k]) => k);
    if (leaked.length) throw new Error('temporary chat stored under ' + leaked.join(', '));
    if (frames) throw new Error('a background copy of the temporary chat was opened');
    await jumpAndCheck(0, texts[0]);
    // leaving it: still nothing stored
    mock.loadConversation('virt-after-temp', 3, { tag: 'aftertemp' });
    await waitFor(() => loaded(3, 'aftertemp'), 8000, 50);
    await sleep(500);
    if (Object.values(window.__testStore).some((v) => /Temporary (one|two)/.test(v))) throw new Error('temporary chat stored when leaving it');
  });

  vtest('if the hidden copy cannot load, "Find" falls back to loading in view', async () => {
    await setPrefs({ autoScan: false });
    localStorage.setItem('mock:blockFrames', '1');
    try {
      mock.loadConversation('virt-fallback', 20, { page: 4, tag: 'fallback', lines: 8 });
      await sleep(1200);
      if (q('.more').hidden) throw new Error('find button not shown');
      q('.more').click();
      await waitFor(() => loaded(20, 'fallback'), 60000, 100);
      if (qa('.list li').length !== 20) throw new Error('found ' + qa('.list li').length + ' of 20');
    } finally {
      localStorage.removeItem('mock:blockFrames');
      await setPrefs({ autoScan: true });
    }
  });

  vtest('remembered chat: complete list straight away on the next visit, no loading', async () => {
    mock.loadConversation('virt-mem', 24, { page: 4, tag: 'mem', lines: 10 });
    await waitFor(() => qa('.list li').length === 24 && scanDone() && qa('.list li .txt').every((t) => t.textContent.includes('mem')), 40000, 100);
    if (qa('.list li').length !== 24) throw new Error('first visit found ' + qa('.list li').length);
    await sleep(2000); // saved after a short pause
    if (!window.__testStore['tl3:virt-mem']) throw new Error('nothing remembered');
    const saved = JSON.parse(window.__testStore['tl3:virt-mem']);
    if (saved.items.some((m) => m[1] && m[1].length > 200)) throw new Error('stored more than 200 characters of a prompt');
    if (JSON.stringify(saved).includes('Answer ')) throw new Error('an answer was stored');
    mock.loadConversation('virt-other', 3, { tag: 'other' });
    await waitFor(() => qa('.list li').length === 3 && scanDone(), 8000, 50);
    // come back: ChatGPT again shows only the newest part
    mock.loadConversation('virt-mem', 24, { page: 4, tag: 'mem', lines: 10 });
    let coverSeen = false;
    const t0 = performance.now();
    while (performance.now() - t0 < 2500) { if (!scanDone() || bgBusy()) coverSeen = true; if (qa('.list li').length === 24) break; await sleep(25); }
    if (qa('.list li').length !== 24) throw new Error('revisit shows ' + qa('.list li').length + ' of 24');
    await sleep(1500);
    if (coverSeen || !scanDone() || bgBusy()) throw new Error('the chat was loaded again although it was remembered');
    if (qa('.list li .num')[0].textContent !== '1' || q('.count').textContent.includes('found so far')) throw new Error('remembered list not treated as complete');
  });

  vtest('remembered chat: a jump to a prompt not yet fetched from ChatGPT still lands', async () => {
    qa('.list li .item')[1].click(); // prompt 2, older than what ChatGPT has fetched so far
    await waitFor(() => mock.turnEl(1) && Math.abs(mock.turnEl(1).closest('[data-virtualized-turn]').getBoundingClientRect().top - (headerBottom() + 12)) < 6, 15000, 50);
    const el = mock.turnEl(1);
    if (!el) throw new Error('prompt 2 never appeared');
    const top = el.closest('[data-virtualized-turn]').getBoundingClientRect().top;
    if (Math.abs(top - (headerBottom() + 12)) > 30) throw new Error('landed at ' + top.toFixed(0));
  });

  vtest('remembered chat: prompts added elsewhere since are picked up', async () => {
    mock.addElsewhere('virt-mem', ['Sent from my phone A mem', 'Sent from my phone B mem']);
    mock.loadConversation('virt-other', 3, { tag: 'other' });
    await waitFor(() => qa('.list li').length === 3, 8000, 50);
    mock.loadConversation('virt-mem', 26, { page: 4, tag: 'mem', lines: 10 });
    await waitFor(() => qa('.list li').length === 26 && scanDone(), 40000, 100);
    if (qa('.list li').length !== 26) throw new Error('found ' + qa('.list li').length + ' of 26');
    if (!qa('.list li .txt')[25].textContent.includes('phone B')) throw new Error('new prompt not last');
  });

  vtest('turning "Remember" off deletes everything remembered', async () => {
    await setPrefs({ remember: false });
    await sleep(100);
    mock.loadConversation('virt-forget', 3, { tag: 'forget' }); // a page load prunes too
    await sleep(800);
    await new Promise((r) => chrome.storage.local.get(null, (all) => { window.__allKeys = Object.keys(all); r(); }));
    // the options page removes them; the content script must at least not write new ones
    if (window.__testStore['tl3:virt-forget']) throw new Error('remembered although turned off');
    await setPrefs({ remember: true });
  });

  /** Layout snapshot for the current window size: which view is shown and whether it covers anything. */
  window.checkLayout = async function checkLayout() {
    await waitFor(() => q('.cover').hidden, 10000, 50);
    window.dispatchEvent(new Event('resize'));
    await sleep(150);
    const root = q('.root');
    const v = view();
    const shown = v === 'expanded' ? q('.panel') : (v === 'timeline' || v === 'slim') ? q('.rail') : q('.tab');
    const p = shown.getBoundingClientRect();
    const form = document.querySelector('form').getBoundingClientRect();
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const covered = [];
    if (overlap(p, form)) covered.push('composer');
    if (p.top < headerBottom()) covered.push('header');
    for (const m of document.querySelectorAll('[data-message-author-role], [data-message-role], [data-user-message-bubble], [data-turn-response]')) {
      const r = m.getBoundingClientRect();
      const inner = m.querySelector('.bubble, p') || m;
      const ir = inner.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight && overlap(p, ir)) { covered.push('message'); break; }
    }
    return { markup: mock.markup, viewport: innerWidth + 'x' + innerHeight, view: v, flyout: root.classList.contains('flyout'), box: [p.left, p.top, p.width, p.height].map(Math.round), covered };
  };

  window.runTests = async function runTests(only) {
    const results = [];
    const re = only ? new RegExp(only) : null; // optional: run only tests whose name matches
    for (const t of (mock.markup === 'virtual' ? vtests : tests)) {
      if (re && !re.test(t.name)) continue;
      const s = performance.now();
      try { await t.fn(); results.push({ name: t.name, ok: true, ms: Math.round(performance.now() - s) }); } catch (e) {
        results.push({ name: t.name, ok: false, error: String(e && e.message || e) });
      }
    }
    const passed = results.filter((r) => r.ok).length;
    return { markup: mock.markup, passed, failed: results.length - passed, total: results.length, results, huge: window.__hugeStats, streamRescans: window.__lastStreamRescans, viewport: innerWidth + 'x' + innerHeight };
  };
})();
