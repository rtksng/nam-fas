-- Integrity constraints and triggers that the Prisma schema language cannot express.
-- Prisma does not manage CHECK constraints or triggers, so later `migrate dev` runs leave them intact.
-- Error codes: 23514 (check_violation) for invariant violations, 55000 (object_not_in_prerequisite_state)
-- for attempts to modify append-only / immutable records.

-- ───────────────────────────── Singletons & support tables ─────────────────────────────

ALTER TABLE admins
  ADD CONSTRAINT admins_singleton_chk CHECK (singleton = 1),
  ADD CONSTRAINT admins_session_version_chk CHECK (session_version >= 1),
  ADD CONSTRAINT admins_email_lower_chk CHECK (email = lower(email));

ALTER TABLE business_settings
  ADD CONSTRAINT business_settings_singleton_chk CHECK (id = 1),
  ADD CONSTRAINT business_settings_currency_chk CHECK (currency = 'INR'),
  ADD CONSTRAINT business_settings_amounts_chk CHECK (default_shipping_charge >= 0 AND default_low_stock_threshold >= 0),
  ADD CONSTRAINT business_settings_invoice_prefix_chk CHECK (invoice_prefix ~ '^[A-Z0-9]{1,5}$'),
  ADD CONSTRAINT business_settings_gstin_format_chk CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  ADD CONSTRAINT business_settings_gstin_required_chk CHECK (NOT gst_registered OR gstin IS NOT NULL);

ALTER TABLE rate_limit_buckets ADD CONSTRAINT rate_limit_buckets_count_chk CHECK (count >= 0);
ALTER TABLE number_sequences ADD CONSTRAINT number_sequences_value_chk CHECK (current_value >= 0);

-- ───────────────────────────── Catalogue ─────────────────────────────

ALTER TABLE categories
  ADD CONSTRAINT categories_display_order_chk CHECK (display_order >= 0),
  ADD CONSTRAINT categories_archived_chk CHECK ((status = 'ARCHIVED') = (archived_at IS NOT NULL));

ALTER TABLE products
  ADD CONSTRAINT products_cost_chk CHECK (cost_price >= 0),
  ADD CONSTRAINT products_price_chk CHECK (mrp > 0 AND selling_price > 0 AND selling_price <= mrp),
  ADD CONSTRAINT products_final_price_chk CHECK (final_price > 0 AND final_price <= selling_price),
  ADD CONSTRAINT products_discount_chk CHECK (
    (discount_type = 'NONE' AND discount_value = 0 AND final_price = selling_price)
    OR (discount_type = 'PERCENTAGE' AND discount_value > 0 AND discount_value < 10000
        AND final_price = selling_price - round(selling_price::numeric * discount_value / 10000)::integer)
    OR (discount_type = 'FIXED' AND discount_value > 0 AND discount_value < selling_price
        AND final_price = selling_price - discount_value)
  ),
  ADD CONSTRAINT products_tax_rate_chk CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 10000),
  ADD CONSTRAINT products_hsn_chk CHECK (hsn_code IS NULL OR hsn_code ~ '^[0-9]{4,8}$'),
  ADD CONSTRAINT products_dimensions_chk CHECK (
    (saree_length_cm IS NULL OR saree_length_cm > 0)
    AND (saree_width_cm IS NULL OR saree_width_cm > 0)
    AND (weight_grams IS NULL OR weight_grams > 0)
    AND (package_length_cm IS NULL OR package_length_cm > 0)
    AND (package_width_cm IS NULL OR package_width_cm > 0)
    AND (package_height_cm IS NULL OR package_height_cm > 0)
  ),
  ADD CONSTRAINT products_specs_array_chk CHECK (jsonb_typeof(additional_specs) = 'array'),
  ADD CONSTRAINT products_archived_chk CHECK ((status = 'ARCHIVED') = (archived_at IS NOT NULL));

