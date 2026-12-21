# Zenvy

> **Live Deployment:** [https://zenvy-xi.vercel.app/](https://zenvy-xi.vercel.app/)

Zenvy is a collaborative group food-ordering platform where users create or join time-windowed restaurant batches to split delivery fees cleanly and track shared orders in real time.

## Architecture & Engineering Highlights

- **Frontend (`src/`):** React 18, TypeScript, Vite 5, React Router, GSAP, Lenis.
- **Backend (`server/`):** Fastify 4, TypeScript, Prisma ORM 5 (`15` relational models in PostgreSQL), Zod validation, Socket.IO real-time room updates, and `node-cron` scheduled batch closing.
- **Transactional Integrity & Payments:**
  - Atomic `prisma.$transaction` wallet balance debits with `balance >= total` concurrency guards.
  - Exact integer minor-unit (`paise`/`cents`) delivery fee splitting (`divideMinorUnitsEvenly`) to avoid floating-point drift.
  - Razorpay integration with idempotent webhook processing logged in a `WebhookEvent` deduplication table.
- **Authentication:** Stateless JWT access tokens, persisted refresh-token rotation (`RefreshToken` table), bcrypt password hashing, and Google OAuth (`google-auth-library`).
- **Automated Verification (`server/tests/`):** Vitest suites covering authentication security (`auth-security.test.ts`), order/wallet transactional invariants (`orders-wallet.test.ts`), and Razorpay webhook idempotency (`payments-webhooks.test.ts`).

## Database Schema Overview

`15` Prisma PostgreSQL models across `server/prisma/schema.prisma`:
`User`, `RefreshToken`, `WalletTransaction`, `Restaurant`, `MenuItem`, `Batch`, `BatchParticipant`, `Order`, `OrderItem`, `ChatMessage`, `Notification`, `UserAddress`, `Cart`, `CartItem`, `WebhookEvent`.

## Prerequisites

- Node.js 20+
- PostgreSQL 15+

## Setup

1. **Install dependencies**:
   ```bash
   git clone https://github.com/abhijeeth12/Zenvy.git
   cd Zenvy
   npm ci
   cd server && npm ci
   ```

2. **Configure environment variables**:
   - Copy `.env.example` to `.env`
   - Copy `server/.env.example` to `server/.env` and set `DATABASE_URL`, `JWT_SECRET` (32+ chars), and optional Razorpay / Google OAuth keys.

3. **Initialize database**:
   ```bash
   cd server
   npx prisma generate
   npx prisma migrate deploy
   ```

## Running Locally

- **Backend**: `cd server && npm run dev` (listens on `http://localhost:3001`)
- **Frontend**: `npm run dev` (listens on `http://localhost:5173`)

## Testing & Verification

- **Backend tests**: `cd server && npm test`
- **Backend typecheck/build**: `cd server && npm run build`
- **Frontend lint & build**: `npm run lint && npm run build`
