-- Security alerts go to the admin and belong to no order, like test emails: an email has no order
-- exactly when it is a test email or a security alert. (Compared as text, so this also works in the
-- same transaction as the migration that added the enum value.)
ALTER TABLE "email_messages" DROP CONSTRAINT "email_messages_order_required";
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_order_required"
  CHECK (("type"::text IN ('TEST', 'SECURITY_ALERT')) = ("order_id" IS NULL));
