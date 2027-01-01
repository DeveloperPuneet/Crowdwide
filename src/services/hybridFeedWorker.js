const cron = require('node-cron');
const { collectExternalFeeds, getHybridComposition } = require('./hybridFeed');
const logger = require('./logger');

let task = null;

async function runHybridFeedCycle() {
  const [sources, composition] = await Promise.all([
    collectExternalFeeds(),
    getHybridComposition({ force: true })
  ]);
  logger.info('Hybrid feed cycle completed.', {
    sources,
    internalShare: composition.internalShare,
    externalShare: composition.externalShare,
    activity: composition.activity
  });
  return { sources, composition };
}

function startHybridFeedWorker() {
  if (task) return task;
  const timezone = process.env.TZ || 'UTC';
  // Collection every 15 minutes; composition is smoothed in 3-point steps.
  task = cron.schedule('*/15 * * * *', () => {
    runHybridFeedCycle().catch((error) => logger.error('Hybrid feed cycle failed', error));
  }, { timezone });
  runHybridFeedCycle().catch((error) => logger.warn('Initial hybrid feed cycle failed', error));
  logger.info(`Hybrid feed worker started (every 30 minutes; ${timezone}).`);
  return task;
}

function stopHybridFeedWorker() {
  if (!task) return;
  task.stop();
  task = null;
}

module.exports = { runHybridFeedCycle, startHybridFeedWorker, stopHybridFeedWorker };
