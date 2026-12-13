import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/zenvy_test';
process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'razorpay_unit_test_secret_value';

vi.mock('../config/database.js', () => {
  const mockPrisma = {
    $transaction: vi.fn(async (cb: any) => cb(mockPrisma)),
    batch: {
      findUnique: vi.fn(),
    },
    menuItem: {
      findMany: vi.fn(),
    },
    order: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    walletTransaction: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    batchParticipant: {
      upsert: vi.fn(),
    },
  };
  return { prisma: mockPrisma };
});

import { prisma } from '../config/database.js';
import { ordersService } from '../modules/orders/orders.service.js';
import { walletService } from '../modules/wallet/wallet.service.js';

describe('Orders & Wallet Atomic Concurrency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects WALLET order when atomic balance >= total guard matches 0 rows', async () => {
    (prisma.batch.findUnique as any).mockResolvedValueOnce({
      id: 'batch_1',
      restaurantId: 'rest_1',
      status: 'OPEN',
      closesAt: new Date(Date.now() + 60_000),
      soloDeliveryFee: new Prisma.Decimal('15.00'),
      _count: { participants: 2 },
    });
    (prisma.menuItem.findMany as any).mockResolvedValueOnce([
      { id: 'item_1', batchPrice: new Prisma.Decimal('20.00') },
    ]);
    (prisma.order.findFirst as any).mockResolvedValueOnce(null);
    (prisma.user.findUnique as any).mockResolvedValueOnce({
      id: 'user_1',
      displayName: 'Alice',
      walletBalance: new Prisma.Decimal('5.00'),
    });
    (prisma.user.updateMany as any).mockResolvedValueOnce({ count: 0 });

    await expect(
      ordersService.create('user_1', {
        batchId: 'batch_1',
        items: [{ menuItemId: 'item_1', quantity: 1 }],
        driverTip: 0,
        paymentMethod: 'WALLET',
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INSUFFICIENT_FUNDS' });
  });

  it('rejects wallet addFunds on invalid Razorpay signature', async () => {
    await expect(
      walletService.addFunds('user_1', {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'bad_signature',
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_SIGNATURE' });
  });

  it('credits wallet using server-side pending WalletTransaction amount only', async () => {
    const orderId = 'order_rzp_topup_1';
    const paymentId = 'pay_rzp_1';
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    (prisma.walletTransaction.findFirst as any).mockResolvedValueOnce({
      id: 'wtx_1',
      userId: 'user_1',
      amount: new Prisma.Decimal('50.00'),
      status: 'PENDING',
      type: 'CREDIT',
      referenceId: orderId,
    });
    (prisma.walletTransaction.updateMany as any).mockResolvedValueOnce({ count: 1 });
    (prisma.user.update as any).mockResolvedValueOnce({
      walletBalance: new Prisma.Decimal('150.00'),
    });
    (prisma.walletTransaction.update as any).mockResolvedValueOnce({});

    const res = await walletService.addFunds('user_1', {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: sig,
    });

    expect(res.walletBalance).toBe(150);
  });
});
