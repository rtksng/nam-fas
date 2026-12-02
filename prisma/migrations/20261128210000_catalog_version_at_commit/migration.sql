-- The catalog version is now bumped when a transaction commits, not at each statement. The statement
-- triggers of 20261128200000_catalog_version locked the single catalog_state row in the middle of a
-- transaction, so concurrent catalog changes waited for each other until commit, and two of them could
-- deadlock. Deferred constraint triggers run while the transaction commits, after all its statements,
-- and the function bumps once per transaction (a transaction-local setting remembers it), so the row is
-- locked only for the moment of the commit.

DROP TRIGGER IF EXISTS categories_catalog_version ON "categories";
DROP TRIGGER IF EXISTS products_catalog_version ON "products";
DROP TRIGGER IF EXISTS product_variants_catalog_version ON "product_variants";
DROP TRIGGER IF EXISTS product_images_catalog_version ON "product_images";
DROP TRIGGER IF EXISTS business_settings_catalog_version ON "business_settings";

CREATE OR REPLACE FUNCTION bump_catalog_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('saree.catalog_version_bumped', true) = 'yes' THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('saree.catalog_version_bumped', 'yes', true);
  INSERT INTO catalog_state (id, version, changed_at) VALUES (1, 1, now())
  ON CONFLICT (id) DO UPDATE SET version = catalog_state.version + 1, changed_at = now();
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER categories_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "categories"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE CONSTRAINT TRIGGER products_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "products"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE CONSTRAINT TRIGGER product_variants_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "product_variants"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE CONSTRAINT TRIGGER product_images_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "product_images"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
CREATE CONSTRAINT TRIGGER business_settings_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "business_settings"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();