ALTER TABLE product_variants
  ADD CONSTRAINT product_variants_cost_chk CHECK (cost_price IS NULL OR cost_price >= 0),
  ADD CONSTRAINT product_variants_price_chk CHECK (selling_price IS NULL OR selling_price > 0),
  ADD CONSTRAINT product_variants_default_marker_chk CHECK (
    (is_default AND default_for_product_id = product_id) OR (NOT is_default AND default_for_product_id IS NULL)
  ),
  ADD CONSTRAINT product_variants_archived_chk CHECK ((status = 'ARCHIVED') = (archived_at IS NOT NULL));

ALTER TABLE product_images
  ADD CONSTRAINT product_images_dimensions_chk CHECK (width > 0 AND height > 0 AND size_bytes > 0),
  ADD CONSTRAINT product_images_sort_chk CHECK (sort_order >= 0);

-- ───────────────────────────── Inventory ─────────────────────────────

ALTER TABLE inventory
  ADD CONSTRAINT inventory_non_negative_chk CHECK (physical_quantity >= 0 AND reserved_quantity >= 0 AND damaged_quantity >= 0),
  ADD CONSTRAINT inventory_reserved_le_physical_chk CHECK (reserved_quantity <= physical_quantity),
  ADD CONSTRAINT inventory_available_chk CHECK (available_quantity = physical_quantity - reserved_quantity),
  ADD CONSTRAINT inventory_threshold_chk CHECK (low_stock_threshold IS NULL OR low_stock_threshold >= 0);

ALTER TABLE inventory_movements
  ADD CONSTRAINT inventory_movements_quantity_chk CHECK (quantity > 0),
  ADD CONSTRAINT inventory_movements_arithmetic_chk CHECK (
    stock_after = stock_before + stock_delta
    AND reserved_after = reserved_before + reserved_delta
    AND damaged_after = damaged_before + damaged_delta
  ),
  ADD CONSTRAINT inventory_movements_non_negative_chk CHECK (
    stock_before >= 0 AND stock_after >= 0 AND reserved_before >= 0 AND reserved_after >= 0
    AND damaged_before >= 0 AND damaged_after >= 0 AND reserved_after <= stock_after
  ),
  ADD CONSTRAINT inventory_movements_type_deltas_chk CHECK (
    CASE type
      WHEN 'OPENING_STOCK' THEN stock_delta = quantity AND reserved_delta = 0 AND damaged_delta = 0
      WHEN 'REPLENISHMENT' THEN stock_delta = quantity AND reserved_delta = 0 AND damaged_delta = 0
      WHEN 'ORDER_RESERVATION' THEN stock_delta = 0 AND reserved_delta = quantity AND damaged_delta = 0
      WHEN 'RESERVATION_RELEASE' THEN stock_delta = 0 AND reserved_delta = -quantity AND damaged_delta = 0
      WHEN 'ORDER_SHIPMENT' THEN stock_delta = -quantity AND reserved_delta = -quantity AND damaged_delta = 0
      WHEN 'CUSTOMER_RETURN' THEN reserved_delta = 0 AND stock_delta >= 0 AND damaged_delta >= 0 AND stock_delta + damaged_delta = quantity
      WHEN 'RETURN_TO_ORIGIN' THEN reserved_delta = 0 AND stock_delta >= 0 AND damaged_delta >= 0 AND stock_delta + damaged_delta = quantity
      WHEN 'DAMAGED' THEN stock_delta = -quantity AND reserved_delta = 0 AND damaged_delta = quantity
      WHEN 'MANUAL_ADJUSTMENT' THEN reserved_delta = 0 AND (
        (stock_delta <> 0 AND abs(stock_delta) = quantity AND damaged_delta = 0)
        OR (stock_delta = 0 AND damaged_delta = -quantity)
      )
      WHEN 'RECONCILIATION' THEN reserved_delta = 0 AND damaged_delta = 0 AND stock_delta <> 0 AND abs(stock_delta) = quantity
      ELSE false
    END
  ),
  ADD CONSTRAINT inventory_movements_order_ref_chk CHECK (
    type NOT IN ('ORDER_RESERVATION', 'RESERVATION_RELEASE', 'ORDER_SHIPMENT', 'CUSTOMER_RETURN', 'RETURN_TO_ORIGIN')
    OR (order_id IS NOT NULL AND reference_key IS NOT NULL)
  ),
  ADD CONSTRAINT inventory_movements_reason_chk CHECK (
    type NOT IN ('MANUAL_ADJUSTMENT', 'DAMAGED', 'RECONCILIATION')
    OR (reason IS NOT NULL AND length(btrim(reason)) > 0)
  );

