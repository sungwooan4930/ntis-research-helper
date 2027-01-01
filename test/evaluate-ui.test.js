'use strict';

// 과제 평가 화면의 입력 한도: 실제 public/*.js를 최소한의 가짜 DOM에서 돌려 제출을 확인한다.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TASKS } = require('../lib/ai/tasks');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
const HTML = read('proposal.html');
const LIMIT = TASKS.evaluation.maxInputChars;
const EVAL_RESULT = { totalScore: 7, summary: '요약', suggestions: [] };

function fakeElement(id) {
  const classes = new Set();
  const listeners = {};
  const attrs = {};
  return {
    id, value: '', textContent: '', innerHTML: '', className: '', checked: false, disabled: false, hidden: false,
    dataset: id === 'evalCount' ? { max: String(LIMIT) } : {}, style: {}, files: [],
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c)),
    },
    setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k] ?? null, removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: (e) => { for (const fn of listeners[e.type] || []) fn({ target: null, preventDefault() {}, ...e }); },
    querySelector: () => fakeElement(''), querySelectorAll: () => [],
    focus() {}, click() {}, scrollIntoView() {}, appendChild() {}, removeChild() {}, scrollTo() {}, scrollBy() {},
  };
}

function loadPage({ html = HTML, hash = '', storage = {} } = {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, fakeElement(id)); return els.get(id); };
  const posts = [];
  const winListeners = {};
  const win = {
    document: { getElementById: $, querySelector: () => fakeElement(''), querySelectorAll: () => [], createElement: fakeElement, addEventListener() {}, body: fakeElement('body'), documentElement: fakeElement('html') },
    location: { hash, pathname: '/', search: '', href: '' }, history: { replaceState() {} }, navigator: {},
    matchMedia: () => ({ matches: true, addEventListener() {} }), addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); }, scrollTo() {},
    sessionStorage: { getItem: (k) => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; } },
    setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame() {}, performance, console,
    AbortController, URLSearchParams, URL, Blob, Event: class { constructor(type) { this.type = type; } },
    fetch: async (url, opts = {}) => {
      if (opts.method === 'POST') posts.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => (url === '/api/evaluate' ? EVAL_RESULT : { error: true, open: [], upcoming: [] }) };
    },
  };
  win.window = win;
  const ctx = vm.createContext(win);
  // 페이지가 부르는 순서 그대로
  for (const [, file] of html.matchAll(/<script src="\/([\w-]+\.js)\?v=/g)) vm.runInContext(read(file), ctx, { filename: file });
  return {
    $, posts, ctx, storage,
    type(text) { $('evalContent').value = text; $('evalContent').dispatchEvent({ type: 'input', isTrusted: true }); },
    // 페이지를 떠날 때 브라우저가 경고를 띄우는지
    warnsOnLeave() { let warned = false; for (const fn of winListeners.beforeunload || []) fn({ preventDefault() { warned = true; } }); return warned; },
    async submit() { $('evalForm').dispatchEvent({ type: 'submit' }); await new Promise((r) => setTimeout(r, 20)); },
  };
}

test('evaluate ui: 입력란은 붙여 넣은 글을 자르지 않는다', () => {
  const tag = HTML.match(/<textarea id="evalContent"[^>]*>/)[0];
  assert.doesNotMatch(tag, /maxlength/i);
});

test('evaluate ui: 한도를 넘으면 보내지 않고 현재 글자 수와 한도를 알린다', async () => {
  const page = loadPage();
  const text = '가'.repeat(LIMIT + 1);
  page.type(text);
  await page.submit();
  assert.strictEqual(page.posts.length, 0);
  const shown = page.$('evalResult').innerHTML;
  assert.match(shown, /입력이 너무 깁니다/);
  assert.match(shown, /15,000자/);
  assert.match(shown, /15,001자/);
  assert.ok(page.$('evalContent').value === text, '입력한 글이 남아 있어야 한다');
});

test('evaluate ui: 한도까지는 서버와 같이 글자(코드포인트)로 세어 앞뒤 공백을 빼고 보낸다', async () => {
  const page = loadPage();
  const text = '😀'.repeat(LIMIT);
  page.type(`${text}\n\n`);
  await page.submit();
  assert.strictEqual(page.posts.length, 1);
  assert.strictEqual(page.posts[0].url, '/api/evaluate');
  assert.ok(page.posts[0].body.content === text, '앞뒤 공백만 뺀 글 전체를 보내야 한다');
  assert.match(page.$('evalResult').innerHTML, /평가 결과/);
});

test('evaluate ui: 글자 수 표시는 보낼 수 있는 글을 초과로 표시하지 않는다', () => {
  const page = loadPage();
  const over = () => page.$('evalCount').classList.contains('is-over');
  page.type('😀'.repeat(LIMIT));
  assert.strictEqual(page.$('evalCount').textContent, '15,000 / 15,000자');
  assert.strictEqual(over(), false);
  page.type('가'.repeat(LIMIT + 1));
  assert.strictEqual(page.$('evalCount').textContent, '15,001 / 15,000자');
  assert.strictEqual(over(), true);
});

test('검토 화면: 빠진 내용을 앞부분만 두 곳까지 알려 준다', () => {
  const { ctx } = loadPage();
  const text = (values) => ctx.warningText({ type: 'dropped', values });
  assert.strictEqual(text(['도서 지역에 보급한다.']), '원문의 내용이 빠진 것 같습니다: "도서 지역에 보급한다".');
  assert.strictEqual(text(['가'.repeat(41), '나', '다', '라']), `원문의 내용이 빠진 것 같습니다: "${'가'.repeat(40)}…", "나" 외 2곳.`);
});

test('홈의 검색 결과를 평가 화면으로 넘긴다: 한 번만 채우고 지운다', () => {
  const home = loadPage({ html: read('index.html') });
  home.ctx.openEvaluate('「과제명」\n\n요약', '검색 결과 「과제명」');
  assert.strictEqual(home.ctx.location.href, '/proposal.html#evaluate');
  const page = loadPage({ hash: '#evaluate', storage: home.storage });
  assert.strictEqual(page.$('evalContent').value, '「과제명」\n\n요약');
  assert.match(page.$('evalImportNote').innerHTML, /검색 결과 「과제명」 내용을 가져왔습니다/);
  assert.deepStrictEqual(page.storage, {});
  assert.strictEqual(page.warnsOnLeave(), false, '가져온 글은 직접 쓴 글이 아니다');
});

test('넘겨받은 값이 깨져 있어도 평가 화면이 열린다', async () => {
  const page = loadPage({ storage: { 'ntis:eval-import': '{깨짐' } });
  page.type('내용');
  await page.submit();
  assert.strictEqual(page.posts.length, 1);
});

test('직접 쓴 글이 있을 때만 페이지를 떠나기 전에 경고한다', () => {
  const page = loadPage();
  assert.strictEqual(page.warnsOnLeave(), false);
  page.type('작성 중인 글');
  assert.strictEqual(page.warnsOnLeave(), true);
  page.type('');
  assert.strictEqual(page.warnsOnLeave(), false);
});

test('예전 주소 /#evaluate, /#review는 광고 코드를 부르기 전에 새 페이지로 옮긴다', () => {
  const html = read('index.html');
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script.index < html.indexOf('adsbygoogle.js'));
  const go = (hash) => {
    const calls = [];
    vm.runInNewContext(script[1], { location: { hash, replace: (u) => calls.push(u) }, addEventListener() {} });
    return calls;
  };
  assert.deepStrictEqual(go('#evaluate'), ['/proposal.html#evaluate']);
  assert.deepStrictEqual(go('#review'), ['/proposal.html#review']);
  assert.deepStrictEqual(go(''), []);
  assert.deepStrictEqual(go('#main'), []);
});

