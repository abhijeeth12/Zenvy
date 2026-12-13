import { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { paymentsService } from '../../utils/razorpay.js';
import { prisma } from '../../config/database.js';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { authenticate } from '../../middleware/authenticate.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { recordAuditEvent } from '../../utils/audit.js';

const MAX_WEBHOOK_AGE_SECONDS = 300; // 5 minutes replay protection window

const verifyPaymentSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

const razorpayWebhookSchema = z.object({
  event: z.string().min(1),
  created_at: z.number().int().positive(),
  payload: z.object({
    payment: z
      .object({
        entity: z.object({
          id: z.string().min(1),
          order_id: z.string().nullable().optional(),
          status: z.string().optional(),
        }),
      })
      .optional(),
  }),
});

export async function paymentRoutes(fastify: FastifyInstance) {
  // Capture raw request body for HMAC signature verification on /webhook
  fastify.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    try {
      const json = body.length > 0 ? JSON.parse(body.toString('utf8')) : {};
      done(null, json);
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  // Endpoint called by frontend immediately after Razorpay checkout modal return
  fastify.post('/verify', { preHandler: [authenticate] }, async (request, reply) => {
    const parsed = verifyPaymentSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 'VALIDATION_ERROR', 'Invalid payment verification payload', 400, parsed.error.flatten().fieldErrors);
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

    const order = await prisma.order.findFirst({
      where: { paymentReference: razorpay_order_id },
    });

    if (!order) {
      return sendError(reply, 'NOT_FOUND', 'Order not found', 404);
    }

    if (order.userId !== request.userId) {
      return sendError(reply, 'FORBIDDEN', 'You do not have permission to verify this payment', 403);
    }

    const isValid = paymentsService.verifySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature);
    if (!isValid) {
      return sendError(reply, 'INVALID_SIGNATURE', 'Invalid payment signature', 400);
    }

    const updated = await prisma.$transaction(async (tx) => {
      return tx.order.updateMany({
        where: {
          id: order.id,
          paymentStatus: { in: ['PENDING', 'AUTHORIZED'] },
        },
        data: { paymentStatus: 'PAID' },
      });
    });

    if (updated.count > 0) {
      recordAuditEvent({
        actorId: request.userId,
        action: 'PAYMENT_VERIFIED',
        targetType: 'Order',
        targetId: order.id,
        metadata: { razorpayOrderId: razorpay_order_id, razorpayPaymentId: razorpay_payment_id },
      });
      logger.info({ orderId: order.id }, 'Order marked as PAID via Razorpay verification');
    }

    return sendSuccess(reply, { verified: true });
  });

  // Razorpay Webhook Endpoint (public, authenticated via HMAC signature + timestamp tolerance)
  fastify.post('/webhook', async (request, reply) => {
    const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
      return sendError(reply, 'WEBHOOK_UNCONFIGURED', 'Webhook secret is not configured', 503);
    }

    const signature = request.headers['x-razorpay-signature'];
    const rawBody = (request as FastifyRequest & { rawBody?: Buffer }).rawBody;

    if (typeof signature !== 'string' || !rawBody) {
      return sendError(reply, 'UNAUTHORIZED', 'Missing webhook signature or payload', 401);
    }

    if (!paymentsService.verifyWebhookSignature(rawBody, signature, webhookSecret)) {
      return sendError(reply, 'INVALID_SIGNATURE', 'Invalid webhook signature', 401);
    }

    const parsed = razorpayWebhookSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 'VALIDATION_ERROR', 'Invalid webhook payload', 400);
    }

    const event = parsed.data;

    // Replay attack protection: reject events older than 300s or >60s in the future
    const nowSeconds = Math.floor(Date.now() / 1000);
    const ageSeconds = nowSeconds - event.created_at;
    if (ageSeconds > MAX_WEBHOOK_AGE_SECONDS || ageSeconds < -60) {
      return sendError(reply, 'STALE_WEBHOOK', 'Webhook timestamp outside tolerance window', 400);
    }

    const entity = event.payload.payment?.entity;
    const headerEventId = request.headers['x-razorpay-event-id'];
    const eventId =
      typeof headerEventId === 'string' && headerEventId.length > 0
        ? headerEventId
        : `${event.event}:${entity?.id ?? 'none'}:${event.created_at}`;

    try {
      await prisma.$transaction(async (tx) => {
        // Deduplicate by eventId
        const existingEvent = await tx.webhookEvent.findUnique({ where: { eventId } });
        if (existingEvent) {
          return;
        }

        await tx.webhookEvent.create({
          data: {
            provider: 'razorpay',
            eventId,
            eventType: event.event,
          },
        });

        const razorpayOrderId = entity?.order_id;
        if (!razorpayOrderId) return;

        if (event.event === 'order.paid' || event.event === 'payment.captured') {
          const result = await tx.order.updateMany({
            where: {
              paymentReference: razorpayOrderId,
              paymentStatus: { in: ['PENDING', 'AUTHORIZED'] },
            },
            data: { paymentStatus: 'PAID' },
          });
          if (result.count > 0) {
            logger.info({ razorpayOrderId }, 'Order marked as PAID via Razorpay Webhook');
          }
        } else if (event.event === 'payment.failed') {
          const result = await tx.order.updateMany({
            where: {
              paymentReference: razorpayOrderId,
              paymentStatus: { in: ['PENDING', 'AUTHORIZED'] },
            },
            data: { paymentStatus: 'FAILED' },
          });
          if (result.count > 0) {
            logger.warn({ razorpayOrderId }, 'Order marked as FAILED via Razorpay Webhook');
          }
        }
      });

      return sendSuccess(reply, { received: true });
    } catch (err) {
      logger.error({ err, eventId }, 'Razorpay Webhook processing error');
      return sendError(reply, 'WEBHOOK_PROCESSING_ERROR', 'Failed to process webhook event', 400);
    }
  });
}