-- ───────────────────────────── Customers ─────────────────────────────

ALTER TABLE customers
  ADD CONSTRAINT customers_phone_chk CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT customers_email_lower_chk CHECK (email IS NULL OR email = lower(email));

ALTER TABLE customer_addresses
  ADD CONSTRAINT customer_addresses_phone_chk CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT customer_addresses_pincode_chk CHECK (pincode ~ '^[0-9A-Za-z][0-9A-Za-z -]{2,9}$'),
  ADD CONSTRAINT customer_addresses_default_marker_chk CHECK (
    (is_default AND default_for_customer_id = customer_id) OR (NOT is_default AND default_for_customer_id IS NULL)
  );

-- ───────────────────────────── Orders ─────────────────────────────

ALTER TABLE orders
  ADD CONSTRAINT orders_subtotal_chk CHECK (items_subtotal > 0),
  ADD CONSTRAINT orders_discount_chk CHECK (
    order_discount_value >= 0 AND order_discount_amount >= 0 AND order_discount_amount <= items_subtotal
    AND (order_discount_type <> 'NONE' OR (order_discount_value = 0 AND order_discount_amount = 0))
  ),
  ADD CONSTRAINT orders_shipping_chk CHECK (shipping_charge >= 0),
  ADD CONSTRAINT orders_tax_chk CHECK (tax_total >= 0 AND tax_total <= items_subtotal - order_discount_amount),
  ADD CONSTRAINT orders_grand_total_chk CHECK (grand_total = items_subtotal - order_discount_amount + shipping_charge),
  ADD CONSTRAINT orders_cost_chk CHECK (total_cost >= 0),
  ADD CONSTRAINT orders_paid_chk CHECK (
    amount_paid >= 0 AND amount_refunded >= 0 AND amount_refunded <= amount_paid AND amount_paid <= grand_total
  ),
  ADD CONSTRAINT orders_cancelled_chk CHECK (
    status <> 'CANCELLED' OR (cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL)
  ),
  ADD CONSTRAINT orders_addresses_json_chk CHECK (
    jsonb_typeof(shipping_address) = 'object' AND (billing_address IS NULL OR jsonb_typeof(billing_address) = 'object')
  ),
  ADD CONSTRAINT orders_phone_chk CHECK (customer_phone ~ '^\+[1-9][0-9]{7,14}$');

ALTER TABLE order_items
  ADD CONSTRAINT order_items_quantity_chk CHECK (quantity > 0),
  ADD CONSTRAINT order_items_price_chk CHECK (unit_price > 0 AND unit_price <= unit_mrp),
  ADD CONSTRAINT order_items_discount_chk CHECK (unit_discount >= 0 AND unit_discount < unit_price),
  ADD CONSTRAINT order_items_final_price_chk CHECK (unit_final_price = unit_price - unit_discount),
  ADD CONSTRAINT order_items_cost_chk CHECK (unit_cost >= 0),
  ADD CONSTRAINT order_items_subtotal_chk CHECK (line_subtotal = unit_final_price * quantity),
  ADD CONSTRAINT order_items_share_chk CHECK (order_discount_share >= 0 AND order_discount_share <= line_subtotal),
  ADD CONSTRAINT order_items_total_chk CHECK (line_total = line_subtotal - order_discount_share),
  ADD CONSTRAINT order_items_tax_chk CHECK (
    tax_rate_bps >= 0 AND tax_rate_bps <= 10000 AND tax_amount >= 0 AND taxable_value >= 0
    AND taxable_value + tax_amount = line_total
  );

