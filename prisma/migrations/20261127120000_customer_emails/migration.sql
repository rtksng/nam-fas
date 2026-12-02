-- CreateEnum
CREATE TYPE "EmailType" AS ENUM ('ORDER_RECEIVED', 'ORDER_CONFIRMED', 'ORDER_PACKED', 'ORDER_SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED', 'ORDER_DELIVERED', 'ORDER_CANCELLED', 'PAYMENT_RECEIVED', 'REFUND_ISSUED', 'RETURN_REQUESTED', 'RETURN_RECEIVED', 'INVOICE_ISSUED', 'TEST');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "business_settings" ADD COLUMN     "email_notifications" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL,
    "type" "EmailType" NOT NULL,
    "status" "EmailStatus" NOT NULL DEFAULT 'PENDING',
    "order_id" UUID,
    "to_email" VARCHAR(254) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "dedupe_key" VARCHAR(200) NOT NULL,
    "subject" VARCHAR(300),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "provider_message_id" VARCHAR(255),
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "requested_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_dedupe_key_key" ON "email_messages"("dedupe_key");

-- CreateIndex
CREATE INDEX "email_messages_status_next_attempt_at_idx" ON "email_messages"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "email_messages_order_id_created_at_idx" ON "email_messages"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "email_messages_created_at_idx" ON "email_messages"("created_at");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity: only test emails have no order; the attempt counter never goes negative.
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_order_required" CHECK (("type" = 'TEST') = ("order_id" IS NULL));
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_attempts_nonnegative" CHECK ("attempts" >= 0);
