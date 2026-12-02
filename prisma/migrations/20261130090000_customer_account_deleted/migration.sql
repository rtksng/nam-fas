-- Deleting a website account (storefront step 7) also clears the admin's notes about that customer (the
-- owner's decision, 30 Nov 2026). The shop app carries out the deletion but can neither read nor write
-- the notes, by design: it only marks the record (account_deleted_at), and this trigger clears the notes
-- in the same update. The mark is set once and never changed, so notes the owner writes afterwards stay.
-- The shop app may mark only a customer with a website account.

ALTER TABLE "customers" ADD COLUMN "account_deleted_at" TIMESTAMPTZ(3);

CREATE FUNCTION customers_account_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.account_deleted_at IS NOT NULL AND NEW.account_deleted_at IS DISTINCT FROM OLD.account_deleted_at THEN
    RAISE EXCEPTION 'when an account was deleted cannot change' USING ERRCODE = '55000';
  END IF;
  IF OLD.account_deleted_at IS NULL AND NEW.account_deleted_at IS NOT NULL THEN
    IF current_user = 'saree_store'
       AND NOT EXISTS (SELECT 1 FROM customer_users u WHERE u.customer_id = NEW.id) THEN
      RAISE EXCEPTION 'the shop app may only mark a website customer''s account as deleted' USING ERRCODE = '42501';
    END IF;
    NEW.notes := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- Fires whenever an UPDATE names the column, so the mark cannot be changed or removed without it.
CREATE TRIGGER customers_account_deleted BEFORE UPDATE OF account_deleted_at ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_account_deleted();
