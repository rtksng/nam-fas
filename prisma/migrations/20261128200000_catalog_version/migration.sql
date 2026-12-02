-- The catalog version (docs/storefront-plan.md section 4): one number the shop app keys its catalog
-- cache with. The admin app runs in another process, so it cannot clear the shop app cache itself;
-- instead every change to the catalog tables or the business settings bumps this number in the same
-- transaction (statement triggers below), and the shop app reads it on each request.

CREATE TABLE "catalog_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "version" BIGINT NOT NULL DEFAULT 1,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalog_state_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "catalog_state_singleton_chk" CHECK ("id" = 1),
    CONSTRAINT "catalog_state_version_chk" CHECK ("version" >= 1)
);

INSERT INTO "catalog_state" ("id", "version") VALUES (1, 1);

-- Upsert, so the row comes back by itself if it was ever removed (the tests empty every table).
CREATE OR REPLACE FUNCTION bump_catalog_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO catalog_state (id, version, changed_at) VALUES (1, 1, now())
  ON CONFLICT (id) DO UPDATE SET version = catalog_state.version + 1, changed_at = now();
  RETURN NULL;
END;
$$;

CREATE TRIGGER categories_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "categories"
  FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER products_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "products"
  FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER product_variants_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "product_variants"
  FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER product_images_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "product_images"
  FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_version();
CREATE TRIGGER business_settings_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "business_settings"
  FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_version();
