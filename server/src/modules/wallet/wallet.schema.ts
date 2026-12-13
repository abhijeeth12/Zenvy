import { z } from 'zod';

export const createTopUpOrderSchema = z.object({
  amount: z.number().positive().min(5, 'Minimum add amount is $5').max(10000, 'Maximum single top-up is $10,000'),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export const addFundsSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export type CreateTopUpOrderInput = z.infer<typeof createTopUpOrderSchema>;
export type AddFundsInput = z.infer<typeof addFundsSchema>;
