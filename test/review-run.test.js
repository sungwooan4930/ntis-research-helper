'use strict';

const test = require('node:test');
const assert = require('node:assert');
const R = require('../public/review-run');

// 구간이 n개인 글: 문단마다 500자, 10문단 = 5,000자
const para = (i) => `${i}번 문단은 시료 ${i}개를 쓴다. `.padEnd(499, '가') + '.';
const docOf = (n) => Array.from({ length: n * 10 }, (_, i) => para(i + 1)).join('\n\n');

const ok = (data) => ({ ok: true, status: 200, data });
const err = (status, extra = {}, retryAfterSec) => ({ ok: false, status, data: { error: `E${status}`, ...extra }, retryAfterSec });
const CONSENT = err(503, { code: 'LOCAL_OFF_CLOUD_CONSENT' });
const SUMMARY = { strengths: ['S'], weaknesses: ['W'], overallComment: 'C' };
const okSection = (body) => ok({
  gist: `요지${body.part}`, strengths: [`강점${body.part}`, '공통'], weaknesses: [`지적${body.part}`],
  edits: [
    { id: body.paragraphs[0].id, reason: 'r', revised: `${body.paragraphs[0].text} 더 분명히 쓴다.` },
    { id: body.paragraphs[1].id, reason: 'r', revised: '숫자가 사라진 글' },
  ],
});

// plan: 호출 순서대로 쓸 응답(함수 또는 값). 없으면 정상 응답
function harness(plan = []) {
  const h = { calls: [], sleeps: [], cancelled: false, changes: 0 };
  h.deps = {
    async post(path, body) {
      h.calls.push({ path, body });
      const p = plan[h.calls.length - 1];
      if (typeof p === 'function') return p(body);
      if (p) return p;
      return path === '/api/review' ? okSection(body) : ok(SUMMARY);
    },
    async sleep(sec) { h.sleeps.push(sec); },
    isCancelled: () => h.cancelled,
    onChange() { h.changes++; },
  };
  h.trail = () => h.calls.map((c) => (c.path === '/api/review' ? c.body.part : 'S'));
  return h;
}

test('run: 구간을 차례로 보내고 마지막에 종합한다', async () => {
  const text = docOf(3);
  const run = R.create(text);
  const h = harness();
  await R.advance(run, h.deps);
  assert.deepStrictEqual(h.trail(), [1, 2, 3, 'S']);
  assert.deepStrictEqual(h.calls[0].body.parts, 3);
  assert.ok(!JSON.stringify(h.calls[3].body).includes('번 문단은'), '종합 요청에 원문이 없어야 한다');
  assert.deepStrictEqual(h.calls[3].body.sections.map((s) => s.gist), ['요지1', '요지2', '요지3']);
  assert.strictEqual(run.stop, null);
  assert.deepStrictEqual([run.summaryStatus, run.summaryParts, run.summary], ['done', 3, SUMMARY]);
  assert.deepStrictEqual(run.edits.map((e) => [e.id, e.applied]), [[1, true], [2, false], [11, true], [12, false], [21, true], [22, false]]);
  assert.strictEqual(R.revisedText(run), text.replace(para(1), `${para(1)} 더 분명히 쓴다.`).replace(para(11), `${para(11)} 더 분명히 쓴다.`).replace(para(21), `${para(21)} 더 분명히 쓴다.`));
  assert.ok(h.changes >= 4);
});

test('run: 적용을 모두 끄면 원문과 같다', async () => {
  const text = `\n ${docOf(1)}\r\n`;
  const run = await R.advance(R.create(text), harness().deps);
  R.toggle(run, 1);
  assert.strictEqual(R.revisedText(run), text);
  R.toggle(run, 2);
  assert.ok(R.revisedText(run).includes('숫자가 사라진 글'));
});

test('run: 만든 뒤 입력이 바뀌어도 처음 글을 쓴다', async () => {
  const box = { value: docOf(1) };
  const first = box.value;
  const run = R.create(box.value);
  box.value = '다른 글';
  await R.advance(run, harness().deps);
  assert.strictEqual(run.text, first);
  assert.ok(R.revisedText(run).startsWith('1번 문단은'));
});

test('run: 429는 알려 준 시간만큼 기다렸다 같은 구간을 다시 보낸다', async () => {
  const h = harness([undefined, err(429, {}, 20), err(429)]);
  const run = await R.advance(R.create(docOf(2)), h.deps);
  assert.deepStrictEqual(h.trail(), [1, 2, 2, 2, 'S']);
  assert.deepStrictEqual(h.sleeps, [20, 20]);
  assert.strictEqual(run.summaryStatus, 'done');
  assert.strictEqual(run.wait, null);
});

