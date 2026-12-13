import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import type { CreateOrderInput } from './orders.schema.js';
import { paymentsService } from '../../utils/razorpay.js';
import { divideMinorUnitsEvenly, fromMinorUnits, toMinorUnits } from '../../utils/money.js';
import { recordAuditEvent } from '../../utils/audit.js';
import { logger } from '../../utils/logger.js';

export class OrdersService {
  async create(userId: string, input: CreateOrderInput) {
    const { batchId, items, driverTip, paymentMethod } = input;

    const batch = await prisma.batch.findUnique({
      where: { id: batchId },
      include: { _count: { select: { participants: true } } },
    });

    if (!batch) {
      throw { statusCode: 404, code: 'NOT_FOUND', message: 'Batch not found' };
    }

    if (batch.status !== 'OPEN') {
      throw { statusCode: 400, code: 'BATCH_CLOSED', message: 'This batch is no longer accepting orders' };
    }

    if (batch.closesAt < new Date()) {
      throw { statusCode: 400, code: 'BATCH_EXPIRED', message: 'This batch has expired' };
    }

    // Fetch and validate menu items
    const menuItemIds = items.map((i) => i.menuItemId);
    const menuItems = await prisma.menuItem.findMany({
      where: {
        id: { in: menuItemIds },
        restaurantId: batch.restaurantId,
        isAvailable: true,
      },
    });

    if (menuItems.length !== menuItemIds.length) {
      throw { statusCode: 400, code: 'INVALID_ITEMS', message: 'One or more menu items are invalid or unavailable' };
    }

    // Exact integer minor-unit (paise/cents) calculations
    let subtotalMinor = 0;
    const orderItems = items.map((item) => {
      const menuItem = menuItems.find((m) => m.id === item.menuItemId)!;
      const unitMinor = toMinorUnits(menuItem.batchPrice);
      subtotalMinor += unitMinor * item.quantity;
      return {
        menuItemId: item.menuItemId,
        quantity: item.quantity,
        unitPrice: menuItem.batchPrice,
      };
    });

    const participantCount = batch._count.participants;
    const soloFeeMinor = toMinorUnits(batch.soloDeliveryFee);
    const deliveryFeeShareMinor =
      participantCount > 0 ? divideMinorUnitsEvenly(soloFeeMinor, participantCount) : soloFeeMinor;
    const driverTipMinor = toMinorUnits(driverTip);
    const totalMinor = subtotalMinor + deliveryFeeShareMinor + driverTipMinor;

    const subtotalDecimal = new Prisma.Decimal(fromMinorUnits(subtotalMinor).toFixed(2));
    const deliveryShareDecimal = new Prisma.Decimal(fromMinorUnits(deliveryFeeShareMinor).toFixed(2));
    const driverTipDecimal = new Prisma.Decimal(fromMinorUnits(driverTipMinor).toFixed(2));
    const totalDecimal = new Prisma.Decimal(fromMinorUnits(totalMinor).toFixed(2));

    // Create order & handle atomic wallet deduction inside transaction
    let order = await prisma.$transaction(async (tx) => {
      const existingOrder = await tx.order.findFirst({
        where: { userId, batchId, status: { not: 'CANCELLED' } },
      });

      if (existingOrder) {
        throw { statusCode: 409, code: 'ORDER_EXISTS', message: 'You already have an active order in this batch' };
      }

      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) {
        throw { statusCode: 404, code: 'NOT_FOUND', message: 'User not found' };
      }

      if (paymentMethod === 'WALLET') {
        const deducted = await tx.user.updateMany({
          where: {
            id: userId,
            walletBalance: { gte: totalDecimal },
          },
          data: {
            walletBalance: { decrement: totalDecimal },
          },
        });

        if (deducted.count === 0) {
          throw {
            statusCode: 400,
            code: 'INSUFFICIENT_FUNDS',
            message: 'Insufficient wallet balance. Please add funds.',
          };
        }
      }

      const newOrder = await tx.order.create({
        data: {
          userId,
          batchId,
          subtotal: subtotalDecimal,
          deliveryFeeShare: deliveryShareDecimal,
          driverTip: driverTipDecimal,
          total: totalDecimal,
          paymentMethod,
          paymentStatus:
            paymentMethod === 'WALLET'
              ? 'PAID'
              : paymentMethod === 'COD'
              ? 'AUTHORIZED'
              : 'PENDING',
          items: {
            create: orderItems,
          },
        },
        include: {
          items: {
            include: {
              menuItem: { select: { name: true, category: true } },
            },
          },
        },
      });

      if (paymentMethod === 'WALLET') {
        const updatedUser = await tx.user.findUnique({
          where: { id: userId },
          select: { walletBalance: true },
        });

        await tx.walletTransaction.create({
          data: {
            userId,
            amount: totalDecimal,
            balanceAfter: updatedUser?.walletBalance ?? null,
            type: 'DEBIT',
            status: 'COMPLETED',
            description: `Order payment for Batch ${batchId}`,
            referenceId: newOrder.id,
            idempotencyKey: `order_debit_${newOrder.id}`,
          },
        });
      }

      await tx.batchParticipant.upsert({
        where: { userId_batchId: { userId, batchId } },
        create: { userId, batchId, alias: user.displayName.split(' ')[0] },
        update: {},
      });

      return newOrder;
    });

