import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'crypto';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/zenvy_test';
process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'razorpay_unit_test_secret_value';
process.env.RAZORPAY_WEBHOOK_SECRET = 'razorpay_webhook_unit_test_secret';

vi.mock('../config/database.js', () => {
  const mockPrisma = {
    $queryRaw: vi.fn().mockResolvedValue([1]),
    $connect: vi.fn().mockResolvedValue(undefined),
    $disconnect: vi.fn().mockResolvedValue(undefined),
    $transaction: vi.fn(async (cb: any) => cb(mockPrisma)),
    webhookEvent: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    order: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  return { prisma: mockPrisma };
});

import { buildApp } from '../app.js';
import { prisma } from '../config/database.js';
import { paymentsService } from '../utils/razorpay.js';
import { toMinorUnits, fromMinorUnits, divideMinorUnitsEvenly } from '../utils/money.js';

describe('Payments, Webhooks & Monetary Precision', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('performs exact integer minor-unit arithmetic without float drift', () => {
    expect(toMinorUnits(0.1) + toMinorUnits(0.2)).toBe(30);
    expect(fromMinorUnits(toMinorUnits(0.1) + toMinorUnits(0.2))).toBe(0.3);
    expect(divideMinorUnitsEvenly(1500, 3)).toBe(500);
    expect(fromMinorUnits(divideMinorUnitsEvenly(1000, 3))).toBe(3.33);
  });

  it('verifies Razorpay signatures with constant-time comparison and rejects tampered ones', () => {
    const orderId = 'order_abc';
    const paymentId = 'pay_xyz';
    const validSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    expect(paymentsService.verifySignature(orderId, paymentId, validSig)).toBe(true);
    expect(paymentsService.verifySignature(orderId, paymentId, '00'.repeat(32))).toBe(false);
    expect(paymentsService.verifySignature(orderId, paymentId, 'short')).toBe(false);
  });

  it('rejects /api/v1/payments/webhook with invalid signature (401)', async () => {
    const payload = JSON.stringify({
      event: 'order.paid',
      created_at: Math.floor(Date.now() / 1000),
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': 'invalid_sig',
      },
      payload,
    });

    expect(res.statusCode).toBe(401);
  });

  it('rejects stale /api/v1/payments/webhook events outside 300s replay window (400)', async () => {
    const stalePayload = JSON.stringify({
      event: 'order.paid',
      created_at: Math.floor(Date.now() / 1000) - 600,
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } },
    });
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(stalePayload)
      .digest('hex');

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': sig,
      },
      payload: stalePayload,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('STALE_WEBHOOK');
  });

  it('deduplicates repeated webhook events and processes valid ones idempotently', async () => {
    const bodyStr = JSON.stringify({
      event: 'order.paid',
      created_at: Math.floor(Date.now() / 1000),
      payload: { payment: { entity: { id: 'pay_99', order_id: 'order_99' } } },
    });
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(bodyStr)
      .digest('hex');

    // First delivery: not seen before
    (prisma.webhookEvent.findUnique as any).mockResolvedValueOnce(null);
    (prisma.webhookEvent.create as any).mockResolvedValueOnce({ id: 'we_1' });
    (prisma.order.updateMany as any).mockResolvedValueOnce({ count: 1 });

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': 'evt_unique_99',
      },
      payload: bodyStr,
    });
    expect(first.statusCode).toBe(200);
    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);

    // Duplicate delivery: already recorded in webhookEvent
    (prisma.webhookEvent.findUnique as any).mockResolvedValueOnce({ id: 'we_1', eventId: 'evt_unique_99' });

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': sig,
        'x-razorpay-event-id': 'evt_unique_99',
      },
      payload: bodyStr,
    });
    expect(second.statusCode).toBe(200);
    // updateMany was NOT called a second time
    expect(prisma.order.updateMany).toHaveBeenCalledTimes(1);
  });
});
