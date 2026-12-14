'use strict';

// 동시 실행 제한 + 메모리 대기열(FIFO). 대기열 초과/대기 시간 초과는 OVERLOADED, 대기 중 abort는 CANCELLED.

const { AIError } = require('./errors');

class Limiter {
  constructor({ maxConcurrent = 1, maxQueue = 0, maxWaitMs = Infinity } = {}) {
    this.maxConcurrent = maxConcurrent;
    this.maxQueue = maxQueue;
    this.maxWaitMs = maxWaitMs;
    this._active = 0;
    this._queue = [];
  }

  stats() {
    return { active: this._active, queued: this._queue.length };
  }

  run(fn, { signal } = {}) {
    if (signal && signal.aborted) {
      return Promise.reject(new AIError('CANCELLED', 'aborted before start'));
    }
    const enqueuedAt = performance.now(); // monotonic: wall-clock steps/coarse ticks must not zero a real wait
    if (this._active < this.maxConcurrent) {
      return this._start(fn, null);
    }
    if (this._queue.length >= this.maxQueue) {
      return Promise.reject(new AIError('OVERLOADED', 'queue full', { limit: this.maxQueue }));
    }
    return new Promise((resolve, reject) => {
      const item = { fn, enqueuedAt, resolve, reject, timer: null, onAbort: null, signal };
      item.cleanup = () => {
        if (item.timer) clearTimeout(item.timer);
        if (signal && item.onAbort) signal.removeEventListener('abort', item.onAbort);
        const i = this._queue.indexOf(item);
        if (i !== -1) this._queue.splice(i, 1);
      };
      if (Number.isFinite(this.maxWaitMs)) {
        item.timer = setTimeout(() => {
          item.cleanup();
          reject(new AIError('OVERLOADED', `queue wait exceeded ${this.maxWaitMs}ms`, { limit: this.maxWaitMs }));
        }, this.maxWaitMs);
      }
      if (signal) {
        item.onAbort = () => {
          item.cleanup();
          reject(new AIError('CANCELLED', 'aborted while queued'));
        };
        signal.addEventListener('abort', item.onAbort, { once: true });
      }
      this._queue.push(item);
    });
  }

  async _start(fn, enqueuedAt) { // enqueuedAt null = started immediately (no queue wait)
    this._active++;
    const queueMs = enqueuedAt === null ? 0 : Math.max(1, Math.round(performance.now() - enqueuedAt));
    try {
      const value = await fn();
      return { value, queueMs };
    } finally {
      this._active--;
      this._drain();
    }
  }

  _drain() {
    while (this._active < this.maxConcurrent && this._queue.length > 0) {
      const item = this._queue[0];
      item.cleanup(); // 대기열에서 제거 + 타이머/리스너 해제
      this._start(item.fn, item.enqueuedAt).then(item.resolve, item.reject);
    }
  }
}

module.exports = { Limiter };