    let razorpayOrderId: string | undefined;
    if (paymentMethod === 'RAZORPAY') {
      const paymentOrder = await paymentsService.createPaymentOrder(
        fromMinorUnits(totalMinor),
        order.id,
        { userId }
      );
      order = await prisma.order.update({
        where: { id: order.id },
        data: { paymentReference: paymentOrder.id },
        include: {
          items: {
            include: { menuItem: { select: { name: true, category: true } } },
          },
        },
      });
      razorpayOrderId = paymentOrder.id;
    }

    const savings = fromMinorUnits(soloFeeMinor - deliveryFeeShareMinor);

    return {
      ...order,
      subtotal: Number(order.subtotal),
      deliveryFeeShare: Number(order.deliveryFeeShare),
      driverTip: Number(order.driverTip),
      total: Number(order.total),
      razorpayOrderId,
      savings,
    };
  }

  async getById(userId: string, orderId: string) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            menuItem: { select: { name: true, category: true, imageUrl: true } },
          },
        },
        batch: {
          select: {
            id: true,
            status: true,
            soloDeliveryFee: true,
            restaurant: { select: { name: true, imageUrl: true } },
          },
        },
      },
    });

    if (!order) {
      throw { statusCode: 404, code: 'NOT_FOUND', message: 'Order not found' };
    }

    if (order.userId !== userId) {
      throw { statusCode: 403, code: 'FORBIDDEN', message: 'You can only view your own orders' };
    }

    return order;
  }

  async getMyOrders(userId: string, limit = 50) {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    return prisma.order.findMany({
      where: { userId },
      take: safeLimit,
      include: {
        batch: {
          select: {
            id: true,
            status: true,
            restaurant: { select: { name: true, imageUrl: true } },
          },
        },
        _count: { select: { items: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async cancel(userId: string, orderId: string) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { batch: true },
    });

    if (!order) {
      throw { statusCode: 404, code: 'NOT_FOUND', message: 'Order not found' };
    }

    if (order.userId !== userId) {
      throw { statusCode: 403, code: 'FORBIDDEN', message: 'You can only cancel your own orders' };
    }

    if (order.status !== 'PENDING') {
      throw { statusCode: 400, code: 'CANNOT_CANCEL', message: 'Only pending orders can be cancelled' };
    }

    if (order.batch.lockAt < new Date()) {
      throw { statusCode: 400, code: 'BATCH_LOCKED', message: 'Cannot cancel order after batch lock time (<=5 mins remaining)' };
    }

    const cancelledOrder = await prisma.$transaction(async (tx) => {
      // Guarded atomic transition from PENDING -> CANCELLED
      const updated = await tx.order.updateMany({
        where: { id: orderId, userId, status: 'PENDING' },
        data: {
          status: 'CANCELLED',
          ...(order.paymentStatus === 'PAID' ? { paymentStatus: 'REFUNDED' } : {}),
        },
      });

      if (updated.count === 0) {
        throw { statusCode: 409, code: 'CANNOT_CANCEL', message: 'Order could not be cancelled' };
      }

      // Idempotent wallet refund if paid via WALLET
      if (order.paymentMethod === 'WALLET' && order.paymentStatus === 'PAID') {
        const refundKey = `order_refund_${order.id}`;
        const existingRefund = await tx.walletTransaction.findUnique({
          where: { idempotencyKey: refundKey },
        });

        if (!existingRefund) {
          const refundedUser = await tx.user.update({
            where: { id: userId },
            data: { walletBalance: { increment: order.total } },
            select: { walletBalance: true },
          });

          await tx.walletTransaction.create({
            data: {
              userId,
              amount: order.total,
              balanceAfter: refundedUser.walletBalance,
              type: 'CREDIT',
              status: 'COMPLETED',
              description: `Refund for cancelled order ${order.id}`,
              referenceId: order.id,
              idempotencyKey: refundKey,
            },
          });
        }
      }

      return tx.order.findUnique({ where: { id: orderId } });
    });

    if (order.paymentStatus === 'PAID') {
      recordAuditEvent({
        actorId: userId,
        action: 'ORDER_CANCELLED_AND_REFUNDED',
        targetType: 'Order',
        targetId: order.id,
        metadata: { paymentMethod: order.paymentMethod, amount: Number(order.total) },
      });
      logger.info({ orderId: order.id, userId }, 'Cancelled paid order and recorded refund');
    }

    return cancelledOrder;
  }
}

export const ordersService = new OrdersService();
