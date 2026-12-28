// Runs the mock-page test suite in a headless Chromium browser (Brave or Chrome) via the
// DevTools protocol, using only Node's built-ins. Usage:
//   node tools/serve.js &            # serves the repo on http://127.0.0.1:8765
//   node tools/run-tests-headless.mjs ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const browser = process.argv[2] || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const port = 9334;
const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pn-test-'));
const proc = spawn(browser, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--disable-sync', `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let targets;
  for (let i = 0; i < 30 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { await sleep(300); } }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value || a.description).join(' '));
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 300000 });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluation failed');
    return r.result.result.value;
  };
  const setSize = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const load = async (markup = 'app') => {
    await send('Page.navigate', { url: 'http://127.0.0.1:8765/tests/mock-chatgpt.html' + (markup === 'mweb' ? '?markup=mweb' : markup === 'virtual' ? '?markup=virtual' : '') });
    await sleep(1200);
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });

  const report = { browser: (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).Browser };

  // 1) Full functional suite at a wide desktop size, once per ChatGPT markup.
  report.suites = {};
  for (const markup of ['app', 'mweb', 'virtual']) {
    await setSize(1600, 900);
    await load(markup);
    report.suites[markup] = await evaluate('runTests()');
  }

  // 2) Layout at several window sizes, light and dark.
  report.layout = [];
  for (const markup of ['app', 'mweb', 'virtual']) {
    for (const [w, h] of [[1920, 1080], [1600, 900], [1470, 956], [1280, 800], [1024, 768], [760, 800], [420, 800]]) {
      await setSize(w, h);
      await load(markup);
      report.layout.push(await evaluate('checkLayout()'));
    }
  }
  await setSize(1600, 900);
  await load();
  await evaluate('mock.setDark(true)');
  await sleep(200);
  report.darkTheme = await evaluate("document.querySelector('threadline-root').getAttribute('data-theme')");
  report.pageErrors = errors;

  console.log(JSON.stringify(report, null, 2));
  ws.close();
} finally {
  proc.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
