-- Sign-in codes for website customers go through the email outbox (storefront plan section 5): the shop
-- app queues them and the admin app sends them. The new email type gets its own migration: a value added
-- to an enum cannot be used in the same transaction.
ALTER TYPE "EmailType" ADD VALUE IF NOT EXISTS 'CUSTOMER_CODE';
