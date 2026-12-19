'use strict';
// Settings for the Cro AI engine, all read from environment variables. Defaults are tuned for a free
// Render instance (512 MB RAM, a fraction of one CPU) sharing a free MongoDB Atlas cluster: learning is slow,
// paced and bounded on purpose, and every limit can be raised with an env var on bigger hosting.
const int = (name, fallback, low = -Infinity, high = Infinity) => {
  const parsed = Number.parseInt(String(process.env[name] ?? '').trim(), 10);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(high, Math.max(low, value));
};
const flag = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  return ['1', 'true', 'on', 'yes'].includes(String(raw).trim().toLowerCase());
};

function load() {
  return {
    croEmail: (process.env.CRO_AI_EMAIL || '').trim().toLowerCase() || 'cro@crowdwide.ai',
    pollSeconds: int('CRO_AI_POLL_SECONDS', 5, 1, 300),
    learnEveryMinutes: int('CRO_AI_LEARN_EVERY_MINUTES', 10, 1, 1440),
    learnSlice: int('CRO_AI_LEARN_SLICE', 10, 1, 500),          // sources learned per slice
    learnColdStartMax: int('CRO_AI_LEARN_MAX', 2000, 0, 100000), // newest posts learned on a fresh database
    trainBatchSize: int('CRO_AI_TRAIN_BATCH_SIZE', 4, 1, 16),
    autopostHours: int('CRO_AI_AUTOPOST_HOURS', 24, 0, 24 * 30),
    autopublish: flag('CRO_AI_AUTOPUBLISH', false),             // Cro's own posts/polls skip admin approval when on
    maxReplyChars: int('CRO_AI_MAX_REPLY_CHARS', 1500, 200, 1900),
    maxJobAttempts: int('CRO_AI_MAX_JOB_ATTEMPTS', 3, 1, 10),
    learningJobAttempts: int('CRO_AI_LEARNING_JOB_ATTEMPTS', 3, 1, 10),
    // pacing
    stepPauseMs: int('CRO_AI_STEP_PAUSE_MS', 1500, 100, 60000),  // rest between background slices
    sliceBudgetMs: int('CRO_AI_SLICE_BUDGET_MS', 400, 50, 5000), // stop a slice early after this much wall time
    heartbeatSeconds: int('CRO_AI_HEARTBEAT_SECONDS', 20, 5, 300),
    checkpointMinutes: int('CRO_AI_CHECKPOINT_MINUTES', 5, 1, 120), // how often model weights are saved to MongoDB
    // resource guards
    maxLagMs: int('CRO_AI_MAX_LAG_MS', 150, 20, 5000),            // event-loop delay above this pauses background work
    memoryLimitMb: int('CRO_AI_MEMORY_LIMIT_MB', 400, 100, 16000),// RSS above this pauses background work
    maxInflight: int('CRO_AI_MAX_INFLIGHT', 6, 1, 1000),          // concurrent web requests above this pauses background work
    maxFacts: int('CRO_AI_MAX_FACTS', 60000, 1000, 5000000),
    maxPassages: int('CRO_AI_MAX_PASSAGES', 60000, 1000, 5000000),
    maxConcepts: int('CRO_AI_MAX_CONCEPTS', 100000, 1000, 5000000)
  };
}

module.exports = { load, int, flag };
