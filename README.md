# Zenvy

Zenvy is a collaborative group food-ordering platform where users create or join restaurant batches to split delivery fees and unlock batch pricing.

## Architecture

- **Frontend**: React 18, TypeScript, Vite, React Router (`src/`)
- **Backend**: Fastify, TypeScript, Prisma ORM, PostgreSQL, Socket.IO, Razorpay (`server/`)

## Prerequisites

- Node.js 20+
- PostgreSQL 15+

## Setup

1. **Install dependencies**:
   ```bash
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
