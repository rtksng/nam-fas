-- "My orders" (storefront step 7; docs/storefront-plan.md §6): a website customer asks for a return of a
-- delivered order (reason, items, up to 4 photos) within the return window; the owner approves it (it
-- becomes a customer return in order_returns) or declines it with a reason the customer sees.
--
-- Photos are stored here, re-encoded (WebP, metadata stripped) and small: the shop app holds no
-- file-storage keys, and only the admin and that customer may see them.

CREATE TYPE "ReturnRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');
CREATE TYPE "ReturnRequestReason" AS ENUM ('DAMAGED', 'WRONG_ITEM', 'NOT_AS_SHOWN', 'CHANGED_MIND', 'OTHER');

CREATE TABLE "return_requests" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "ReturnRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reason" "ReturnRequestReason" NOT NULL,
    "details" VARCHAR(1000),
    "items" JSONB NOT NULL,
    "open_for_order_id" UUID,
    "decision_note" VARCHAR(500),
    "order_return_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decided_by" UUID,
    "owner_notified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "return_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "return_requests_open_for_order_id_key" ON "return_requests"("open_for_order_id");
CREATE UNIQUE INDEX "return_requests_order_return_id_key" ON "return_requests"("order_return_id");
CREATE INDEX "return_requests_order_id_idx" ON "return_requests"("order_id");
CREATE INDEX "return_requests_customer_id_idx" ON "return_requests"("customer_id");
CREATE INDEX "return_requests_status_created_at_idx" ON "return_requests"("status", "created_at");

ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_order_id_fkey" FOREIGN KEY ("order_id")
  REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_customer_id_fkey" FOREIGN KEY ("customer_id")
  REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_order_return_id_fkey" FOREIGN KEY ("order_return_id")
  REFERENCES "order_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_decided_by_fkey" FOREIGN KEY ("decided_by")
  REFERENCES "admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "return_requests"
  ADD CONSTRAINT return_requests_state_chk CHECK (
    -- One open request per order (open_for_order_id is unique), set exactly while it waits.
    (status::text = 'PENDING') = (open_for_order_id IS NOT NULL)
    AND (open_for_order_id IS NULL OR open_for_order_id = order_id)
    AND (status::text <> 'PENDING') = (decided_at IS NOT NULL)
    -- Approved: it became a customer return. Declined: the customer is told why.
    AND (status::text = 'APPROVED') = (order_return_id IS NOT NULL)
    AND (status::text <> 'DECLINED' OR decision_note IS NOT NULL)
    AND jsonb_typeof(items) = 'array'
    AND jsonb_array_length(items) BETWEEN 1 AND 30
  );

CREATE TABLE "return_request_photos" (
    "id" UUID NOT NULL,
    "return_request_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "mime_type" VARCHAR(30) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "return_request_photos_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "return_request_photos_return_request_id_idx" ON "return_request_photos"("return_request_id");
CREATE INDEX "return_request_photos_customer_id_idx" ON "return_request_photos"("customer_id");

ALTER TABLE "return_request_photos" ADD CONSTRAINT "return_request_photos_return_request_id_fkey"
  FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "return_request_photos" ADD CONSTRAINT "return_request_photos_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "return_request_photos"
  ADD CONSTRAINT return_request_photos_image_chk CHECK (
    mime_type = 'image/webp'
    AND size_bytes = octet_length(bytes)
    AND size_bytes BETWEEN 1 AND 3000000
    AND width BETWEEN 1 AND 2000
    AND height BETWEEN 1 AND 2000
  );

-- A request is about the customer's own order, starts as PENDING and open, and (from the shop app) comes
-- from a customer with a website account.
CREATE FUNCTION return_requests_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = NEW.order_id AND o.customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'a return request must be about the customer''s own order' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'PENDING' OR NEW.open_for_order_id IS DISTINCT FROM NEW.order_id OR NEW.decided_at IS NOT NULL
     OR NEW.decided_by IS NOT NULL OR NEW.decision_note IS NOT NULL OR NEW.order_return_id IS NOT NULL
     OR NEW.owner_notified_at IS NOT NULL THEN
    RAISE EXCEPTION 'return requests start as PENDING and open' USING ERRCODE = '23514';
  END IF;
  IF current_user = 'saree_store'
     AND NOT EXISTS (SELECT 1 FROM customer_users u WHERE u.customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'the shop app files return requests only for website customers' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER return_requests_guard_insert BEFORE INSERT ON return_requests
  FOR EACH ROW EXECUTE FUNCTION return_requests_guard_insert();

-- A decided request never changes; what the customer asked for never changes.
CREATE FUNCTION return_requests_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'PENDING' AND (NEW.status <> OLD.status OR NEW.decision_note IS DISTINCT FROM OLD.decision_note
     OR NEW.order_return_id IS DISTINCT FROM OLD.order_return_id OR NEW.decided_at IS DISTINCT FROM OLD.decided_at) THEN
    RAISE EXCEPTION 'a decided return request cannot change' USING ERRCODE = '55000';
  END IF;
  IF NEW.order_id <> OLD.order_id OR NEW.customer_id <> OLD.customer_id OR NEW.reason <> OLD.reason
     OR NEW.details IS DISTINCT FROM OLD.details OR NEW.items <> OLD.items OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'what the customer asked for cannot change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER return_requests_guard_update BEFORE UPDATE ON return_requests
  FOR EACH ROW EXECUTE FUNCTION return_requests_guard_update();

-- Photos belong to a waiting request of the same customer, at most 4 to a request.
CREATE FUNCTION return_request_photos_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM return_requests r
     WHERE r.id = NEW.return_request_id AND r.customer_id = NEW.customer_id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'a photo must belong to a waiting return request of the same customer' USING ERRCODE = '23514';
  END IF;
  IF (SELECT count(*) FROM return_request_photos p WHERE p.return_request_id = NEW.return_request_id) >= 4 THEN
    RAISE EXCEPTION 'a return request has at most 4 photos' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER return_request_photos_guard_insert BEFORE INSERT ON return_request_photos
  FOR EACH ROW EXECUTE FUNCTION return_request_photos_guard_insert();