ALTER TABLE order_returns
  ADD CONSTRAINT order_returns_received_chk CHECK ((status = 'RECEIVED') = (received_at IS NOT NULL)),
  ADD CONSTRAINT order_returns_cancelled_chk CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL));

ALTER TABLE order_return_items
  ADD CONSTRAINT order_return_items_quantity_chk CHECK (
    quantity > 0 AND restocked_quantity >= 0 AND damaged_quantity >= 0
    AND restocked_quantity + damaged_quantity <= quantity
  );

-- ───────────────────────────── Payments ─────────────────────────────

ALTER TABLE payments
  ADD CONSTRAINT payments_amount_chk CHECK (amount > 0),
  ADD CONSTRAINT payments_voided_chk CHECK (
    (status = 'VOIDED') = (voided_at IS NOT NULL) AND (status <> 'VOIDED' OR void_reason IS NOT NULL)
  ),
  ADD CONSTRAINT payments_cod_shipment_chk CHECK (method <> 'COD' OR shipment_id IS NOT NULL);

ALTER TABLE refunds ADD CONSTRAINT refunds_amount_chk CHECK (amount > 0);

ALTER TABLE cod_settlements
  ADD CONSTRAINT cod_settlements_amounts_chk CHECK (
    cod_amount >= 0 AND collected_amount > 0 AND settled_amount >= 0 AND deduction_amount >= 0
    AND settled_amount + deduction_amount <= collected_amount
  ),
  ADD CONSTRAINT cod_settlements_status_chk CHECK (
    (status = 'PENDING' AND settled_amount + deduction_amount = 0)
    OR (status = 'PARTIALLY_SETTLED' AND settled_amount + deduction_amount > 0 AND settled_amount + deduction_amount < collected_amount)
    OR (status = 'SETTLED' AND settled_amount + deduction_amount = collected_amount)
  );

-- ───────────────────────────── Shipping ─────────────────────────────

ALTER TABLE shipments
  ADD CONSTRAINT shipments_cod_chk CHECK (cod_amount >= 0 AND (payment_mode = 'COD' OR cod_amount = 0)),
  ADD CONSTRAINT shipments_package_chk CHECK (
    package_weight_grams > 0 AND package_length_cm > 0 AND package_width_cm > 0 AND package_height_cm > 0
  ),
  ADD CONSTRAINT shipments_costs_chk CHECK (
    shipping_charge_to_customer >= 0 AND (actual_courier_cost IS NULL OR actual_courier_cost >= 0)
    AND (rto_charges IS NULL OR rto_charges >= 0) AND delivery_attempts >= 0
  ),
  ADD CONSTRAINT shipments_active_marker_chk CHECK (
    (status = 'CANCELLED') = (active_for_order_id IS NULL)
    AND (active_for_order_id IS NULL OR active_for_order_id = order_id)
  ),
  ADD CONSTRAINT shipments_cancelled_chk CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL);

-- ───────────────────────────── Invoices ─────────────────────────────

ALTER TABLE invoices
  ADD CONSTRAINT invoices_active_marker_chk CHECK (
    (status = 'ISSUED') = (active_for_order_id IS NOT NULL)
    AND (active_for_order_id IS NULL OR active_for_order_id = order_id)
  ),
  ADD CONSTRAINT invoices_cancelled_chk CHECK (
    status <> 'CANCELLED' OR (cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL)
  ),
  ADD CONSTRAINT invoices_amounts_chk CHECK (
    items_subtotal >= 0 AND discount_total >= 0 AND shipping_charge >= 0 AND taxable_total >= 0
    AND tax_total >= 0 AND cgst_total >= 0 AND sgst_total >= 0 AND igst_total >= 0
    AND grand_total = items_subtotal - discount_total + shipping_charge
    AND taxable_total + tax_total = items_subtotal - discount_total
    AND cgst_total + sgst_total + igst_total = tax_total
  ),
  ADD CONSTRAINT invoices_financial_year_chk CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$');

