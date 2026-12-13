import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

function buildBoundedDatabaseUrl(): string {
  const url = new URL(env.DATABASE_URL);
  if (!url.searchParams.has('connection_limit')) {
    url.searchParams.set('connection_limit', String(env.DATABASE_CONNECTION_LIMIT));
  }
  if (!url.searchParams.has('pool_timeout')) {
    url.searchParams.set('pool_timeout', String(env.DATABASE_POOL_TIMEOUT));
  }
  if (!url.searchParams.has('statement_timeout')) {
    url.searchParams.set('statement_timeout', String(env.DATABASE_STATEMENT_TIMEOUT_MS));
  }
  return url.toString();
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasources: {
      db: { url: buildBoundedDatabaseUrl() },
    },
    log: env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['error'],
  });

if (env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
