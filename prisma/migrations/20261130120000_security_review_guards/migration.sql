-- Launch security review (30 Nov 2026): what the shop app's database user (saree_store) may still do is
-- narrowed, so that even a fully compromised shop app cannot harm the admin's side.

-- 1. The admin's sign-in and two-step limits share rate_limit_buckets with the shop's counters: the shop
--    app sees and changes only its own keys (customer-*, cart, delivery, webhook). Every other user is as
--    before. (Backups skip this table's rows: pg_dump will not read through a row filter.)
ALTER TABLE "rate_limit_buckets" ENABLE ROW LEVEL SECURITY;
CREATE POLICY rate_limit_buckets_shop_keys ON "rate_limit_buckets"
  USING (current_user <> 'saree_store' OR key ~ '^(customer-[a-z0-9-]+|cart|delivery|webhook):')
  WITH CHECK (current_user <> 'saree_store' OR key ~ '^(customer-[a-z0-9-]+|cart|delivery|webhook):');

-- 2. Webhooks the shop app stores start new and untried, of a known kind and a bounded size: no planted
--    event that looks tried already (to raise "given up" alerts with its own text), and no huge payloads.
CREATE FUNCTION webhook_events_shop_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'saree_store' AND (
       NEW.status::text <> 'PENDING' OR NEW.attempts <> 0 OR NEW.last_error IS NOT NULL
       OR NEW.claimed_at IS NOT NULL OR NEW.processed_at IS NOT NULL
       OR NEW.next_attempt_at > now() + interval '1 minute'
       OR NEW.event_type !~ '^[a-z][a-z0-9_.]{0,59}$'
       OR NEW.event_id !~ '^[A-Za-z0-9_-]{1,100}$'
       OR octet_length(NEW.payload::text) > 524288) THEN
    RAISE EXCEPTION 'the shop app may only store new webhook events' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER webhook_events_shop_guard BEFORE INSERT ON "webhook_events"
  FOR EACH ROW EXECUTE FUNCTION webhook_events_shop_guard();

-- 3. A website account starts unlinked and, once linked, stays with that customer: the shop app links it
--    only to a customer holding the account's own verified email (one it just created, or the one
--    customer with that email), never one whose account was deleted.
CREATE FUNCTION customer_users_shop_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'saree_store' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.customer_id IS NOT NULL THEN
      RAISE EXCEPTION 'a new website account starts unlinked' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    IF OLD.customer_id IS NOT NULL THEN
      RAISE EXCEPTION 'a website account stays linked to its customer' USING ERRCODE = '42501';
    END IF;
    IF NOT NEW.email_verified OR NOT EXISTS (
         SELECT 1 FROM customers c
          WHERE c.id = NEW.customer_id AND c.email = NEW.email AND c.account_deleted_at IS NULL) THEN
      RAISE EXCEPTION 'a website account is linked only to the customer with its own verified email'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER customer_users_shop_guard BEFORE INSERT OR UPDATE ON "customer_users"
  FOR EACH ROW EXECUTE FUNCTION customer_users_shop_guard();

-- 4. The shop app changes only customers linked to a website account (the customer's own details), and
--    never an anonymised one again (a late request must not write the old email back).
CREATE FUNCTION customers_shop_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'saree_store' THEN
    IF OLD.account_deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'a deleted account''s customer cannot change' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM customer_users u WHERE u.customer_id = OLD.id) THEN
      RAISE EXCEPTION 'the shop app changes only customers with a website account' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER customers_shop_guard BEFORE UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_shop_guard();

-- 5. Functions are run only by their triggers: nobody needs to call them (a function planted through a
--    tampered backup could otherwise be called by any user).
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