-- ───────────────────────────── Append-only / immutable records ─────────────────────────────

CREATE FUNCTION reject_modification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER inventory_movements_immutable BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER order_status_history_immutable BEFORE UPDATE OR DELETE ON order_status_history
  FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER shipment_events_immutable BEFORE UPDATE OR DELETE ON shipment_events
  FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER refunds_immutable BEFORE UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_modification();

-- Business records are archived, never deleted.
CREATE TRIGGER orders_no_delete BEFORE DELETE ON orders FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER products_no_delete BEFORE DELETE ON products FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER product_variants_no_delete BEFORE DELETE ON product_variants FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER customers_no_delete BEFORE DELETE ON customers FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER invoices_no_delete BEFORE DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION reject_modification();
CREATE TRIGGER inventory_no_delete BEFORE DELETE ON inventory FOR EACH ROW EXECUTE FUNCTION reject_modification();

-- Payments: only SUCCEEDED -> VOIDED (with reason) and notes may change.
CREATE FUNCTION guard_payment_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['status', 'voided_at', 'void_reason', 'notes', 'updated_at'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'voided_at', 'void_reason', 'notes', 'updated_at']) THEN
    RAISE EXCEPTION 'payment records are immutable except for voiding and notes' USING ERRCODE = '55000';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'SUCCEEDED' AND NEW.status = 'VOIDED') THEN
    RAISE EXCEPTION 'payment status cannot change from % to %', OLD.status, NEW.status USING ERRCODE = '55000';
  END IF;
  IF OLD.status = 'VOIDED' AND (NEW.voided_at IS DISTINCT FROM OLD.voided_at OR NEW.void_reason IS DISTINCT FROM OLD.void_reason) THEN
    RAISE EXCEPTION 'voided payments cannot be modified' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_guard_update BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION guard_payment_update();

-- Invoices: issued snapshots never change; only ISSUED -> CANCELLED is allowed.
CREATE FUNCTION guard_invoice_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'cancelled invoices cannot be modified' USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'cancelled_at', 'cancellation_reason', 'active_for_order_id'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'cancelled_at', 'cancellation_reason', 'active_for_order_id']) THEN
    RAISE EXCEPTION 'issued invoices are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_guard_update BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION guard_invoice_update();

-- ───────────────────────────── State machines ─────────────────────────────

CREATE FUNCTION guard_order_status_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = 'PENDING' AND NEW.status IN ('CONFIRMED', 'CANCELLED'))
    OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED'))
    OR (OLD.status = 'PACKED' AND NEW.status IN ('SHIPPED', 'DELIVERED', 'CANCELLED'))
    OR (OLD.status = 'SHIPPED' AND NEW.status IN ('DELIVERED', 'RETURNED'))
    OR (OLD.status = 'DELIVERED' AND NEW.status = 'RETURNED')
  ) THEN
    RAISE EXCEPTION 'invalid order status transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER orders_status_transition BEFORE UPDATE OF status ON orders
  FOR EACH ROW EXECUTE FUNCTION guard_order_status_transition();

-- Orders are created as PENDING; items can only change while the order is PENDING.
CREATE FUNCTION guard_order_insert_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'PENDING' THEN
    RAISE EXCEPTION 'orders must be created as PENDING' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER orders_insert_pending BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION guard_order_insert_status();

