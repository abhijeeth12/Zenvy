import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import jwt from 'jsonwebtoken';

// Set required test env vars before importing app/modules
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
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    order: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    restaurant: {
      findFirst: vi.fn(),
    },
  };
  return { prisma: mockPrisma };
});

import { buildApp } from '../app.js';
import { generateAccessToken, verifyAccessToken } from '../utils/token.js';
import { prisma } from '../config/database.js';

describe('Auth, JWT & RBAC Security', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('pins JWT verification to HS256 and rejects alg=none tokens', () => {
    const valid = generateAccessToken({ userId: 'user_1', role: 'USER' });
    const decoded = verifyAccessToken(valid);
    expect(decoded.userId).toBe('user_1');
    expect(decoded.role).toBe('USER');

    const unsignedToken = jwt.sign({ userId: 'attacker', role: 'ADMIN' }, '', { algorithm: 'none' as any });
    expect(() => verifyAccessToken(unsignedToken)).toThrow();
  });

  it('rejects unauthenticated requests to /api/v1/restaurants/ensure with 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/restaurants/ensure',
      payload: { name: 'Test', cuisine: 'Sushi' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects non-ADMIN users on /api/v1/restaurants/ensure with 403', async () => {
    const userToken = generateAccessToken({ userId: 'user_1', role: 'USER' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/restaurants/ensure',
      headers: { authorization: `Bearer ${userToken}` },
      payload: { name: 'Test', cuisine: 'Sushi' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('rejects unauthenticated requests to /api/v1/payments/verify with 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payments/verify',
      payload: {
        razorpay_order_id: 'order_123',
        razorpay_payment_id: 'pay_123',
        razorpay_signature: 'sig_123',
      },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects /api/v1/payments/verify when order belongs to another user (403)', async () => {
    const callerToken = generateAccessToken({ userId: 'user_A', role: 'USER' });
    (prisma.order.findFirst as any).mockResolvedValueOnce({
      id: 'ord_1',
      userId: 'user_B',
      paymentReference: 'order_rzp_1',
      paymentStatus: 'PENDING',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/payments/verify',
      headers: { authorization: `Bearer ${callerToken}` },
      payload: {
        razorpay_order_id: 'order_rzp_1',
        razorpay_payment_id: 'pay_123',
        razorpay_signature: 'deadbeef',
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('does not leak devToken in /api/v1/auth/forgot-password response', async () => {
    (prisma.user.findUnique as any).mockResolvedValueOnce({
      id: 'user_1',
      email: 'alice@example.com',
    });
    (prisma.user.update as any).mockResolvedValueOnce({});

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      payload: { email: 'alice@example.com' },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.devToken).toBeUndefined();
  });
});
