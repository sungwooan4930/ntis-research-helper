// review-run.js - 신청서 검토 한 건의 진행: 구간을 차례로 보내고, 기다리고, 이어서 하고, 종합한다(브라우저와 Node 테스트 공용).
// 화면과 통신은 deps로 받는다: post(path, body), sleep(초), isCancelled(), onChange(run).
(function (root) {
  'use strict';

  const S = typeof module !== 'undefined' && module.exports ? require('./segments') : root.Segments;

  const DEFAULT_WAIT_SEC = 20;
  const MAX_WAIT_SEC = 90;
  const MAX_WAITS = 6; // Groq 무료 한도(분당 출력 1,000토큰)에서는 구간 하나가 60초씩 세 번 기다리기도 했다(실측 2026-12-22)
  const MAX_FAILS_IN_ROW = 2;

  function create(text, { cloud = false } = {}) {
    const doc = S.split(text);
    return {
      text,
      doc,
      cloudOk: cloud, // 이 글을 외부 AI로 보내도 된다고 확인했는가(입력란을 고친 뒤에 쓴다)
      sections: S.pack(doc.paragraphs).map((s) => ({ ...s, status: 'pending', result: null, error: null })),
      edits: [],
      summary: null,
      summaryStatus: 'none', // none | done | failed | stale(새로 끝난 구간이 반영되지 않음)
      summaryParts: 0,
      summaryError: null, // 마지막 종합 요청이 실패한 이유
      active: null, // 처리 중인 구간 번호 또는 'summary'
      wait: null, // 한도 대기 중이면 기다리는 초
      stop: null, // consent | failures | rate | cancelled
      stopData: null,
    };
  }

  // 요청 하나를 재시도 규칙에 따라 보낸다 → { data } | { stop, data } | { failed, data }
  async function send(run, path, body, deps) {
    let waits = 0;
    let retried = false;
    for (;;) {
      if (deps.isCancelled()) return { stop: 'cancelled' };
      const r = await deps.post(path, body);
      if (r.cancelled || deps.isCancelled()) return { stop: 'cancelled' };
      if (r.ok) return { data: r.data };
      if (r.data && r.data.code === 'LOCAL_OFF_CLOUD_CONSENT') return { stop: 'consent', data: r.data };
      if (r.status === 429) {
        const sec = r.retryAfterSec > 0 ? r.retryAfterSec : DEFAULT_WAIT_SEC;
        if (sec > MAX_WAIT_SEC) return { stop: 'rate', data: r.data };
        if (waits < MAX_WAITS) {
          waits += 1;
          run.wait = sec;
          deps.onChange(run);
          await deps.sleep(sec);
          run.wait = null;
          deps.onChange(run);
          continue;
        }
      } else if ((r.status === 502 || r.status === 504) && !retried) {
        retried = true;
        continue;
      }
      return { failed: true, data: r.data };
    }
  }

  function addEdits(run, section) {
    const original = new Map(section.paragraphs.map((p) => [p.id, p.text]));
    for (const e of section.result.edits) {
      const check = S.checkEdit(original.get(e.id), e.revised, run.text);
      run.edits.push({ id: e.id, reason: e.reason, original: original.get(e.id), revised: e.revised, check, applied: check.apply });
    }
    run.edits.sort((a, b) => a.id - b.id);
  }

  // 화면이 고를 안내와 버튼. 멈춘 이유(stop)가 지워져도 남은 구간은 남은 것이다.
  function progress(run) {
    const n = (status) => run.sections.filter((s) => s.status === status).length;
    const [done, failed, pending] = [n('done'), n('failed'), n('pending')];
    return {
      done, failed, pending,
      complete: done === run.sections.length,
      canResume: pending > 0 || (!!run.stop && failed > 0),
      needsSummary: done > 0 && !run.summary && run.summaryStatus === 'none',
    };
  }

  // 입력란의 글이 바뀐 뒤에 켠 동의는 바뀐 글에 대한 것이므로, 처음 글에는 따로 확인받아야 쓴다
  const cloudAllowed = (run, { checked, text }) => checked === true && (run.cloudOk || text === run.text);

  const doneSections = (run) => run.sections.filter((s) => s.status === 'done');

  async function summarize(run, deps) {
    const done = doneSections(run);
    if (!done.length) return run;
    run.stop = null;
    run.stopData = null;
    run.summaryError = null;
    run.active = 'summary';
    deps.onChange(run);
    const sections = S.summarySections(done.map(({ result }) => ({ gist: result.gist, strengths: result.strengths, weaknesses: result.weaknesses })));
    const r = await send(run, '/api/review/summary', { sections }, deps);
    run.active = null;
    if (r.stop === 'cancelled' || r.stop === 'consent') {
      run.stop = r.stop;
      run.stopData = r.data || null;
    } else if (r.stop || r.failed) {
      run.summaryError = (r.data && r.data.error) || '종합 의견을 만들지 못했습니다.';
      if (!run.summary) run.summaryStatus = 'failed';
    } else {
      run.summary = r.data;
      run.summaryStatus = 'done';
      run.summaryParts = done.length;
    }
    deps.onChange(run);
    return run;
  }

  // 끝나지 않은 구간(only가 있으면 그 구간만)을 처리한다. 멈추지 않고 끝나면 종합까지 한다.
  async function advance(run, deps) {
    run.stop = null;
    run.stopData = null;
    let failsInRow = 0;
    let added = false;
    for (const s of run.sections.filter((x) => x.status !== 'done' && (!deps.only || x.part === deps.only))) {
      run.active = s.part;
      deps.onChange(run);
      const r = await send(run, '/api/review', { paragraphs: s.paragraphs, part: s.part, parts: s.parts }, deps);
      run.active = null;
      if (r.stop) {
        run.stop = r.stop;
        run.stopData = r.data || null;
        break;
      }
      if (r.failed) {
        s.status = 'failed';
        s.error = (r.data && r.data.error) || '';
        failsInRow += 1;
        if (failsInRow >= MAX_FAILS_IN_ROW) {
          run.stop = 'failures';
          run.stopData = r.data || null;
          break;
        }
        continue;
      }
      failsInRow = 0;
      added = true;
      s.status = 'done';
      s.error = null;
      s.result = r.data;
      addEdits(run, s);
      deps.onChange(run);
    }
    if (added && run.summary) run.summaryStatus = 'stale';
    const finished = !run.stop && (!deps.only || run.sections.every((s) => s.status === 'done'));
    if (finished && !run.summary) return summarize(run, deps);
    deps.onChange(run);
    return run;
  }

  function toggle(run, id) {
    const e = run.edits.find((x) => x.id === id);
    if (e) e.applied = !e.applied;
    return e;
  }

  function revisedText(run) {
    const byId = {};
    for (const e of run.edits) if (e.applied) byId[e.id] = e.revised;
    return S.join(run.doc, byId);
  }

  // 종합 의견이 없을 때 보여 줄 구간별 강점·지적(중복 없이)
  function localSummary(run) {
    const all = (key) => Array.from(new Set(doneSections(run).flatMap((s) => s.result[key])));
    return { strengths: all('strengths'), weaknesses: all('weaknesses') };
  }

  const api = { create, progress, cloudAllowed, advance, summarize, toggle, revisedText, localSummary };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ReviewRun = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
