-- Home page banners: the big pictures of the shop's home page slideshow, managed in the admin
-- (Website → Home banners). The shop app's user may read them (scripts/db/roles.mjs); the app's and the
-- backup's rights come from the default privileges. A change shows on the website with the next request:
-- like the other catalog tables, a change bumps the catalog version when its transaction commits.

CREATE TABLE "home_banners" (
    "id" UUID NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "subtitle" VARCHAR(160),
    "image_key" VARCHAR(512) NOT NULL,
    "link_url" VARCHAR(300) NOT NULL,
    "button_label" VARCHAR(30) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "home_banners_pkey" PRIMARY KEY ("id"),
    -- Always a page of the shop itself ("/..."), never another site or a protocol-relative "//host".
    CONSTRAINT "home_banners_link_url_chk" CHECK ("link_url" ~ '^/([^/\\]|$)' AND "link_url" !~ '\\'),
    CONSTRAINT "home_banners_title_chk" CHECK (btrim("title") <> ''),
    CONSTRAINT "home_banners_button_label_chk" CHECK (btrim("button_label") <> '')
);

CREATE INDEX "home_banners_is_active_sort_order_idx" ON "home_banners"("is_active", "sort_order");

CREATE CONSTRAINT TRIGGER home_banners_catalog_version AFTER INSERT OR UPDATE OR DELETE ON "home_banners"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bump_catalog_version();

-- Banner pictures are uploaded with their own purpose (stored under banners/).
ALTER TABLE "pending_uploads" DROP CONSTRAINT "pending_uploads_purpose_chk";
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_purpose_chk"
  CHECK ("purpose" IN ('product', 'category', 'logo', 'banner'));
