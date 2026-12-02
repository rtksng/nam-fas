-- Website checkout (storefront step 6): a website order waiting for its online payment. In a migration of
-- its own, because PostgreSQL must commit a new enum value before anything can use it.
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'AWAITING_PAYMENT' AFTER 'PENDING';
