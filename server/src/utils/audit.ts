import { logger } from './logger.js';

export interface AuditEvent {
  actorId: string;
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Emits a structured, immutable audit log entry for security-relevant actions
 * (admin mutations, password resets, payment/refund operations, privilege checks).
 */
export function recordAuditEvent(event: AuditEvent): void {
  logger.info(
    {
      audit: true,
      timestamp: new Date().toISOString(),
      actorId: event.actorId,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId ?? null,
      metadata: event.metadata ?? {},
    },
    `[AUDIT] ${event.action} on ${event.targetType}${event.targetId ? `:${event.targetId}` : ''} by ${event.actorId}`
  );
}
