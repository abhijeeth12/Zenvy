import { prisma } from '../config/database.js';
import { notificationsService } from '../modules/notifications/notifications.service.js';
import { logger } from '../utils/logger.js';

const MAX_RETRIES = 3;
const activeTimers = new Map<string, NodeJS.Timeout>();
const deadLetterJobs: Array<{ batchId: string; error: string; failedAt: string }> = [];

async function executeBatchClosure(batchId: string, attempt = 1): Promise<void> {
  try {
    logger.info({ batchId, attempt }, 'Auto-closing batch');

    const batch = await prisma.batch.findUnique({
      where: { id: batchId },
      include: {
        participants: { select: { userId: true } },
        restaurant: { select: { name: true } },
      },
    });

    if (!batch || batch.status !== 'OPEN') return;

    const claimed = await prisma.batch.updateMany({
      where: { id: batchId, status: 'OPEN' },
      data: { status: 'CLOSED' },
    });
    if (claimed.count === 0) return;

    await prisma.order.updateMany({
      where: { batchId, status: 'PENDING' },
      data: { status: 'CONFIRMED' },
    });

    for (const p of batch.participants) {
      try {
        await notificationsService.create(
          p.userId,
          'BATCH_CLOSED',
          'Batch Closed',
          `The ${batch.restaurant.name} batch has closed. Your order is being processed.`,
          { batchId }
        );
      } catch (err) {
        logger.error({ err, userId: p.userId, batchId }, 'Failed to notify participant on batch closure');
      }
    }
  } catch (err: any) {
    if (attempt < MAX_RETRIES) {
      const backoffMs = 500 * 2 ** (attempt - 1);
      logger.warn({ err, batchId, attempt, backoffMs }, 'Batch closure attempt failed; retrying');
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      return executeBatchClosure(batchId, attempt + 1);
    }

    const message = err instanceof Error ? err.message : String(err);
    deadLetterJobs.push({ batchId, error: message, failedAt: new Date().toISOString() });
    logger.error({ err, batchId, deadLetter: true }, 'Batch closure exhausted retries and moved to DLQ');
  } finally {
    activeTimers.delete(batchId);
  }
}

export function startWorkers() {
  logger.info('✅ Background processing (In-Process) active');
}

export function stopWorkers() {
  for (const timer of activeTimers.values()) {
    clearTimeout(timer);
  }
  activeTimers.clear();
  logger.info('Cleared in-process batch closure timers');
}

export function getDeadLetterJobs() {
  return [...deadLetterJobs];
}

// Schedule a batch to auto-close at its closesAt time (tracked for clean shutdown)
export async function scheduleBatchClosure(batchId: string, closesAt: Date) {
  const existing = activeTimers.get(batchId);
  if (existing) {
    clearTimeout(existing);
    activeTimers.delete(batchId);
  }

  const delay = closesAt.getTime() - Date.now();
  if (delay <= 0) {
    await executeBatchClosure(batchId);
    return;
  }

  logger.debug({ batchId, delaySeconds: Math.round(delay / 1000) }, 'Scheduled batch closure via timeout');

  const timer = setTimeout(() => {
    void executeBatchClosure(batchId).catch((err) => {
      logger.error({ err, batchId }, 'Unhandled error in scheduled batch closure');
    });
  }, delay);

  timer.unref();
  activeTimers.set(batchId, timer);
}
