import { createServer } from 'http';
import { buildApp } from './app.js';
import { env } from './config/env.js';
import { prisma } from './config/database.js';
import { initSocketIO } from './config/socket.js';
import { initChatGateway } from './modules/chat/chat.gateway.js';
import { logger } from './utils/logger.js';
import cron, { ScheduledTask } from 'node-cron';
import { checkBatchesAndOrders } from './scheduler.js';
import { startWorkers, stopWorkers } from './jobs/queue.js';

let appInstance: Awaited<ReturnType<typeof buildApp>> | null = null;
let ioInstance: ReturnType<typeof initSocketIO> | null = null;
let cronTask: ScheduledTask | null = null;
let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info({ signal }, 'Graceful shutdown initiated...');

  try {
    if (cronTask) {
      cronTask.stop();
      cronTask = null;
    }
    stopWorkers();

    if (ioInstance) {
      await new Promise<void>((resolve) => ioInstance!.close(() => resolve()));
    }

    if (appInstance) {
      await appInstance.close();
    }

    await prisma.$disconnect();
    logger.info('Graceful shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Error during graceful shutdown');
    process.exit(1);
  }
}

async function main() {
  try {
    const app = await buildApp();
    appInstance = app;

    await prisma.$connect();
    logger.info('✅ PostgreSQL connected');

    const httpServer = createServer(app.server);
    const io = initSocketIO(httpServer);
    ioInstance = io;
    initChatGateway(io);
    logger.info('✅ Socket.io initialized (In-Memory)');

    startWorkers();

    cronTask = cron.schedule('* * * * *', async () => {
      await checkBatchesAndOrders();
    });
    logger.info('✅ Background Scheduler initialized');

    await app.listen({ port: env.PORT, host: env.HOST });

    logger.info(`
  ╔══════════════════════════════════════════╗
  ║         🍣 Zenvy API Server             ║
  ║      (Redis-Free Architecture)           ║
  ║                                          ║
  ║   REST:   http://${env.HOST}:${env.PORT}/api/v1    ║
  ║   WS:     ws://${env.HOST}:${env.PORT}             ║
  ║   Health: http://${env.HOST}:${env.PORT}/api/v1/health ║
  ║   Env:    ${env.NODE_ENV}                     ║
  ╚══════════════════════════════════════════╝
    `);
  } catch (err) {
    logger.fatal(err, 'Failed to start server');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main();
