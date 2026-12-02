-- "My orders" (storefront step 7): a customer may cancel a website order (filed for the admin app like an
-- order), and a declined return request gets its own email. In a migration of their own, because
-- PostgreSQL must commit new enum values before anything can use them.
ALTER TYPE "OrderRequestKind" ADD VALUE IF NOT EXISTS 'CANCEL';
ALTER TYPE "EmailType" ADD VALUE IF NOT EXISTS 'RETURN_DECLINED' AFTER 'RETURN_REQUESTED';