test('run: 세 번 기다려도 안 되면 그 구간은 실패', async () => {
  const h = harness([err(429, {}, 5), err(429, {}, 5), err(429, {}, 5), err(429, {}, 5)]);
  const run = await R.advance(R.create(docOf(2)), h.deps);
  assert.deepStrictEqual(h.trail(), [1, 1, 1, 1, 2, 'S']);
  assert.deepStrictEqual(run.sections.map((s) => s.status), ['failed', 'done']);
});

test('run: 90초를 넘는 대기는 기다리지 않고 멈춘다', async () => {
  const h = harness([undefined, err(429, { code: 'AI_RATE_LIMITED' }, 91)]);
  const run = await R.advance(R.create(docOf(3)), h.deps);
  assert.deepStrictEqual(h.trail(), [1, 2]);
  assert.deepStrictEqual([run.stop, h.sleeps.length, run.summaryStatus], ['rate', 0, 'none']);
  assert.deepStrictEqual(run.sections.map((s) => s.status), ['done', 'pending', 'pending']);
  const edge = harness([err(429, {}, 90)]);
  await R.advance(R.create(docOf(1)), edge.deps);
  assert.deepStrictEqual(edge.sleeps, [90]);
});

test('run: 502·504는 한 번만 다시 보내고 다른 오류는 다시 보내지 않는다', async () => {
  for (const [status, trail] of [[502, [1, 1, 2, 'S']], [504, [1, 1, 2, 'S']], [503, [1, 2, 'S']], [400, [1, 2, 'S']], [0, [1, 2, 'S']]]) {
    const h = harness(trail[1] === 1 ? [err(status), err(status)] : [err(status)]);
    const run = await R.advance(R.create(docOf(2)), h.deps);
    assert.deepStrictEqual(h.trail(), trail, `${status}`);
    assert.strictEqual(run.sections[0].error, `E${status}`);
    assert.strictEqual(run.summaryParts, 1);
  }
});

test('run: 두 구간이 연속 실패하면 멈추고, 이어서 하면 끝난 구간은 보내지 않는다', async () => {
  const run = R.create(docOf(4));
  await R.advance(run, harness([undefined, err(503), err(503)]).deps);
  assert.deepStrictEqual([run.stop, run.summaryStatus], ['failures', 'none']);
  const h = harness();
  await R.advance(run, h.deps);
  assert.deepStrictEqual(h.trail(), [2, 3, 4, 'S']);
  assert.deepStrictEqual([run.stop, run.summaryParts], [null, 4]);
  assert.deepStrictEqual(run.edits.map((e) => e.id), [1, 2, 11, 12, 21, 22, 31, 32]);
});

test('run: 도중에 동의가 필요하면 멈추고 그 구간부터 잇는다', async () => {
  const run = R.create(docOf(3));
  await R.advance(run, harness([undefined, CONSENT]).deps);
  assert.strictEqual(run.stop, 'consent');
  assert.strictEqual(run.stopData.code, 'LOCAL_OFF_CLOUD_CONSENT');
  const h = harness();
  await R.advance(run, h.deps);
  assert.deepStrictEqual(h.trail(), [2, 3, 'S']);
});

test('run: 종합에서 동의가 필요해도 이어서 종합만 보낸다', async () => {
  const run = R.create(docOf(1));
  await R.advance(run, harness([undefined, CONSENT]).deps);
  assert.deepStrictEqual([run.stop, run.summaryStatus], ['consent', 'none']);
  const h = harness();
  await R.advance(run, h.deps);
  assert.deepStrictEqual([h.trail(), run.summaryStatus], [['S'], 'done']);
});

test('run: 취소해도 끝난 제안과 적용 상태가 남는다', async () => {
  const run = R.create(docOf(3));
  const h = harness([undefined, () => { h.cancelled = true; return { cancelled: true }; }]);
  await R.advance(run, h.deps);
  assert.deepStrictEqual([run.stop, run.summaryStatus, run.edits.length], ['cancelled', 'none', 2]);
  R.toggle(run, 1);
  await R.advance(run, harness().deps);
  assert.strictEqual(run.edits.find((e) => e.id === 1).applied, false);
  assert.strictEqual(run.summaryParts, 3);
});

test('run: 기다리는 동안 취소하면 더 보내지 않는다', async () => {
  const h = harness([err(429, {}, 30)]);
  h.deps.sleep = async () => { h.cancelled = true; };
  const run = await R.advance(R.create(docOf(2)), h.deps);
  assert.deepStrictEqual([h.trail(), run.stop, run.wait], [[1], 'cancelled', null]);
});