test('어느 페이지도 예전 주소로 연결하지 않는다', () => {
  for (const f of fs.readdirSync(PUBLIC).filter((n) => n.endsWith('.html') && n !== 'proposal.html')) {
    assert.doesNotMatch(read(f), /href="\/?#(evaluate|review)"/, f);
  }
});

test('각 페이지의 스크립트가 찾는 요소가 그 페이지에 있다', () => {
  for (const f of ['index.html', 'proposal.html']) {
    const html = read(f);
    const files = [...html.matchAll(/<script src="\/([\w-]+\.js)\?v=/g)].map((m) => m[1]);
    const js = files.map(read).join('\n');
    const have = new Set([...(html + js).matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]));
    const want = [...js.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]);
    assert.ok(want.length > 10, f);
    assert.deepStrictEqual([...new Set(want)].filter((id) => !have.has(id)), [], f);
  }
});

test('신청서 평가·수정으로 바로 들어오면 과제 평가를 먼저 그리지 않는다', () => {
  // 본문보다 앞에서 기다리는 스크립트여야 첫 화면을 그리기 전에 실행된다(CSP 때문에 인라인은 쓸 수 없다)
  const head = HTML.slice(0, HTML.indexOf('</head>'));
  const tag = head.match(/<script src="\/start-tab\.js\?v=\w+"><\/script>/);
  assert.ok(tag, '<head>에 async·defer 없는 start-tab.js가 있어야 한다');
  const start = (hash) => {
    const document = { documentElement: { dataset: {} } };
    vm.runInNewContext(read('start-tab.js'), { document, location: { hash } });
    return document.documentElement.dataset.start;
  };
  assert.strictEqual(start('#review'), 'review');
  for (const hash of ['', '#evaluate', '#main']) assert.strictEqual(start(hash), undefined, hash);
  // 표시가 남으면 과제 평가로 돌아갈 수 없으므로 탭을 정할 때 지운다
  const page = loadPage({ hash: '#review' });
  assert.strictEqual(page.ctx.document.documentElement.dataset.start, undefined);
  page.ctx.document.documentElement.dataset.start = 'review';
  page.ctx.activateTab('evaluate');
  assert.strictEqual(page.ctx.document.documentElement.dataset.start, undefined);
});
