export const DEFAULT_SYNC_DEBOUNCE_MS = 500;
export const DEFAULT_SYNC_MAX_INTERVAL_MS = 2000;
export const DEFAULT_SYNC_RETRY_MS = 1000;

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export class DiagramSyncScheduler {
  constructor({
    send,
    debounceMs = DEFAULT_SYNC_DEBOUNCE_MS,
    maxIntervalMs = DEFAULT_SYNC_MAX_INTERVAL_MS,
    retryMs = DEFAULT_SYNC_RETRY_MS,
    now = () => Date.now(),
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    onDispatch = null,
  } = {}) {
    if (typeof send !== 'function') {
      throw new TypeError('DiagramSyncScheduler requires a send function');
    }
    this.send = send;
    this.debounceMs = positiveNumber(debounceMs, DEFAULT_SYNC_DEBOUNCE_MS);
    this.maxIntervalMs = positiveNumber(maxIntervalMs, DEFAULT_SYNC_MAX_INTERVAL_MS);
    this.retryMs = positiveNumber(retryMs, DEFAULT_SYNC_RETRY_MS);
    this.now = now;
    this.setTimeoutFn = (callback, delay) => setTimeoutFn(callback, delay);
    this.clearTimeoutFn = (timerId) => clearTimeoutFn(timerId);
    this.onDispatch = typeof onDispatch === 'function' ? onDispatch : null;
    this.dirty = false;
    this.timer = null;
    this.inFlight = null;
    this.changeToken = 0;
    this.lastDispatchAt = null;
    this.firstDirtyAt = null;
    this.retryCount = 0;
    this.totalRetries = 0;
    this.lastError = null;
    this.stopped = false;
    this.metrics = [];
  }

  markDirty() {
    if (this.stopped) return;
    this.dirty = true;
    this.changeToken += 1;
    if (this.firstDirtyAt === null) this.firstDirtyAt = this.now();
    if (!this.inFlight) this._schedule();
  }

  _schedule(delayOverride = null) {
    if (this.stopped || this.inFlight || !this.dirty) return;
    const now = this.now();
    const reference = this.lastDispatchAt === null ? this.firstDirtyAt : this.lastDispatchAt;
    const elapsed = reference === null ? 0 : now - reference;
    const remaining = this.maxIntervalMs - elapsed;
    const delay = delayOverride === null
      ? Math.max(0, Math.min(this.debounceMs, remaining))
      : delayOverride;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    this.timer = this.setTimeoutFn(() => {
      this.timer = null;
      void this._dispatch();
    }, delay);
  }

  async _dispatch() {
    if (this.stopped || this.inFlight || !this.dirty) return;
    const token = this.changeToken;
    const changeAt = this.firstDirtyAt;
    const dispatchAt = this.now();
    let result = false;
    const run = (async () => {
      try {
        result = await this.send();
      } catch (error) {
        this.lastError = error;
        result = false;
      }
    })();
    this.inFlight = run;
    await run;
    this.inFlight = null;
    const ackAt = this.now();
    const ok = typeof result === 'boolean' ? result : Boolean(result?.ok);
    const metric = {
      changeAt,
      dispatchAt,
      ackAt,
      latencyMs: Math.max(0, ackAt - dispatchAt),
      changeToDispatchMs: changeAt === null ? 0 : Math.max(0, dispatchAt - changeAt),
      changeToAckMs: changeAt === null ? 0 : Math.max(0, ackAt - changeAt),
      ok,
      retry: this.retryCount,
      changeToken: token,
    };
    this.metrics.push(metric);
    if (this.metrics.length > 200) this.metrics = this.metrics.slice(-100);
    this.lastDispatchAt = dispatchAt;
    if (ok) {
      this.retryCount = 0;
      this.lastError = null;
      if (this.changeToken === token) {
        this.dirty = false;
        this.firstDirtyAt = null;
      }
      if (this.dirty) this._schedule();
    } else {
      this.retryCount += 1;
      this.totalRetries += 1;
      this._schedule(this.retryMs);
    }
    if (this.onDispatch) {
      try {
        this.onDispatch(metric);
      } catch {
        // Metrics must never break diagram synchronization.
      }
    }
  }

  async flush() {
    if (this.stopped) return false;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    if (this.inFlight) await this.inFlight;
    if (!this.dirty) return true;
    await this._dispatch();
    if (this.inFlight) await this.inFlight;
    return !this.dirty;
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
  }

  isDirty() {
    return this.dirty;
  }

  getMetrics() {
    const completed = this.metrics;
    const latencies = completed
      .map((metric) => metric.latencyMs)
      .sort((left, right) => left - right);
    const endToEnd = completed
      .map((metric) => metric.changeToAckMs)
      .sort((left, right) => left - right);
    const p95Index = latencies.length
      ? Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)
      : 0;
    const p95EndToEndIndex = endToEnd.length
      ? Math.min(endToEnd.length - 1, Math.ceil(endToEnd.length * 0.95) - 1)
      : 0;
    let missedIntervals = 0;
    for (let index = 1; index < completed.length; index += 1) {
      if (completed[index].dispatchAt - completed[index - 1].dispatchAt > this.maxIntervalMs) {
        missedIntervals += 1;
      }
    }
    return {
      dispatchCount: completed.length,
      successCount: completed.filter((metric) => metric.ok).length,
      failureCount: completed.filter((metric) => !metric.ok).length,
      totalRetries: this.totalRetries,
      averageLatencyMs: latencies.length
        ? Math.round(latencies.reduce((total, value) => total + value, 0) / latencies.length)
        : 0,
      p95LatencyMs: latencies.length ? latencies[p95Index] : 0,
      maxLatencyMs: latencies.length ? latencies[latencies.length - 1] : 0,
      changeToDispatchMs: completed.length ? completed[completed.length - 1].changeToDispatchMs : 0,
      changeToAckMs: completed.length ? completed[completed.length - 1].changeToAckMs : 0,
      p95ChangeToAckMs: endToEnd.length ? endToEnd[p95EndToEndIndex] : 0,
      maxChangeToAckMs: endToEnd.length ? endToEnd[endToEnd.length - 1] : 0,
      missedIntervals,
      debounceMs: this.debounceMs,
      maxIntervalMs: this.maxIntervalMs,
      dispatches: completed.slice(-50),
    };
  }
}
