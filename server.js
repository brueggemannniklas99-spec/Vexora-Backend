'use strict';

const http = require('http');
const config = require('./src/config');
const logger = require('./src/utils/logger');
const db = require('./src/db/pool');
const { runMigrations } = require('./src/db/migrate');
const { ensureAdmin } = require('./src/services/adminBootstrap');
const catalogService = require('./src/services/catalogService');
const shopService = require('./src/services/shopService');
const matchmaker = require('./src/services/matchmaker');
const matchmakingConfig = require('./src/services/matchmakingConfig');
const { attachWebSocket } = require('./src/ws');
const { createApp } = require('./src/app');

async function main() {
  // Fail fast if PostgreSQL is not reachable.
  await db.query('SELECT 1');
  logger.info('Connected to PostgreSQL.');

  if (config.db.autoMigrate) {
    await runMigrations();
  }

  try {
    await ensureAdmin();
  } catch (err) {
    logger.error('Admin bootstrap failed (continuing):', err.message);
  }

  // Load data/cosmetics.json + data/shop.json into the database and pick the current shop.
  // A broken data file is logged clearly but does not stop the server from starting.
  try {
    await catalogService.syncFromFiles();
    await shopService.applyRotation();
  } catch (err) {
    logger.error(`Shop data could not be loaded: ${err.message}`);
  }

  // Fail fast with a clear message if data/matchmaking.json is broken.
  matchmakingConfig.get();

  const app = createApp();
  const httpServer = http.createServer(app);

  const websocket = attachWebSocket(httpServer);
  matchmaker.start();

  // Check once a minute whether the shop rotation period has ended.
  const rotationTimer = setInterval(() => {
    shopService.applyRotation().catch((err) => logger.error('Shop rotation failed:', err.message));
  }, 60 * 1000);
  rotationTimer.unref();

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.server.port, config.server.host, resolve);
  });
  logger.info(`Vexora backend listening on http://${config.server.host}:${config.server.port} (${config.env})`);

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down ...`);

    const forceExit = setTimeout(() => {
      logger.error('Forced shutdown after timeout.');
      process.exit(1);
    }, 10000);
    forceExit.unref();

    matchmaker.stop();
    websocket.close();

    httpServer.close(async () => {
      try {
        await db.close();
      } catch (err) {
        logger.error('Error closing database pool:', err);
      }
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection:', reason);
});

main().catch((err) => {
  logger.error('Failed to start server:', err);
  process.exit(1);
});
