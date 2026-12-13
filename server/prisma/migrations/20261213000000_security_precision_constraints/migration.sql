-- Ensure PaymentMethod includes RAZORPAY and PaymentStatus includes REFUNDED
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'RAZORPAY';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'REFUNDED';

-- Ensure payment_reference column exists on orders (if DB was created from initial migration)
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "payment_reference" TEXT;

-- Alter monetary columns from DOUBLE PRECISION to DECIMAL(12,2)
ALTER TABLE "users" ALTER COLUMN "wallet_balance" TYPE DECIMAL(12,2);
ALTER TABLE "wallet_transactions"
  ALTER COLUMN "amount" TYPE DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "balance_after" DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;

ALTER TABLE "menu_items"
  ALTER COLUMN "price" TYPE DECIMAL(12,2),
  ALTER COLUMN "batch_price" TYPE DECIMAL(12,2);

ALTER TABLE "batches" ALTER COLUMN "solo_delivery_fee" TYPE DECIMAL(12,2);

ALTER TABLE "orders"
  ALTER COLUMN "subtotal" TYPE DECIMAL(12,2),
  ALTER COLUMN "delivery_fee_share" TYPE DECIMAL(12,2),
  ALTER COLUMN "driver_tip" TYPE DECIMAL(12,2),
  ALTER COLUMN "total" TYPE DECIMAL(12,2);

ALTER TABLE "order_items" ALTER COLUMN "unit_price" TYPE DECIMAL(12,2);

-- Add database invariants (CHECK constraints) idempotently
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_wallet_balance_non_negative') THEN
    ALTER TABLE "users" ADD CONSTRAINT "users_wallet_balance_non_negative" CHECK ("wallet_balance" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_items_quantity_positive') THEN
    ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_positive" CHECK ("quantity" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cart_items_quantity_positive') THEN
    ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_quantity_positive" CHECK ("quantity" > 0);
  END IF;
END $$;

-- Unique constraints & foreign key indexes
CREATE UNIQUE INDEX IF NOT EXISTS "wallet_transactions_idempotency_key_key" ON "wallet_transactions"("idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "orders_payment_reference_key" ON "orders"("payment_reference");
CREATE INDEX IF NOT EXISTS "order_items_menu_item_id_idx" ON "order_items"("menu_item_id");
CREATE INDEX IF NOT EXISTS "chat_messages_user_id_idx" ON "chat_messages"("user_id");
CREATE INDEX IF NOT EXISTS "cart_items_batch_id_idx" ON "cart_items"("batch_id");
CREATE INDEX IF NOT EXISTS "cart_items_menu_item_id_idx" ON "cart_items"("menu_item_id");

-- Webhook event deduplication table
CREATE TABLE IF NOT EXISTS "webhook_events" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_events_event_id_key" ON "webhook_events"("event_id");
