import type { FastifyPluginAsync } from 'fastify';
import { walletController } from './wallet.controller.js';
import { authenticate } from '../../middleware/authenticate.js';
import { addFundsSchema, createTopUpOrderSchema } from './wallet.schema.js';

export const walletRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // Get wallet balance and transactions
  fastify.get('/', walletController.getWallet);

  // Create server-side top-up payment order
  fastify.post(
    '/topup-order',
    {
      schema: { body: createTopUpOrderSchema },
      validatorCompiler: ({ schema }) => {
        return (data) => (schema as any).parse(data);
      },
    },
    walletController.createTopUpOrder
  );

  // Verify provider payment and credit wallet (amount derived from server-side pending tx)
  fastify.post(
    '/add',
    {
      schema: { body: addFundsSchema },
      validatorCompiler: ({ schema }) => {
        return (data) => (schema as any).parse(data);
      },
    },
    walletController.addFunds
  );
};
