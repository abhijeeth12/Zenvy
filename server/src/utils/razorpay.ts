import Razorpay from 'razorpay';
import crypto from 'crypto';
import { env } from '../config/env.js';
import { CircuitBreaker, withRetry } from './resilience.js';
import { toMinorUnits } from './money.js';

let razorpayInstance: Razorpay | null = null;

function getRazorpayClient(): Razorpay {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw {
      statusCode: 503,
      code: 'PAYMENT_PROVIDER_UNCONFIGURED',
      message: 'Razorpay credentials are not configured',
    };
  }
  if (!razorpayInstance) {
    razorpayInstance = new Razorpay({
      key_id: env.RAZORPAY_KEY_ID,
      key_secret: env.RAZORPAY_KEY_SECRET,
    });
  }
  return razorpayInstance;
}

const razorpayBreaker = new CircuitBreaker({
  name: 'razorpay',
  failureThreshold: 5,
  resetTimeoutMs: 30_000,
  callTimeoutMs: 10_000,
});

function timingSafeHexEqual(expectedHex: string, actualHex: string): boolean {
  if (typeof expectedHex !== 'string' || typeof actualHex !== 'string') return false;
  if (expectedHex.length !== actualHex.length || expectedHex.length === 0) return false;
  try {
    const a = Buffer.from(expectedHex, 'hex');
    const b = Buffer.from(actualHex, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export const paymentsService = {
  async createPaymentOrder(amount: number | string, receiptId: string, metadata: Record<string, string>) {
    const client = getRazorpayClient();
    const amountInPaise = toMinorUnits(amount);

    return await razorpayBreaker.execute(() =>
      withRetry(
        () =>
          client.orders.create({
            amount: amountInPaise,
            currency: 'INR',
            receipt: receiptId,
            notes: {
              ...metadata,
              idempotencyKey: `order_${receiptId}`,
            },
          }),
        { maxAttempts: 3, baseDelayMs: 250 }
      )
    );
  },

  async fetchOrder(razorpayOrderId: string) {
    const client = getRazorpayClient();
    return await razorpayBreaker.execute(() =>
      withRetry(() => client.orders.fetch(razorpayOrderId), { maxAttempts: 2, baseDelayMs: 200 })
    );
  },

  async refundPayment(paymentId: string, amount: number | string, idempotencyKey: string) {
    const client = getRazorpayClient();
    const amountInPaise = toMinorUnits(amount);
    return await razorpayBreaker.execute(() =>
      withRetry(
        () =>
          client.payments.refund(paymentId, {
            amount: amountInPaise,
            notes: { idempotencyKey },
          }),
        { maxAttempts: 2, baseDelayMs: 250 }
      )
    );
  },

  verifySignature(orderId: string, paymentId: string, signature: string): boolean {
    if (!env.RAZORPAY_KEY_SECRET) {
      return false;
    }
    const generatedSignature = crypto
      .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    return timingSafeHexEqual(generatedSignature, signature);
  },

  verifyWebhookSignature(rawBody: Buffer | string, signature: string, secret: string): boolean {
    if (!secret || !signature) return false;
    const generatedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    return timingSafeHexEqual(generatedSignature, signature);
  },
};
