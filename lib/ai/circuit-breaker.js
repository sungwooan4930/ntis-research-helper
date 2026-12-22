'use strict';

const PROBE_WAIT_MS = 5000; // 다른 요청이 시험 중일 때 안내할 대기 시간

/**
 * Provider별 Circuit Breaker.
 * CLOSED -> (연속 실패 threshold) -> OPEN -> (openUntil 경과) -> HALF_OPEN(시험 1건) -> CLOSED/OPEN
 * DISABLED 는 enable() 전까지 모든 상태보다 우선한다.
 */
class CircuitBreaker {
  constructor({ failureThreshold = 3, openMs = 60000, now = Date.now } = {}) {
    this.failureThreshold = failureThreshold;
    this.openMs = openMs;
    this.now = now;
    this.entries = new Map();
  }

  _entry(id) {
    let e = this.entries.get(id);
    if (!e) {
      e = { mode: 'CLOSED', failures: 0, openUntil: null, reason: null, limited: false, probing: false, probeStart: null };
      this.entries.set(id, e);
    }
    return e;
  }

  _reset(e) {
    e.mode = 'CLOSED';
    e.failures = 0;
    e.openUntil = null;
    e.reason = null;
    e.limited = false;
    e.probing = false;
  }

  // limited: 반복 실패가 아니라 요청 한도 때문에 여는 경우
  _open(e, ms, limited = false) {
    e.mode = 'OPEN';
    e.openUntil = this.now() + ms;
    e.limited = limited;
    e.probing = false;
  }

  _effective(e) {
    if (e.mode === 'OPEN' && this.now() >= e.openUntil) return 'HALF_OPEN';
    return e.mode;
  }

  canRequest(id) {
    const e = this._entry(id);
    const s = this._effective(e);
    if (s === 'CLOSED') return true;
    if (s === 'HALF_OPEN') {
      // 보고되지 않은 시험이 openMs 이상 지속되면 유실로 간주하고 새 시험을 허용
      if (e.probing && this.now() - e.probeStart < this.openMs) return false;
      e.mode = 'HALF_OPEN';
      e.probing = true;
      e.probeStart = this.now();
      return true;
    }
    return false; // OPEN, DISABLED
  }

  recordSuccess(id) {
    const e = this._entry(id);
    if (e.mode === 'DISABLED') return;
    this._reset(e);
  }

  recordFailure(id) {
    const e = this._entry(id);
    if (e.mode === 'DISABLED') return;
    const s = this._effective(e);
    e.failures += 1;
    if (s === 'HALF_OPEN' || e.failures >= this.failureThreshold) {
      this._open(e, this.openMs);
    }
  }

  cooldown(id, ms) {
    const e = this._entry(id);
    if (e.mode === 'DISABLED') return;
    this._open(e, ms, true);
  }

  // 요청 한도 때문에 쉬는 중이면 다시 시도할 때까지 남은 ms, 아니면 null
  rateLimitWaitMs(id) {
    const e = this._entry(id);
    if (!e.limited) return null;
    if (e.mode === 'OPEN') return Math.max(1000, e.openUntil - this.now());
    return e.mode === 'HALF_OPEN' && e.probing ? PROBE_WAIT_MS : null;
  }

  // 성공도 실패도 아닌 결과(취소 등): 세지 않고 시험 자리만 돌려준다
  releaseProbe(id) {
    this._entry(id).probing = false;
  }

  disable(id, reason) {
    const e = this._entry(id);
    e.mode = 'DISABLED';
    e.reason = reason === undefined ? null : reason;
    e.openUntil = null;
    e.probing = false;
  }

  enable(id) {
    this._reset(this._entry(id));
  }

  state(id) {
    const e = this._entry(id);
    return {
      state: this._effective(e),
      failures: e.failures,
      openUntil: e.openUntil,
      reason: e.reason,
    };
  }

  snapshot() {
    const out = {};
    for (const id of this.entries.keys()) out[id] = this.state(id);
    return out;
  }
}

module.exports = { CircuitBreaker };
