-- Admin lists, searches and the dashboard at scale. Measured on a local copy holding 40,000 orders,
-- 12,000 customers, 136,000 emails and 35,000 invoices (.local/perf): "contains" searches read whole
-- tables, sorting orders by total read every order, and the dashboard summed money still due over every
-- order ever placed. Each index below serves one of those reads; the slow ones went from 60–240 ms to a
-- few milliseconds.

-- Trigram indexes, so ILIKE '%…%' searches use an index (pg_trgm ships with PostgreSQL and is a trusted
-- extension: the database owner, saree_owner, may install it).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Orders list: order number, customer name and phone digits.
CREATE INDEX "orders_order_number_trgm_idx" ON "orders" USING GIN ("order_number" gin_trgm_ops);
CREATE INDEX "orders_customer_name_trgm_idx" ON "orders" USING GIN ("customer_name" gin_trgm_ops);
CREATE INDEX "orders_customer_phone_trgm_idx" ON "orders" USING GIN ("customer_phone" gin_trgm_ops);

-- Customers list: name, email and phone digits.
CREATE INDEX "customers_name_trgm_idx" ON "customers" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "customers_email_trgm_idx" ON "customers" USING GIN ("email" gin_trgm_ops);
CREATE INDEX "customers_phone_trgm_idx" ON "customers" USING GIN ("phone" gin_trgm_ops);

-- Email log (address) and invoices list (invoice number).
CREATE INDEX "email_messages_to_email_trgm_idx" ON "email_messages" USING GIN ("to_email" gin_trgm_ops);
CREATE INDEX "invoices_invoice_number_trgm_idx" ON "invoices" USING GIN ("invoice_number" gin_trgm_ops);

-- Orders sorted by total (the list's "Highest total" order).
CREATE INDEX "orders_grand_total_placed_at_id_idx" ON "orders"("grand_total" DESC, "placed_at" DESC, "id" DESC);

-- COD settlements, newest collection first.
CREATE INDEX "cod_settlements_collected_at_id_idx" ON "cod_settlements"("collected_at" DESC, "id" DESC);

-- Partial indexes: not declared in prisma/schema.prisma (Prisma leaves partial indexes alone while its
-- partialIndexes preview is off). Each matches a query written with the same condition in plain SQL.

-- The orders list without a status filter: the orders to work on (orders.service listOrders), counted
-- from this small index instead of the table.
CREATE INDEX "orders_working_placed_at_idx" ON "orders"("placed_at" DESC, "id" DESC)
  WHERE "status" <> 'AWAITING_PAYMENT' AND "payment_expired_at" IS NULL;

-- Money still due (the dashboard's pending payments): only orders not fully paid.
CREATE INDEX "orders_balance_due_idx" ON "orders"("status") INCLUDE ("grand_total", "amount_paid")
  WHERE "amount_paid" < "grand_total";

-- The email sender's daily limits on customers' sign-in codes (notifications.dispatcher).
CREATE INDEX "email_messages_sent_codes_idx" ON "email_messages"("sent_at")
  WHERE "type" = 'CUSTOMER_CODE' AND "status" = 'SENT';