test('run: 종합만 실패하면 제안은 남고 구간별 의견을 모아 보여 줄 수 있다', async () => {
  const run = R.create(docOf(2));
  await R.advance(run, harness([undefined, undefined, err(502), err(502)]).deps);
  assert.deepStrictEqual([run.stop, run.summaryStatus, run.edits.length], [null, 'failed', 4]);
  assert.deepStrictEqual(R.localSummary(run), { strengths: ['강점1', '공통', '강점2'], weaknesses: ['지적1', '지적2'] });
  await R.summarize(run, harness().deps);
  assert.strictEqual(run.summaryStatus, 'done');
});

test('run: 종합 뒤에 구간을 다시 시도하면 종합은 낡은 것으로 표시만 한다', async () => {
  const run = R.create(docOf(3));
  await R.advance(run, harness([undefined, err(503)]).deps);
  assert.deepStrictEqual([run.summaryStatus, run.summaryParts], ['done', 2]);
  const again = harness([err(503)]);
  await R.advance(run, { ...again.deps, only: 2 });
  assert.strictEqual(run.summaryStatus, 'done', '실패한 재시도는 의견을 낡게 만들지 않는다');
  const h = harness();
  await R.advance(run, { ...h.deps, only: 2 });
  assert.deepStrictEqual([h.trail(), run.summaryStatus, run.summary], [[2], 'stale', SUMMARY]);
  await R.summarize(run, harness([err(503)]).deps);
  assert.deepStrictEqual([run.summaryStatus, run.summary, run.summaryError], ['stale', SUMMARY, 'E503']);
  await R.summarize(run, harness().deps);
  assert.deepStrictEqual([run.summaryStatus, run.summaryParts, run.summaryError], ['done', 3, null]);
});

test('run: 하나뿐인 구간이 실패하면 종합하지 않는다', async () => {
  const h = harness([err(503)]);
  const run = await R.advance(R.create('짧은 글'), h.deps);
  assert.deepStrictEqual([h.trail(), run.summaryStatus, run.sections[0].status], [[1], 'none', 'failed']);
});

test('run: 남은 구간이 있으면 멈춘 이유가 지워져도 이어서 할 수 있다', async () => {
  const run = R.create(docOf(4));
  await R.advance(run, harness([undefined, err(503), err(503)]).deps);
  assert.deepStrictEqual(R.progress(run), { done: 1, failed: 2, pending: 1, complete: false, canResume: true, needsSummary: true });
  await R.advance(run, { ...harness().deps, only: 2 });
  await R.advance(run, { ...harness().deps, only: 3 });
  assert.deepStrictEqual([run.stop, R.progress(run)], [null, { done: 3, failed: 0, pending: 1, complete: false, canResume: true, needsSummary: true }]);
  await R.advance(run, harness().deps);
  assert.deepStrictEqual(R.progress(run), { done: 4, failed: 0, pending: 0, complete: true, canResume: false, needsSummary: false });
});

test('run: 도중에 종합만 만들어도 남은 구간을 이어서 할 수 있다', async () => {
  const run = R.create(docOf(3));
  const h = harness([undefined, () => { h.cancelled = true; return { cancelled: true }; }]);
  await R.advance(run, h.deps);
  await R.summarize(run, harness().deps);
  assert.deepStrictEqual([run.stop, run.summaryStatus, R.progress(run)], [null, 'done', { done: 1, failed: 0, pending: 2, complete: false, canResume: true, needsSummary: false }]);
});

test('run: 글을 고친 뒤 켠 외부 AI 동의는 처음 글에 쓰지 않는다', () => {
  const run = R.create('기밀내용이 있는 글');
  assert.strictEqual(R.cloudAllowed(run, { checked: false, text: run.text }), false);
  assert.strictEqual(R.cloudAllowed(run, { checked: true, text: run.text }), true);
  assert.strictEqual(R.cloudAllowed(run, { checked: true, text: '지운 글' }), false);
  // 처음부터 동의했거나, 처음 글을 보내겠다고 다시 확인한 경우
  assert.strictEqual(R.cloudAllowed(R.create('가', { cloud: true }), { checked: true, text: '나' }), true);
  run.cloudOk = true;
  assert.strictEqual(R.cloudAllowed(run, { checked: true, text: '지운 글' }), true);
  assert.strictEqual(R.cloudAllowed(run, { checked: false, text: '지운 글' }), false);
});
