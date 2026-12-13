import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { paymentsService } from '../../utils/razorpay.js';
import { fromMinorUnits, toMinorUnits } from '../../utils/money.js';
import { recordAuditEvent } from '../../utils/audit.js';
import type { AddFundsInput } from './wallet.schema.js';

export class WalletService {
  async getWallet(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        walletBalance: true,
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!user) {
      throw { statusCode: 404, code: 'NOT_FOUND', message: 'User not found' };
    }

    return {
      walletBalance: Number(user.walletBalance),
      transactions: user.transactions.map((tx) => ({
        ...tx,
        amount: Number(tx.amount),
        balanceAfter: tx.balanceAfter !== null ? Number(tx.balanceAfter) : null,
      })),
    };
  }

  async createTopUpOrder(userId: string, amount: number, idempotencyKey?: string) {
    const key = idempotencyKey || `topup_${userId}_${crypto.randomUUID()}`;
    const existing = await prisma.walletTransaction.findUnique({
      where: { idempotencyKey: key },
    });

    if (existing) {
      return {
        transactionId: existing.id,
        razorpayOrderId: existing.referenceId,
        amount: Number(existing.amount),
      };
    }

    const amountMinor = toMinorUnits(amount);
    const cleanAmount = fromMinorUnits(amountMinor);
    const receiptId = `w_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const razorpayOrder = await paymentsService.createPaymentOrder(cleanAmount, receiptId, {
      userId,
      purpose: 'WALLET_TOPUP',
    });

    const txRecord = await prisma.walletTransaction.create({
      data: {
        userId,
        amount: new Prisma.Decimal(cleanAmount.toFixed(2)),
        type: 'CREDIT',
        status: 'PENDING',
        description: 'Wallet top-up initiated',
        referenceId: razorpayOrder.id,
        idempotencyKey: key,
      },
    });

    return {
      transactionId: txRecord.id,
      razorpayOrderId: razorpayOrder.id,
      amount: cleanAmount,
    };
  }

  async addFunds(userId: string, input: AddFundsInput) {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, idempotencyKey } = input;

    const isValid = paymentsService.verifySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature);
    if (!isValid) {
      throw { statusCode: 400, code: 'INVALID_SIGNATURE', message: 'Invalid payment signature' };
    }

    const result = await prisma.$transaction(async (tx) => {
      // Look up server-recorded pending transaction by referenceId; never trust client-supplied amounts
      const pendingTx = await tx.walletTransaction.findFirst({
        where: {
          userId,
          referenceId: razorpay_order_id,
          type: 'CREDIT',
        },
      });

      if (!pendingTx) {
        throw { statusCode: 404, code: 'NOT_FOUND', message: 'Top-up transaction not found' };
      }

      if (pendingTx.status === 'COMPLETED') {
        const currentUser = await tx.user.findUnique({
          where: { id: userId },
          select: { walletBalance: true },
        });
        return {
          walletBalance: Number(currentUser?.walletBalance ?? 0),
          creditedAmount: Number(pendingTx.amount),
          alreadyProcessed: true,
        };
      }

      if (pendingTx.status !== 'PENDING') {
        throw { statusCode: 409, code: 'INVALID_STATE', message: 'Transaction cannot be completed' };
      }

      // Atomic conditional transition from PENDING -> COMPLETED
      const claimed = await tx.walletTransaction.updateMany({
        where: { id: pendingTx.id, status: 'PENDING' },
        data: {
          status: 'COMPLETED',
          description: `Wallet top-up (${razorpay_payment_id})`,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      });

      if (claimed.count === 0) {
        const currentUser = await tx.user.findUnique({
          where: { id: userId },
          select: { walletBalance: true },
        });
        return {
          walletBalance: Number(currentUser?.walletBalance ?? 0),
          creditedAmount: Number(pendingTx.amount),
          alreadyProcessed: true,
        };
      }

      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { walletBalance: { increment: pendingTx.amount } },
        select: { walletBalance: true },
      });

      await tx.walletTransaction.update({
        where: { id: pendingTx.id },
        data: { balanceAfter: updatedUser.walletBalance },
      });

      return {
        walletBalance: Number(updatedUser.walletBalance),
        creditedAmount: Number(pendingTx.amount),
        alreadyProcessed: false,
      };
    });

    if (!result.alreadyProcessed) {
      recordAuditEvent({
        actorId: userId,
        action: 'WALLET_CREDITED',
        targetType: 'User',
        targetId: userId,
        metadata: { amount: result.creditedAmount, razorpayOrderId: razorpay_order_id },
      });
    }

    return {
      message: `Successfully added $${result.creditedAmount.toFixed(2)} to your wallet.`,
      walletBalance: result.walletBalance,
    };
  }
}

export const walletService = new WalletService();
