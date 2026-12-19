'use strict';
// Keeps Cro's background work from ever hurting the website on a small free host.
// Background learning/training only runs while: the event loop is responsive, memory is below the limit, and the
// site is not busy serving visitors. Anything else pauses it (and it backs off) - chat/ping replies are never paused.
const { monitorEventLoopDelay } = require('perf_hooks');

const RESOLUTION_MS = 20;

class Governor {
  constructor(cfg) {
    this.cfg = cfg;
    this.histogram = null;
    this.inflight = 0;
    this.lagMs = 0;
    this.rssMb = 0;
    this.last = { ok: true, reason: '' };
  }

  start() {
    if (this.histogram) return;
    try { this.histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS }); this.histogram.enable(); } catch { this.histogram = null; }
  }
  stop() { try { this.histogram?.disable(); } catch { /* ignore */ } this.histogram = null; }

  // Express middleware: counts requests currently being served.
  middleware() {
    return (req, res, next) => {
      this.inflight += 1;
      let done = false;
      const finish = () => { if (!done) { done = true; this.inflight = Math.max(0, this.inflight - 1); } };
      res.once('finish', finish); res.once('close', finish);
      next();
    };
  }

  check() {
    let lag = 0;
    if (this.histogram) {
      lag = Math.max(0, this.histogram.percentile(95) / 1e6 - RESOLUTION_MS);
      this.histogram.reset();
      if (!Number.isFinite(lag)) lag = 0;
    }
    this.lagMs = Math.round(lag);
    this.rssMb = Math.round(process.memoryUsage().rss / 1048576);
    let reason = '';
    if (this.rssMb > this.cfg.memoryLimitMb) { reason = `memory ${this.rssMb} MB is above the ${this.cfg.memoryLimitMb} MB limit`; if (global.gc) global.gc(); }
    else if (this.lagMs > this.cfg.maxLagMs) reason = `server is busy (event-loop delay ${this.lagMs} ms)`;
    else if (this.inflight > this.cfg.maxInflight) reason = `${this.inflight} visitors are being served right now`;
    this.last = { ok: !reason, reason };
    return this.last;
  }

  snapshot() { return { lagMs: this.lagMs, rssMb: this.rssMb, inflight: this.inflight, ...this.last }; }
}

module.exports = { Governor };