CREATE FUNCTION guard_order_items_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status "OrderStatus";
BEGIN
  SELECT status INTO v_status FROM orders WHERE id = COALESCE(NEW.order_id, OLD.order_id);
  IF FOUND AND v_status <> 'PENDING' THEN
    RAISE EXCEPTION 'order items can only change while the order is PENDING (status %)', v_status USING ERRCODE = '55000';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER order_items_guard_change BEFORE INSERT OR UPDATE OR DELETE ON order_items
  FOR EACH ROW EXECUTE FUNCTION guard_order_items_change();

CREATE FUNCTION guard_shipment_terminal_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('DELIVERED', 'RTO_DELIVERED', 'CANCELLED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'shipment in terminal status % cannot change to %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shipments_terminal_status BEFORE UPDATE OF status ON shipments
  FOR EACH ROW EXECUTE FUNCTION guard_shipment_terminal_status();

-- ───────────────────────────── Cross-row financial invariants (checked at COMMIT) ─────────────────────────────

-- Order header totals must equal the sum of their lines.
CREATE FUNCTION check_order_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_order_id uuid;
  o RECORD;
  s RECORD;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    v_order_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_order_id := OLD.order_id;
  ELSE
    v_order_id := NEW.order_id;
  END IF;

  SELECT items_subtotal, order_discount_amount, tax_total, total_cost INTO o FROM orders WHERE id = v_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*) AS n,
         COALESCE(sum(line_subtotal), 0) AS subtotal,
         COALESCE(sum(order_discount_share), 0) AS discount,
         COALESCE(sum(tax_amount), 0) AS tax,
         COALESCE(sum(unit_cost::bigint * quantity), 0) AS cost
    INTO s FROM order_items WHERE order_id = v_order_id;

  IF s.n = 0 THEN
    RAISE EXCEPTION 'order % has no items', v_order_id USING ERRCODE = '23514';
  END IF;
  IF s.subtotal <> o.items_subtotal OR s.discount <> o.order_discount_amount OR s.tax <> o.tax_total OR s.cost <> o.total_cost THEN
    RAISE EXCEPTION 'order % totals do not match its items', v_order_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER orders_totals_consistency AFTER INSERT OR UPDATE ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_totals();
CREATE CONSTRAINT TRIGGER order_items_totals_consistency AFTER INSERT OR UPDATE OR DELETE ON order_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_totals();

-- orders.amount_paid / amount_refunded must equal the payment and refund records, and no payment may be
-- refunded beyond its (succeeded) amount.
CREATE FUNCTION check_order_payment_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_order_id uuid;
  v_paid bigint;
  v_refunded bigint;
  v_amount_paid integer;
  v_amount_refunded integer;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    v_order_id := NEW.id;
  ELSE
    v_order_id := NEW.order_id;
  END IF;

  SELECT amount_paid, amount_refunded INTO v_amount_paid, v_amount_refunded FROM orders WHERE id = v_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO v_paid FROM payments WHERE order_id = v_order_id AND status = 'SUCCEEDED';
  SELECT COALESCE(sum(amount), 0) INTO v_refunded FROM refunds WHERE order_id = v_order_id;

  IF v_paid <> v_amount_paid OR v_refunded <> v_amount_refunded THEN
    RAISE EXCEPTION 'order % payment totals do not match payment records', v_order_id USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM payments p
      JOIN refunds r ON r.payment_id = p.id
     WHERE p.order_id = v_order_id
     GROUP BY p.id, p.amount, p.status
    HAVING sum(r.amount) > CASE WHEN p.status = 'SUCCEEDED' THEN p.amount ELSE 0 END
  ) THEN
    RAISE EXCEPTION 'order % has refunds exceeding their payment', v_order_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER orders_payment_consistency AFTER INSERT OR UPDATE OF amount_paid, amount_refunded ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_payment_totals();
CREATE CONSTRAINT TRIGGER payments_payment_consistency AFTER INSERT OR UPDATE ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_payment_totals();
CREATE CONSTRAINT TRIGGER refunds_payment_consistency AFTER INSERT ON refunds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_order_payment_totals();
