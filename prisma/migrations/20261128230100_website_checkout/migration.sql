-- Website checkout (storefront step 6; docs/storefront-plan.md §6).
--
-- 1. Orders: the Razorpay order a website customer pays, when an unpaid online order must be paid by,
--    when it was cancelled for not being paid, and the phone check of website cash on delivery orders
--    (the owner calls the customer before packing: phone codes are not built yet).
-- 2. The status machine: PENDING → AWAITING_PAYMENT → CONFIRMED or CANCELLED.
-- 3. order_requests: the shop app files each order and each "start payment" here and wakes the admin app,
--    which carries it out in one transaction (the shop app's database user cannot read cost prices, tax
--    details or stock counts, which an order needs) and writes the answer back.

-- ───────────── 1. Orders ─────────────

ALTER TABLE "orders"
  ADD COLUMN "gateway_order_id" VARCHAR(40),
  ADD COLUMN "payment_due_at" TIMESTAMPTZ(3),
  ADD COLUMN "payment_expired_at" TIMESTAMPTZ(3),
  ADD COLUMN "phone_check_required" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "phone_checked_at" TIMESTAMPTZ(3),
  ADD COLUMN "phone_checked_by" UUID;

CREATE UNIQUE INDEX "orders_gateway_order_id_key" ON "orders"("gateway_order_id");
CREATE INDEX "orders_status_payment_due_at_idx" ON "orders"("status", "payment_due_at");

ALTER TABLE "orders" ADD CONSTRAINT "orders_phone_checked_by_fkey" FOREIGN KEY ("phone_checked_by")
  REFERENCES "admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "orders"
  ADD CONSTRAINT orders_checkout_chk CHECK (
    -- Only a website order paid online waits for its payment, and it always says until when.
    (status::text <> 'AWAITING_PAYMENT'
      OR (payment_due_at IS NOT NULL AND source::text = 'WEBSITE' AND payment_mode::text = 'PREPAID'))
    -- "Not paid in time" is a kind of cancellation.
    AND (payment_expired_at IS NULL OR status::text = 'CANCELLED')
    -- Razorpay orders (website checkout) belong to website orders paid online.
    AND (gateway_order_id IS NULL OR (source::text = 'WEBSITE' AND payment_mode::text = 'PREPAID'))
  ),
  ADD CONSTRAINT orders_phone_check_chk CHECK (
    (phone_checked_at IS NULL) = (phone_checked_by IS NULL)
    AND (phone_checked_at IS NULL OR phone_check_required)
    -- A cash on delivery order whose phone was not checked is never packed or handed to a courier.
    AND (NOT phone_check_required OR phone_checked_at IS NOT NULL
      OR status::text IN ('PENDING', 'AWAITING_PAYMENT', 'CONFIRMED', 'CANCELLED'))
  );

-- ───────────── 2. Status machine (mirrors ORDER_TRANSITIONS in src/modules/orders/orders.rules.ts) ─────────────

CREATE OR REPLACE FUNCTION guard_order_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = 'PENDING' AND NEW.status IN ('AWAITING_PAYMENT', 'CONFIRMED', 'CANCELLED'))
    OR (OLD.status = 'AWAITING_PAYMENT' AND NEW.status IN ('CONFIRMED', 'CANCELLED'))
    OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED'))
    OR (OLD.status = 'PACKED' AND NEW.status IN ('SHIPPED', 'DELIVERED', 'CANCELLED'))
    OR (OLD.status = 'SHIPPED' AND NEW.status IN ('DELIVERED', 'RETURNED'))
    OR (OLD.status = 'DELIVERED' AND NEW.status = 'RETURNED')
  ) THEN
    RAISE EXCEPTION 'invalid order status transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- ───────────── 3. Order requests ─────────────

CREATE TYPE "OrderRequestKind" AS ENUM ('PLACE', 'PAY');
CREATE TYPE "OrderRequestStatus" AS ENUM ('PENDING', 'PROCESSING', 'DONE', 'REJECTED', 'ABANDONED');

CREATE TABLE "order_requests" (
    "id" UUID NOT NULL,
    "kind" "OrderRequestKind" NOT NULL,
    "account_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(120) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OrderRequestStatus" NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "order_id" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMPTZ(3),
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "order_requests_account_id_kind_idempotency_key_key"
  ON "order_requests"("account_id", "kind", "idempotency_key");
CREATE INDEX "order_requests_status_created_at_idx" ON "order_requests"("status", "created_at");
CREATE INDEX "order_requests_order_id_idx" ON "order_requests"("order_id");
CREATE INDEX "order_requests_customer_id_idx" ON "order_requests"("customer_id");

ALTER TABLE "order_requests" ADD CONSTRAINT "order_requests_account_id_fkey" FOREIGN KEY ("account_id")
  REFERENCES "customer_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_requests" ADD CONSTRAINT "order_requests_customer_id_fkey" FOREIGN KEY ("customer_id")
  REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_requests" ADD CONSTRAINT "order_requests_order_id_fkey" FOREIGN KEY ("order_id")
  REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "order_requests"
  ADD CONSTRAINT order_requests_state_chk CHECK (
    attempts >= 0
    AND (status::text IN ('DONE', 'REJECTED', 'ABANDONED')) = (processed_at IS NOT NULL)
    AND (status::text <> 'DONE' OR order_id IS NOT NULL)
    AND (status::text <> 'REJECTED' OR result IS NOT NULL)
    AND (status::text <> 'PROCESSING' OR claimed_at IS NOT NULL)
    AND jsonb_typeof(payload) = 'object'
  );

-- A request comes from the account linked to its customer, starts as PENDING, and is only ever about
-- that customer's own order.
CREATE FUNCTION order_requests_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM customer_users u WHERE u.id = NEW.account_id AND u.customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'an order request must come from the account linked to its customer' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.result IS NOT NULL OR NEW.claimed_at IS NOT NULL
     OR NEW.processed_at IS NOT NULL OR NEW.attempts <> 0 THEN
    RAISE EXCEPTION 'order requests start as PENDING' USING ERRCODE = '23514';
  END IF;
  IF NEW.order_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = NEW.order_id AND o.customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'an order request may only be about the customer''s own order' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_requests_guard_insert BEFORE INSERT ON order_requests
  FOR EACH ROW EXECUTE FUNCTION order_requests_guard_insert();

-- Finished requests never change; who asked and what they asked for never change; the shop app may only
-- give up on a request nobody has started (PENDING → ABANDONED).
CREATE FUNCTION order_requests_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('DONE', 'REJECTED', 'ABANDONED') THEN
    RAISE EXCEPTION 'a finished order request cannot change' USING ERRCODE = '55000';
  END IF;
  IF NEW.kind <> OLD.kind OR NEW.account_id <> OLD.account_id OR NEW.customer_id <> OLD.customer_id
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.request_hash <> OLD.request_hash
     OR NEW.payload <> OLD.payload OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an order request''s question cannot change' USING ERRCODE = '55000';
  END IF;
  IF OLD.order_id IS NOT NULL AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'an order request''s order cannot change' USING ERRCODE = '55000';
  END IF;
  IF current_user = 'saree_store' AND NOT (OLD.status = 'PENDING' AND NEW.status = 'ABANDONED') THEN
    RAISE EXCEPTION 'the shop app may only give up on a pending order request' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_requests_guard_update BEFORE UPDATE ON order_requests
  FOR EACH ROW EXECUTE FUNCTION order_requests_guard_update();
