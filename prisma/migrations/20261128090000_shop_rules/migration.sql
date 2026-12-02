-- Shop rules (docs/storefront-plan.md, section 3): the business values the owner may change, in one place.
-- They are columns of the single business_settings row, each with the same limits as the Zod schema
-- (src/modules/settings/shop-rules.ts). The existing default_shipping_charge is the shipping-charge rule.
ALTER TABLE "business_settings"
  ADD COLUMN "cod_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "cod_fee" INTEGER NOT NULL DEFAULT 3900,
  ADD COLUMN "free_shipping_from" INTEGER DEFAULT 300000,
  ADD COLUMN "cod_max_order_total" INTEGER NOT NULL DEFAULT 1000000,
  ADD COLUMN "cod_max_open_orders" INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN "unpaid_hold_minutes" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN "unpaid_max_open_orders" INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN "few_left_at" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "return_window_days" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "auto_invoices" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "business_settings"
  ADD CONSTRAINT business_settings_shop_rules_chk CHECK (
    default_shipping_charge <= 10000000
    AND cod_fee BETWEEN 0 AND 50000
    AND (free_shipping_from IS NULL OR free_shipping_from BETWEEN 0 AND 100000000)
    AND cod_max_order_total BETWEEN 100 AND 100000000
    AND cod_max_open_orders BETWEEN 1 AND 20
    AND unpaid_hold_minutes BETWEEN 10 AND 240
    AND unpaid_max_open_orders BETWEEN 1 AND 20
    AND few_left_at BETWEEN 0 AND 100
    AND return_window_days BETWEEN 0 AND 30
  );

-- The cash on delivery fee: its own line on each order, stored with the order, so a new fee never
-- changes earlier orders. Only COD orders can have one, and it is part of the grand total.
ALTER TABLE "orders" ADD COLUMN "cod_fee" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "orders"
  ADD CONSTRAINT orders_cod_fee_chk CHECK (cod_fee BETWEEN 0 AND 50000 AND (payment_mode = 'COD' OR cod_fee = 0));

ALTER TABLE "orders" DROP CONSTRAINT orders_grand_total_chk;
ALTER TABLE "orders"
  ADD CONSTRAINT orders_grand_total_chk CHECK (
    grand_total = items_subtotal - order_discount_amount + shipping_charge + cod_fee
  );

-- Invoices copy the fee, like the shipping charge (no separate GST on either in the current design).
ALTER TABLE "invoices" ADD COLUMN "cod_fee" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "invoices" DROP CONSTRAINT invoices_amounts_chk;
ALTER TABLE "invoices"
  ADD CONSTRAINT invoices_amounts_chk CHECK (
    items_subtotal >= 0 AND discount_total >= 0 AND shipping_charge >= 0 AND cod_fee >= 0 AND taxable_total >= 0
    AND tax_total >= 0 AND cgst_total >= 0 AND sgst_total >= 0 AND igst_total >= 0
    AND grand_total = items_subtotal - discount_total + shipping_charge + cod_fee
    AND taxable_total + tax_total = items_subtotal - discount_total
    AND cgst_total + sgst_total + igst_total = tax_total
  );
