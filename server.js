require('dotenv').config();
const logger = require('./src/services/logger');

const createApp = require('./src/app');
const connectDatabase = require('./src/config/database');
const { startPublicationWorker } = require('./src/services/publicationWorker');
const { startNewsletterWorker, stopNewsletterWorker } = require('./src/services/newsletterWorker');
const { verifyMailConfig } = require('./src/services/mailer');
const { startKeepAlive, stopKeepAlive } = require('./src/services/keepAlive');
const { startPostSearchIndexing } = require('./src/services/postSearch');
const { startMaintenanceWorker, stopMaintenanceWorker } = require('./src/services/maintenance');
const { startReengagementWorker, stopReengagementWorker } = require('./src/services/reengagement');
const { startLifecycleWorker, stopLifecycleWorker } = require('./src/services/lifecycle');

const port = process.env.PORT || 3000;
const app = createApp({ port });
const server = app.listen(port, () => logger.info(`Crowdwide is live at http://localhost:${port}`));
startKeepAlive();

process.on('unhandledRejection', (reason) => logger.error('Unhandled promise rejection', reason instanceof Error ? reason : { reason: String(reason) }));

const shutdown = () => {
  stopKeepAlive(); stopNewsletterWorker(); stopMaintenanceWorker(); stopReengagementWorker(); stopLifecycleWorker(); require('./src/services/events').stopEventWorker();
  setTimeout(() => process.exit(0), 9000).unref();
  server.close(() => process.exit(0));
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

let servicesStarted = false;
async function initializeDatabaseServices() {
  if (!process.env.MONGODB_URI) {
    logger.warn('MONGODB_URI is not set. Serving public pages with database features disabled.');
    return;
  }

  try {
    await connectDatabase();
    await require('./src/services/legacyCleanup').removeWideWaveData();
    // Permanently clear previously collected third-party feed metadata.
    await require('mongoose').connection.collection('externalfeeditems').deleteMany({});
    await require('./src/models/User').updateMany({}, { $unset: { newsletterSentExternalItems: 1 } });
    await require('./src/services/articleTypeMigration').convertShortPublishedArticles();
    await require('./src/services/passwordAudit').flagPasswordlessAccounts().catch((error) => logger.warn('Password audit failed', error));
    require('./src/middleware/botGuard').init();
    if (!servicesStarted) {
      startPostSearchIndexing();
      startPublicationWorker();
      startNewsletterWorker();
      startMaintenanceWorker();
      startReengagementWorker();
      startLifecycleWorker();
      require('./src/services/events').startEventWorker();
      servicesStarted = true;
    }
  } catch (error) {
    logger.error('Database-backed services could not start; retrying in 15 seconds.', error);
    setTimeout(initializeDatabaseServices, 15000).unref();
  }
}

initializeDatabaseServices();

// Tell the operator up front whether email will actually work, instead of
// leaving them to discover it when the first verification code never
// arrives. Runs in the background so it can never delay startup.
verifyMailConfig().then((result) => {
  if (result.ok) logger.info(`Mail is ready via ${result.transport}.`);
  else logger.warn(`Mail is NOT working (${result.transport}): ${result.detail}`);
}).catch((error) => logger.warn('Could not check mail configuration', error));
