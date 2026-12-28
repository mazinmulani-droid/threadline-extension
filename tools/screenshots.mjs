// Captures the navigator's states from the mock page in headless Chromium for design review.
// Usage: node tools/serve.js & node tools/screenshots.mjs <outDir> [browserPath]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = process.argv[2] || 'screenshots';
const browser = process.argv[3] || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
mkdirSync(out, { recursive: true });
const port = 9335;
const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pn-shot-'));
const proc = spawn(browser, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars',
  `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let targets;
  for (let i = 0; i < 30 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { await sleep(300); } }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(expression + ' → ' + JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  await send('Page.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const size = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false });
  const load = async (url = 'http://127.0.0.1:8765/tests/mock-chatgpt.html') => { await send('Page.navigate', { url }); await sleep(1000); };
  const shot = async (name, clip) => {
    await sleep(350);
    const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    writeFileSync(join(out, name + '.png'), Buffer.from(r.result.data, 'base64'));
  };
  const S = "document.querySelector('threadline-root').shadowRoot";
  const box = async (sel) => ev(`(() => { const r = ${S}.querySelector('${sel}').getBoundingClientRect(); return { x: Math.max(0, r.left - 24), y: Math.max(0, r.top - 24), width: r.width + 48, height: r.height + 48 }; })()`);

  // 1. Light, expanded, after a jump, with edited + image prompts.
  await size(1600, 900); await load();
  await ev(`mock.editPrompt(27, 'Can you rewrite the intro paragraph so it is shorter and friendlier?'); mock.addPrompt('What is in this photo?', { image: true }); mock.addPrompt('', { image: true }); new Promise(r => setTimeout(r, 400))`);
  await ev(`${S}.querySelectorAll('.list .item')[8].click(); new Promise(r => setTimeout(r, 1700))`);
  await shot('01-light-expanded-full');
  await shot('02-light-expanded-panel', await box('.panel'));
  // 2. Dark, scrolled to the end.
  await ev(`mock.setDark(true); mock.scroller.scrollTop = mock.scroller.scrollHeight; new Promise(r => setTimeout(r, 500))`);
  await shot('03-dark-expanded-panel', await box('.panel'));
  // 3. Search with matches, then empty.
  await ev(`(() => { const i = ${S}.querySelector('.search input'); i.focus(); i.value = 'lattice'; i.dispatchEvent(new Event('input')); })()`);
  await shot('04-dark-search', await box('.panel'));
  await ev(`(() => { const i = ${S}.querySelector('.search input'); i.value = 'banana'; i.dispatchEvent(new Event('input')); })()`);
  await shot('05-dark-search-empty', await box('.panel'));
  // 4. Compact rail with hover preview (light), at a MacBook Air size.
  await size(1470, 956); await load();
  await ev(`mock.scroller.scrollTop = 4200; new Promise(r => setTimeout(r, 400))`);
  await ev(`${S}.querySelectorAll('.track .mk')[20].dispatchEvent(new PointerEvent('pointerenter')); new Promise(r => setTimeout(r, 200))`);
  const railBox = await box('.rail');
  await shot('06-light-rail-tooltip', { x: railBox.x - 330, y: railBox.y, width: railBox.width + 330, height: railBox.height });
  await shot('07-light-rail-full');
  // 5. Overlay list from the rail (dark).
  await ev(`mock.setDark(true); ${S}.querySelectorAll('.track .mk')[20].dispatchEvent(new PointerEvent('pointerleave')); ${S}.querySelector('.rail .ib').click(); new Promise(r => setTimeout(r, 400))`);
  await shot('08-dark-overlay-full');
  // 6. Slim strip, resting and hovered.
  await size(1024, 768); await load();
  await ev(`mock.scroller.scrollTop = 3000; new Promise(r => setTimeout(r, 400))`);
  await shot('09-light-slim-full');
  // 7. Collapsed pill.
  await size(1600, 900); await load();
  await ev(`${S}.querySelector('.panel .ib[aria-label="Collapse panel"]').click(); new Promise(r => setTimeout(r, 300))`);
  await shot('10-light-pill', await box('.tab'));
  await ev(`mock.setDark(true); new Promise(r => setTimeout(r, 300))`);
  await shot('11-dark-pill', await box('.tab'));
  // 8. Loading the whole chat in the background: the sweeping line and the progress row.
  await ev(`${S}.querySelector('.tab').click(); new Promise(r => setTimeout(r, 200))`);
  await load('http://127.0.0.1:8765/c/virt-shot?markup=virtual');
  await ev(`mock.setDark(false); mock.loadConversation('virt-shot', 30, { page: 3, lines: 10 }); new Promise(r => setTimeout(r, 1600))`);
  await shot('12-light-loading', await box('.panel'));
  ws.close();
} finally { proc.kill(); await sleep(400); rmSync(profile, { recursive: true, force: true }); }
console.log('done');
