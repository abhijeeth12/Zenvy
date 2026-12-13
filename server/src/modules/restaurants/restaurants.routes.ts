import { FastifyInstance } from 'fastify';
import { restaurantsController } from './restaurants.controller.js';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { recordAuditEvent } from '../../utils/audit.js';

export async function restaurantRoutes(app: FastifyInstance) {
  // All restaurant routes require authentication
  app.addHook('preHandler', authenticate);

  // Authenticated read routes
  app.get('/restaurants', restaurantsController.list.bind(restaurantsController));
  app.get('/restaurants/:id', restaurantsController.getById.bind(restaurantsController));

  // Admin-only routes (with audit trail)
  const adminAuditHook = async (request: any) => {
    recordAuditEvent({
      actorId: request.userId,
      action: `${request.method} ${request.routerPath || request.url}`,
      targetType: 'Restaurant',
      targetId: request.params?.id,
    });
  };

  app.post('/restaurants/ensure', { preHandler: [authorize('ADMIN'), adminAuditHook] }, restaurantsController.ensureRestaurant.bind(restaurantsController));
  app.post('/restaurants', { preHandler: [authorize('ADMIN'), adminAuditHook] }, restaurantsController.create.bind(restaurantsController));
  app.put<{ Params: { id: string } }>('/restaurants/:id', { preHandler: [authorize('ADMIN'), adminAuditHook] }, restaurantsController.update.bind(restaurantsController));
  app.post<{ Params: { id: string } }>('/restaurants/:id/menu', { preHandler: [authorize('ADMIN'), adminAuditHook] }, restaurantsController.addMenuItem.bind(restaurantsController));
  app.put<{ Params: { id: string; itemId: string } }>('/restaurants/:id/menu/:itemId', { preHandler: [authorize('ADMIN'), adminAuditHook] }, restaurantsController.updateMenuItem.bind(restaurantsController));
  app.delete<{ Params: { id: string; itemId: string } }>('/restaurants/:id/menu/:itemId', { preHandler: [authorize('ADMIN'), adminAuditHook] }, restaurantsController.deleteMenuItem.bind(restaurantsController));
}
