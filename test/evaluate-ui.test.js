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
const HTML = read('index.html');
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

function loadPage() {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, fakeElement(id)); return els.get(id); };
  const posts = [];
  const win = {
    document: { getElementById: $, querySelector: () => fakeElement(''), querySelectorAll: () => [], createElement: fakeElement, addEventListener() {}, body: fakeElement('body'), documentElement: fakeElement('html') },
    location: { hash: '', pathname: '/', search: '' }, history: { replaceState() {} }, navigator: {},
    matchMedia: () => ({ matches: true, addEventListener() {} }), addEventListener() {}, scrollTo() {},
    setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame() {}, performance, console,
    AbortController, URLSearchParams, URL, Blob, Event: class { constructor(type) { this.type = type; } },
    fetch: async (url, opts = {}) => {
      if (opts.method === 'POST') posts.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => (url === '/api/evaluate' ? EVAL_RESULT : { error: true, open: [], upcoming: [] }) };
    },
  };
  win.window = win;
  const ctx = vm.createContext(win);
  // index.html이 부르는 순서 그대로
  for (const [, file] of HTML.matchAll(/<script src="\/([\w-]+\.js)\?v=/g)) vm.runInContext(read(file), ctx, { filename: file });
  return {
    $, posts, ctx,
    type(text) { $('evalContent').value = text; $('evalContent').dispatchEvent({ type: 'input' }); },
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
