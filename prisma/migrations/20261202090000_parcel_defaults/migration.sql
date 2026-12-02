-- The shop's usual parcel (Settings → Parcels): what one packed saree weighs and the box it goes in, so
-- the shipment form starts from the packaging the shop really uses. Columns of the single
-- business_settings row, with the same limits as the Zod schema (src/modules/settings/parcel.ts). The
-- defaults are what the shipment form used before (500 g, 35 × 25 × 5 cm), so nothing changes until the
-- owner sets them. Admin only: the shop app's database user is given no right on these columns.
ALTER TABLE "business_settings"
  ADD COLUMN "parcel_weight_grams" INTEGER NOT NULL DEFAULT 500,
  ADD COLUMN "parcel_length_cm" INTEGER NOT NULL DEFAULT 35,
  ADD COLUMN "parcel_width_cm" INTEGER NOT NULL DEFAULT 25,
  ADD COLUMN "parcel_height_cm" INTEGER NOT NULL DEFAULT 5;

ALTER TABLE "business_settings"
  ADD CONSTRAINT business_settings_parcel_chk CHECK (
    parcel_weight_grams BETWEEN 50 AND 5000
    AND parcel_length_cm BETWEEN 5 AND 150
    AND parcel_width_cm BETWEEN 5 AND 150
    AND parcel_height_cm BETWEEN 1 AND 100
  );
