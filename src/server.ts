import { Server } from 'http';
import { config } from './config/environment'; // loads + validates .env first
import { connectDatabase, closeDatabase } from './config/database';
import './models';
import { createApp } from './app';
import { logger } from './utils';

let server: Server | undefined;
let shuttingDown = false;

const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down gracefully...`);

  const forceExit = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
  forceExit.unref();

  try {
    // A server that failed to start (e.g. port in use) was never listening; close() would throw ERR_SERVER_NOT_RUNNING.
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server!.close((err) => (err ? reject(err) : resolve())),
      );
      logger.info('HTTP server closed');
    }
    await closeDatabase();
  } catch (error) {
    logger.error('Error during shutdown', error);
    exitCode = 1;
  }
  process.exit(exitCode);
};

const bootstrap = async (): Promise<void> => {
  await connectDatabase();

  const app = createApp();
  server = app.listen(config.port, () => {
    logger.info(`Server running on http://localhost:${config.port} [${config.nodeEnv}]`);
  });
  // Drop clients that send headers / bodies too slowly (Slowloris-style attacks) instead of holding sockets open.
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      logger.error(
        `Port ${config.port} is already in use. Stop the other process (find it with: lsof -i :${config.port}) or set PORT in .env.`,
      );
    } else {
      logger.error('HTTP server error', error);
    }
    void shutdown('server error', 1);
  });
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason);
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', error);
  void shutdown('uncaughtException', 1);
});

bootstrap().catch((error) => {
  logger.error('Failed to start server', error);
  process.exit(1);
});
