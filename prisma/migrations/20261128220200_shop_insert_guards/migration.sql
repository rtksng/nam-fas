-- What the shop app may add to the email outbox and to the audit log (storefront plan section 5): only
-- the sign-in codes of website customers, and audit entries of a customer changing their own details.
-- Column rights already keep order ids and admin fields out; these triggers also stop a compromised shop
-- app from queueing any other kind of email (a made-up security alert to any address, say) or writing
-- entries in the name of the admin. Every other database user is unaffected.

CREATE OR REPLACE FUNCTION email_messages_shop_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'saree_store'
     AND (NEW.type::text <> 'CUSTOMER_CODE' OR NEW.order_id IS NOT NULL OR NEW.requested_by IS NOT NULL
          OR NEW.status::text <> 'PENDING' OR NEW.attempts <> 0) THEN
    RAISE EXCEPTION 'the shop app may only queue sign-in codes' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER email_messages_shop_guard BEFORE INSERT ON "email_messages"
  FOR EACH ROW EXECUTE FUNCTION email_messages_shop_guard();

CREATE OR REPLACE FUNCTION audit_logs_shop_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'saree_store' AND (NEW.admin_id IS NOT NULL OR NEW.customer_id IS NULL) THEN
    RAISE EXCEPTION 'the shop app may only record changes made by customers' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER audit_logs_shop_guard BEFORE INSERT ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_shop_guard();
