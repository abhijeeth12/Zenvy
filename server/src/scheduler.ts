import { prisma } from './config/database.js';
import { logger } from './utils/logger.js';
import { paymentsService } from './utils/razorpay.js';
import { env } from './config/env.js';

const BATCH_SCAN_LIMIT = 100;

export async function checkBatchesAndOrders() {
  const now = new Date();
  logger.debug({ at: now.toISOString() }, '[cron] Checking batches and orders');

  try {
    // 1. LOCK PHASE: Find OPEN batches where lockAt is in the past
    const lockableBatches = await prisma.batch.findMany({
      where: {
        status: 'OPEN',
        lockAt: { lte: now },
      },
      take: BATCH_SCAN_LIMIT,
      orderBy: { lockAt: 'asc' },
    });

    for (const batch of lockableBatches) {
      const updated = await prisma.batch.updateMany({
        where: { id: batch.id, status: 'OPEN' },
        data: { status: 'LOCKED' },
      });
      if (updated.count > 0) {
        logger.info({ batchId: batch.id }, '[cron] Locked batch');
      }
    }

    // 2. TIMEOUT / CLOSED PHASE: Find LOCKED or OPEN batches where closesAt is in the past
    const closableBatches = await prisma.batch.findMany({
      where: {
        status: { in: ['OPEN', 'LOCKED'] },
        closesAt: { lte: now },
      },
      take: BATCH_SCAN_LIMIT,
      orderBy: { closesAt: 'asc' },
      include: {
        orders: {
          where: { paymentStatus: 'AUTHORIZED' },
        },
      },
    });

    for (const batch of closableBatches) {
      await prisma.$transaction(async (tx) => {
        // Idempotent guard: only claim batches still in OPEN or LOCKED
        const claimed = await tx.batch.updateMany({
          where: { id: batch.id, status: { in: ['OPEN', 'LOCKED'] } },
          data: { status: 'CLOSED' },
        });
        if (claimed.count === 0) return;

        for (const order of batch.orders) {
          if (order.paymentMethod === 'WALLET') {
            // Atomic conditional balance deduction with balance >= total guard
            const deducted = await tx.user.updateMany({
              where: {
                id: order.userId,
                walletBalance: { gte: order.total },
              },
              data: { walletBalance: { decrement: order.total } },
            });

            if (deducted.count === 0) {
              await tx.order.update({
                where: { id: order.id },
                data: { paymentStatus: 'FAILED', status: 'CANCELLED' },
              });
              logger.warn({ orderId: order.id, userId: order.userId }, '[cron] Insufficient wallet balance; order cancelled');
              continue;
            }

            const updatedUser = await tx.user.findUnique({
              where: { id: order.userId },
              select: { walletBalance: true },
            });

            await tx.walletTransaction.create({
              data: {
                userId: order.userId,
                amount: order.total,
                balanceAfter: updatedUser?.walletBalance ?? null,
                type: 'DEBIT',
                status: 'COMPLETED',
                description: `Payment for Batch ${batch.id}`,
                referenceId: order.id,
                idempotencyKey: `cron_debit_${order.id}`,
              },
            });

            await tx.order.update({
              where: { id: order.id },
              data: { paymentStatus: 'PAID', status: 'CONFIRMED' },
            });
            logger.info({ orderId: order.id, userId: order.userId }, '[cron] Processed WALLET order');
          } else if (order.paymentMethod === 'COD') {
            await tx.order.update({
              where: { id: order.id },
              data: { paymentStatus: 'PAID', status: 'CONFIRMED' },
            });
            logger.info({ orderId: order.id }, '[cron] Confirmed COD order');
          }
        }
      });
    }

    // 3. RECONCILIATION PHASE: Reconcile stale PENDING Razorpay orders (>15m old)
    if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
      await reconcilePendingPayments(now);
    }
  } catch (error) {
    logger.error({ err: error }, '[cron] Error processing batches and orders');
  }
}

export async function reconcilePendingPayments(now = new Date()) {
  const fifteenMinutesAgo = new Date(now.getTime() - 15 * 60 * 1000);
  const staleOrders = await prisma.order.findMany({
    where: {
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      paymentReference: { not: null },
      createdAt: { lte: fifteenMinutesAgo },
    },
    take: 50,
    orderBy: { createdAt: 'asc' },
  });

  for (const order of staleOrders) {
    if (!order.paymentReference) continue;
    try {
      const providerOrder = await paymentsService.fetchOrder(order.paymentReference);
      if (providerOrder.status === 'paid') {
        await prisma.order.updateMany({
          where: { id: order.id, paymentStatus: 'PENDING' },
          data: { paymentStatus: 'PAID' },
        });
        logger.info({ orderId: order.id, razorpayOrderId: order.paymentReference }, '[recon] Reconciled order to PAID');
      } else if (providerOrder.status === 'attempted' || providerOrder.status === 'created') {
        // Still pending at provider; leave until expired or paid
        continue;
      }
    } catch (err) {
      logger.error({ err, orderId: order.id }, '[recon] Failed to reconcile pending Razorpay order');
    }
  }
}
