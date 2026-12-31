'use strict';
// UI 캡처 도구 (개발 전용, 의존성 없음): 설치된 Edge/Chrome을 headless로 띄워 CDP로 조작하고 전체 페이지 PNG를 저장한다.
// 대상은 scripts/ui-dev-server.js(합성 데이터)여야 한다. 실제 신청서·과제는 쓰지 않는다.
//
//   node scripts/ui-shots.js --url http://127.0.0.1:4310 --out docs/ui-redesign/after [--widths 360,768,1440] [--only search-results]
//
// 시나리오는 안정적인 id만 쓴다(재설계 전후 공통): #searchQuery #searchBtn #searchResult #evalContent #evalBtn
// #evalResult #reviewContent #reviewBtn #reviewResult #evalExample #reviewExample
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg('url', 'http://127.0.0.1:4310');
const OUT = path.resolve(arg('out', 'docs/ui-redesign/shots'));
const WIDTHS = arg('widths', '360,768,1440').split(',').map(Number);
const ONLY = arg('only', '');
const PORT = Number(arg('cdp-port', '9333'));
const QUERY = arg('query', '');   // e.g. ?layout=b

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// page-side helpers, injected before each scenario
const HELPERS = `
window.__ui = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  async until(fn, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await this.sleep(100); } throw new Error('timeout waiting'); },
  idle() {
    const l = document.getElementById('loading');
    const overlayOff = !l || l.classList.contains('hidden') || getComputedStyle(l).display === 'none';
    return overlayOff && !document.querySelector('[aria-busy="true"]');
  },
  filled(id) { const el = document.getElementById(id); return !!el && el.children.length > 0 && this.idle(); },
  set(id, v) { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); },
  click(sel) { document.querySelector(sel).click(); },
};`;

const SCENARIOS = [
  { name: 'home', steps: [] },
  { name: 'home-upcoming', steps: ['await __ui.until(() => __ui.idle())', "__ui.click('#annTabUpcoming')"] },
  { name: 'search-results', steps: [`__ui.set('searchQuery','딥러닝 신약')`, `__ui.click('#searchBtn')`, `await __ui.until(() => __ui.filled('searchResult'))`, `window.scrollTo(0,0)`] },
  { name: 'search-empty', steps: [`__ui.set('searchQuery','결과없음 테스트')`, `__ui.click('#searchBtn')`, `await __ui.until(() => __ui.filled('searchResult'))`, `window.scrollTo(0,0)`] },
  { name: 'search-error', steps: [`__ui.set('searchQuery','오류 테스트')`, `__ui.click('#searchBtn')`, `await __ui.until(() => __ui.filled('searchResult'))`, `window.scrollTo(0,0)`] },
  { name: 'evaluate-result', path: '/proposal.html#evaluate', steps: [`__ui.click('#evalExample')`, `__ui.click('#evalBtn')`, `await __ui.until(() => __ui.filled('evalResult'))`, `window.scrollTo(0,0)`] },
  { name: 'evaluate-error', path: '/proposal.html#evaluate', steps: [`__ui.set('evalContent','#오류 합성 입력: 운영자 AI 서버가 꺼진 상황을 확인한다.')`, `__ui.click('#evalBtn')`, `await __ui.until(() => __ui.filled('evalResult'))`, `window.scrollTo(0,0)`] },
  { name: 'search-slow', steps: [`__ui.set('searchQuery','지연 테스트')`, `__ui.click('#searchBtn')`, `await __ui.sleep(5600)`, `window.scrollTo(0,0)`] },
  { name: 'send-to-evaluate', steps: [`__ui.set('searchQuery','딥러닝 신약')`, `__ui.click('#searchBtn')`, `await __ui.until(() => __ui.filled('searchResult'))`, `setTimeout(() => document.querySelectorAll('.eval-from-search')[1].click(), 600)`], leaves: true },
  { name: 'evaluate-wait', path: '/proposal.html#evaluate', steps: [`__ui.set('evalContent','#지연 합성 입력: 응답 대기 화면 확인')`, `__ui.click('#evalBtn')`, `await __ui.sleep(2300)`, `window.scrollTo(0,0)`] },
  { name: 'review-result', path: '/proposal.html#review', steps: [`__ui.click('#reviewExample')`, `__ui.click('#reviewBtn')`, `await __ui.until(() => __ui.filled('reviewResult'))`, `window.scrollTo(0,0)`] },
];

async function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else if (msg.method) listeners.forEach((l) => l(msg));
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  const once = (method, ms = 20000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${method} not received in ${ms}ms`)), ms);
    const l = (m) => { if (m.method === method) { clearTimeout(t); listeners.splice(listeners.indexOf(l), 1); resolve(m.params); } };
    listeners.push(l);
  });
  return { send, once, close: () => ws.close() };
}

async function main() {
  const exe = BROWSERS.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('Edge/Chrome not found');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-shots-'));
  const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' });
  try {
    let ver = null;
    for (let i = 0; i < 50 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch { await sleep(200); } }
    if (!ver) throw new Error('browser did not start');
    const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
    const cdp = await cdpConnect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    fs.mkdirSync(OUT, { recursive: true });
    const written = [];
    for (const w of WIDTHS) {
      for (const sc of SCENARIOS) {
        if (ONLY && !ONLY.split(',').includes(sc.name)) continue;
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 768 });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        // 직전과 #만 다른 주소는 다시 불러오지 않으므로 빈 페이지를 거친다
        const blank = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url: 'about:blank' });
        await blank;
        const loaded = cdp.once('Page.loadEventFired');
        await cdp.send('Page.navigate', { url: BASE + (sc.path || '/').replace(/(?=#|$)/, QUERY) });
        await loaded;
        await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true });
        const body = `(async () => { ${HELPERS}\n${sc.steps.join(';\n')};\n await __ui.sleep(250); return 'ok'; })()`;
        const left = sc.leaves ? cdp.once('Page.loadEventFired') : null; // 마지막 단계에서 다른 페이지로 간다
        const r = await cdp.send('Runtime.evaluate', { expression: body, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(`${sc.name}@${w}: ${r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text}`);
        if (left) { await left; await sleep(300); }
        const m = await cdp.send('Page.getLayoutMetrics');
        const h = Math.ceil(Math.min(m.cssContentSize.height, 12000));
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
        const file = path.join(OUT, `${sc.name}-${w}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        written.push(path.relative(process.cwd(), file));
      }
    }
    cdp.close();
    console.log(written.join('\n'));
  } finally {
    proc.kill();
    await sleep(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* browser may still hold files */ }
  }
}

main().catch((e) => { console.error('[FAIL]', e.message); process.exit(1); });
