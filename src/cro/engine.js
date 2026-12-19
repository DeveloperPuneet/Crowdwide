'use strict';
// The Cro AI runtime: one cooperative loop inside the Crowdwide Node process (no second runtime, no child process).
// People waiting for an answer are served first and never throttled; learning/training run in small paced steps and
// pause whenever the Governor says the server is busy or short of memory. All state lives in MongoDB, so a restart
// (Render free instances sleep and redeploy) resumes exactly where it stopped.
const mongoose = require('mongoose');
const { load } = require('./config');
const { Store } = require('./store');
const { CroBrain } = require('./brain');
const { CroService } = require('./service');
const { Governor } = require('./governor');
const logger = require('../services/logger');

class CroEngine {
  constructor({ db = null, cfg = null, now = Date.now } = {}) {
    this.cfg = cfg || load();
    this.db = db;
    this.governor = new Governor(this.cfg);
    this.running = false;
    this.stopping = false;
    this.loopPromise = null;
    this.wakeFn = null;
    this.timer = null;
    this.backoff = this.cfg.stepPauseMs;
    this.lastBeat = 0;
    this.now = now;
  }

  async start() {
    if (this.running) return;
    const db = this.db || mongoose.connection.db;
    if (!db) throw new Error('Cro engine needs a connected MongoDB');
    this.db = db;
    this.store = new Store(db);
    await this.store.init();
    this.brain = new CroBrain(db);
    try { await this.brain.restoreActiveModel(); } catch (error) { logger.warn('Cro language model could not be restored; starting fresh', error); }
    this.service = new CroService({ cfg: this.cfg, store: this.store, brain: this.brain });
    this.governor.start();
    this.running = true; this.stopping = false;
    this.loopPromise = this.loop();
    logger.info('Cro AI engine started (in-process, MongoDB-backed).');
  }

  wake() { if (this.wakeFn) this.wakeFn(); }

  sleep(ms) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(this.timer); this.wakeFn = null; resolve(); };
      this.timer = setTimeout(done, ms);
      this.timer.unref?.();
      this.wakeFn = done;
    });
  }

  async loop() {
    while (!this.stopping) {
      let delay = this.cfg.pollSeconds * 1000;
      try {
        if (await this.service.processJobs(10)) delay = 0;
        else {
          const gate = this.governor.check();
          if (!gate.ok) {
            this.service.setPaused(gate.reason);
            this.backoff = Math.min(this.backoff * 2, 60000);
            delay = Math.max(delay, this.backoff);
          } else {
            this.service.setPaused('');
            this.backoff = this.cfg.stepPauseMs;
            const more = await this.service.backgroundStep();
            delay = more ? this.cfg.stepPauseMs : delay;
          }
        }
        if (this.now() - this.lastBeat >= this.cfg.heartbeatSeconds * 1000) { this.lastBeat = this.now(); await this.service.heartbeat(this.governor); }
      } catch (error) {
        logger.error('Cro AI loop error', error);
        this.service.lastError = { at: new Date(), message: `${error.name}: ${error.message}`.slice(0, 200) };
        delay = 10000;
      }
      if (delay > 0 && !this.stopping) await this.sleep(delay);
    }
  }

  async stop() {
    if (!this.running) return;
    this.stopping = true; this.wake();
    await Promise.race([this.loopPromise, new Promise((r) => setTimeout(r, 4000).unref?.())]);
    try { await this.service.checkpointIfDue({ force: this.brain.dirty }); await this.service.heartbeat(this.governor); } catch (error) { logger.warn('Cro AI final save failed', error); }
    this.governor.stop();
    this.running = false;
  }

  liveStatus() { return this.running ? this.service.liveStatus(this.governor) : null; }
}

let instance = null;
const getEngine = () => instance;
async function startEngine() {
  if (instance) return instance;
  instance = new CroEngine();
  try { await instance.start(); } catch (error) { instance = null; throw error; }
  return instance;
}
async function stopEngine() { const e = instance; instance = null; if (e) await e.stop(); }
const wakeEngine = () => instance?.wake();
const governorMiddleware = () => {
  // The middleware needs the live engine's governor; fall back to a no-op until the engine has started.
  return (req, res, next) => (instance ? instance.governor.middleware()(req, res, next) : next());
};

module.exports = { CroEngine, getEngine, startEngine, stopEngine, wakeEngine, governorMiddleware };
