
-- Razorpay for admin orders (docs/storefront-plan.md, sections 7 and 9 step 2): payment links for an
-- order balance due, refunds through Razorpay and the webhooks Razorpay sends about them. The checks
-- and triggers at the end are the rules the Prisma schema cannot express.

-- CreateEnum
CREATE TYPE "PaymentLinkStatus" AS ENUM ('CREATING', 'ACTIVE', 'PAID', 'EXPIRED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "GatewayRefundStatus" AS ENUM ('REQUESTED', 'PENDING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "WebhookEventStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'IGNORED', 'FAILED');

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'RAZORPAY';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "gateway_fee" INTEGER,
ADD COLUMN     "gateway_method" VARCHAR(30),
ADD COLUMN     "gateway_order_id" VARCHAR(40),
ADD COLUMN     "gateway_tax" INTEGER,
ADD COLUMN     "payment_link_id" UUID;

-- CreateTable
CREATE TABLE "payment_links" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "open_order_id" UUID,
    "reference_id" VARCHAR(40) NOT NULL,
    "razorpay_link_id" VARCHAR(40),
    "razorpay_order_id" VARCHAR(40),
    "short_url" VARCHAR(255),
    "amount" INTEGER NOT NULL,
    "status" "PaymentLinkStatus" NOT NULL DEFAULT 'CREATING',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "paid_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "failure_reason" VARCHAR(500),
    "checked_at" TIMESTAMPTZ(3),
    "admin_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_refunds" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "amount" INTEGER NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "status" "GatewayRefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "idempotency_key" VARCHAR(64) NOT NULL,
    "razorpay_refund_id" VARCHAR(40),
    "refund_id" UUID,
    "external" BOOLEAN NOT NULL DEFAULT false,
    "failure_reason" VARCHAR(500),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3),
    "checked_at" TIMESTAMPTZ(3),
    "processed_at" TIMESTAMPTZ(3),
    "admin_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "gateway_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "event_id" VARCHAR(100) NOT NULL,
    "event_type" VARCHAR(80) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "WebhookEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMPTZ(3),
    "occurred_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_links_open_order_id_key" ON "payment_links"("open_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_links_reference_id_key" ON "payment_links"("reference_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_links_razorpay_link_id_key" ON "payment_links"("razorpay_link_id");

-- CreateIndex
CREATE INDEX "payment_links_order_id_created_at_idx" ON "payment_links"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_links_status_checked_at_idx" ON "payment_links"("status", "checked_at");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_refunds_idempotency_key_key" ON "gateway_refunds"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_refunds_razorpay_refund_id_key" ON "gateway_refunds"("razorpay_refund_id");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_refunds_refund_id_key" ON "gateway_refunds"("refund_id");

-- CreateIndex
CREATE INDEX "gateway_refunds_order_id_idx" ON "gateway_refunds"("order_id");

-- CreateIndex
CREATE INDEX "gateway_refunds_payment_id_idx" ON "gateway_refunds"("payment_id");

-- CreateIndex
CREATE INDEX "gateway_refunds_status_next_attempt_at_idx" ON "gateway_refunds"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "webhook_events_status_next_attempt_at_idx" ON "webhook_events"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "webhook_events_received_at_idx" ON "webhook_events"("received_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_provider_event_id_key" ON "webhook_events"("provider", "event_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_payment_link_id_fkey" FOREIGN KEY ("payment_link_id") REFERENCES "payment_links"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_refunds" ADD CONSTRAINT "gateway_refunds_payment_id_order_id_fkey" FOREIGN KEY ("payment_id", "order_id") REFERENCES "payments"("id", "order_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_refunds" ADD CONSTRAINT "gateway_refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_refunds" ADD CONSTRAINT "gateway_refunds_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────────────────────── Rules ─────────────────────────────
-- Enum values are compared as text, so the checks also work in the transaction that added RAZORPAY.

-- A Razorpay payment was confirmed with the Razorpay API: it carries the Razorpay payment id, it always
-- counts (it is refunded, never voided), and only Razorpay payments have the Razorpay columns. The
-- existing trigger already keeps every column except the void fields and notes from changing.
ALTER TABLE "payments"
  ADD CONSTRAINT payments_razorpay_chk CHECK (
    CASE WHEN method::text = 'RAZORPAY'
      THEN transaction_reference IS NOT NULL
        AND status::text = 'SUCCEEDED'
        AND (gateway_fee IS NULL OR gateway_fee >= 0)
        AND (gateway_tax IS NULL OR (gateway_tax >= 0 AND gateway_fee IS NOT NULL AND gateway_tax <= gateway_fee))
      ELSE payment_link_id IS NULL AND gateway_order_id IS NULL AND gateway_method IS NULL
        AND gateway_fee IS NULL AND gateway_tax IS NULL
    END
  );

-- Payment links: at least 1 rupee (the Razorpay minimum); open_order_id is set exactly while the link is open,
-- so an order never has two open links; every confirmed link has the Razorpay id and address.
ALTER TABLE "payment_links"
  ADD CONSTRAINT payment_links_amount_chk CHECK (amount >= 100),
  ADD CONSTRAINT payment_links_open_chk CHECK (
    (status::text IN ('CREATING', 'ACTIVE')) = (open_order_id IS NOT NULL)
    AND (open_order_id IS NULL OR open_order_id = order_id)
  ),
  ADD CONSTRAINT payment_links_razorpay_chk CHECK (
    status::text IN ('CREATING', 'FAILED') OR (razorpay_link_id IS NOT NULL AND short_url IS NOT NULL)
  ),
  ADD CONSTRAINT payment_links_state_chk CHECK (
    (status::text = 'PAID') = (paid_at IS NOT NULL)
    AND (status::text = 'CANCELLED') = (cancelled_at IS NOT NULL)
    AND (status::text <> 'FAILED' OR failure_reason IS NOT NULL)
  );

-- Refunds through Razorpay: a processed refund has its unchangeable refunds row; anything past
-- "requested" (except a refusal) has the Razorpay refund id; a failure says why.
ALTER TABLE "gateway_refunds"
  ADD CONSTRAINT gateway_refunds_amount_chk CHECK (amount > 0 AND attempts >= 0),
  ADD CONSTRAINT gateway_refunds_state_chk CHECK (
    (status::text = 'PROCESSED') = (refund_id IS NOT NULL AND processed_at IS NOT NULL)
    AND (status::text IN ('REQUESTED', 'FAILED') OR razorpay_refund_id IS NOT NULL)
    AND (status::text <> 'FAILED' OR failure_reason IS NOT NULL)
  );

-- A settled refund (processed or failed) never changes again, and no refund ever changes its payment,
-- amount, idempotency key or (once known) the Razorpay refund id.
CREATE FUNCTION guard_gateway_refund_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status::text IN ('PROCESSED', 'FAILED')
     AND (to_jsonb(NEW) - ARRAY['checked_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['checked_at', 'updated_at']) THEN
    RAISE EXCEPTION 'settled refunds cannot be changed' USING ERRCODE = '55000';
  END IF;
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR (OLD.razorpay_refund_id IS NOT NULL AND NEW.razorpay_refund_id IS DISTINCT FROM OLD.razorpay_refund_id) THEN
    RAISE EXCEPTION 'the payment, amount and ids of a refund cannot be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER gateway_refunds_guard_update BEFORE UPDATE ON gateway_refunds
  FOR EACH ROW EXECUTE FUNCTION guard_gateway_refund_update();

-- Recorded refunds plus refunds still on their way through Razorpay never exceed the payment
-- (checked at COMMIT, after a processed refund has moved into the refunds table).
CREATE FUNCTION check_gateway_refund_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_amount integer;
  v_status text;
  v_limit integer;
  v_refunded bigint;
  v_open bigint;
BEGIN
  SELECT amount, status::text INTO v_amount, v_status FROM payments WHERE id = NEW.payment_id;
  -- Only a successful payment can be refunded at all.
  v_limit := CASE WHEN v_status = 'SUCCEEDED' THEN v_amount ELSE 0 END;
  SELECT COALESCE(sum(amount), 0) INTO v_refunded FROM refunds WHERE payment_id = NEW.payment_id;
  SELECT COALESCE(sum(amount), 0) INTO v_open FROM gateway_refunds
   WHERE payment_id = NEW.payment_id AND status::text IN ('REQUESTED', 'PENDING');
  IF v_refunded + v_open > v_limit THEN
    RAISE EXCEPTION 'refunds of payment % would exceed the payment', NEW.payment_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER gateway_refunds_total_check AFTER INSERT OR UPDATE ON gateway_refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_gateway_refund_total();

-- Webhook events: only from Razorpay so far; a handled event says when.
ALTER TABLE "webhook_events"
  ADD CONSTRAINT webhook_events_provider_chk CHECK (provider IN ('RAZORPAY')),
  ADD CONSTRAINT webhook_events_state_chk CHECK (
    attempts >= 0 AND (status::text IN ('PROCESSED', 'IGNORED')) = (processed_at IS NOT NULL)
  );

-- Payment links and Razorpay refunds are records of money: kept, never deleted.
CREATE TRIGGER payment_links_no_delete BEFORE DELETE ON payment_links FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER gateway_refunds_no_delete BEFORE DELETE ON gateway_refunds FOR EACH ROW EXECUTE FUNCTION reject_modification();

