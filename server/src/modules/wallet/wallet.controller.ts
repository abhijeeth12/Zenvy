import type { FastifyRequest, FastifyReply } from 'fastify';
import { walletService } from './wallet.service.js';
import { sendError } from '../../utils/response.js';
import type { AddFundsInput, CreateTopUpOrderInput } from './wallet.schema.js';

export class WalletController {
  async getWallet(req: FastifyRequest, reply: FastifyReply) {
    try {
      const wallet = await walletService.getWallet(req.userId);
      return reply.send(wallet);
    } catch (err: any) {
      return sendError(reply, err.code || 'INTERNAL_ERROR', err.message || 'Failed to get wallet', err.statusCode || 500);
    }
  }

  async createTopUpOrder(req: FastifyRequest<{ Body: CreateTopUpOrderInput }>, reply: FastifyReply) {
    try {
      const headerKey = req.headers['idempotency-key'];
      const idempotencyKey = req.body.idempotencyKey || (typeof headerKey === 'string' ? headerKey : undefined);
      const result = await walletService.createTopUpOrder(req.userId, req.body.amount, idempotencyKey);
      return reply.send(result);
    } catch (err: any) {
      return sendError(reply, err.code || 'INTERNAL_ERROR', err.message || 'Failed to create top-up order', err.statusCode || 500);
    }
  }

  async addFunds(req: FastifyRequest<{ Body: AddFundsInput }>, reply: FastifyReply) {
    try {
      const headerKey = req.headers['idempotency-key'];
      const idempotencyKey = req.body.idempotencyKey || (typeof headerKey === 'string' ? headerKey : undefined);
      const result = await walletService.addFunds(req.userId, { ...req.body, idempotencyKey });
      return reply.send(result);
    } catch (err: any) {
      return sendError(reply, err.code || 'INTERNAL_ERROR', err.message || 'Failed to add funds', err.statusCode || 500);
    }
  }
}

export const walletController = new WalletController();
