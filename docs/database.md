# Database

PostgreSQL (any provider, 15+), managed with Prisma migrations. Source of truth:
[`prisma/schema.prisma`](../prisma/schema.prisma) plus the hand-written SQL migration that adds
CHECK constraints and immutability triggers.

## Entity relationship diagram

```mermaid
erDiagram
  admins ||--o{ admin_sessions : has
  admins ||--o{ admin_recovery_codes : has
  admins ||--o{ admin_login_steps : signs_in_with
  admins ||--o{ audit_logs : performs
  categories ||--o{ products : groups
  products ||--|{ product_variants : has
  products ||--o{ product_images : has
  product_variants ||--o{ product_images : "optional"
  product_variants ||--|| inventory : stocked_as
  inventory ||--o{ inventory_movements : ledger
  customers ||--o{ customer_addresses : has
  customers ||--o| customer_users : "website account"
  customer_users ||--o{ customer_sessions : has
  customer_users ||--o{ customer_accounts : signs_in_with
  customers ||--o{ audit_logs : "performs (website)"
  customer_users ||--o{ order_requests : files
  orders ||--o{ return_requests : "asked about"
  return_requests ||--o{ return_request_photos : has
  return_requests |o--o| order_returns : becomes
  order_requests }o--o| orders : places
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  product_variants ||--o{ order_items : sold_as
  orders ||--o{ order_status_history : timeline
  orders ||--o{ order_returns : has
  order_returns ||--|{ order_return_items : contains
  order_items ||--o{ order_return_items : returned_as
  orders ||--o{ payments : paid_by
  payments ||--o{ refunds : refunded_by
  orders ||--o{ shipments : fulfilled_by
  shipments ||--o{ shipment_events : tracked_by
  shipments ||--o| cod_settlements : settles
  payments ||--o| cod_settlements : collected_as
  orders ||--o{ invoices : billed_by
  orders ||--o{ inventory_movements : causes
```

Support tables: `business_settings` (singleton), `number_sequences` (gapless counters),
`idempotency_records`, `rate_limit_buckets`, and website sign-in's `customer_verifications` and
`customer_rate_limits`.

## Tables

| Table | Purpose | Notes |
| --- | --- | --- |
| admins | The single administrator | `singleton = 1` UNIQUE + CHECK; `session_version` invalidates sessions; two-step sign-in: `totp_secret` (sealed with `ADMIN_TOTP_KEY`), `totp_enabled_at`, `totp_last_step` (no code twice), a pending set-up (`totp_pending_*`) |
| admin_sessions | Server-side session rows referenced by the JWT | revoked on logout / password change / two-step sign-in turned on or off (other devices) |
| admin_recovery_codes | The 10 two-step recovery codes | SHA-256 hashes only; `used_at` set once; UNIQUE `(admin_id, code_hash)` |
| admin_login_steps | Half-done sign-ins | `SECOND_FACTOR` (password right, waiting 5 min for the code; `attempts` ≤ 5) and `SESSION_TICKET` (single use, 60 s); token SHA-256 hashes only |
| categories | Dynamic product categories | slug UNIQUE; ACTIVE / INACTIVE / ARCHIVED |
| products | Saree catalogue | product_code, sku, slug UNIQUE; structured saree attributes + `additional_specs` JSON; GST-inclusive pricing in paise |
| product_variants | Colour/pattern/design variants | sku UNIQUE; internal default variant for single-SKU products (`default_for_product_id` UNIQUE); NULL price = inherit product price |
| product_images | Image references (keys only) | lowest `sort_order` = primary image |
| inventory | Stock buckets per variant | `available = physical − reserved` CHECK |
| inventory_movements | Immutable stock ledger | before/after balances; `reference_key` UNIQUE |
| customers / customer_addresses | Customer master data | phone normalized to E.164; `account_deleted_at` marks a deleted website account (set once; a trigger clears `notes` in the same update; the shop app may mark only a customer with a website account) |
| customer_users | Website customer accounts (Better Auth's users) | `email` UNIQUE and lower-case (CHECK); `customer_id` UNIQUE, NULL until linked (the person's first save of a name and phone, or a verified email that exactly one customer without an account has); FK to `customers` RESTRICT |
| customer_sessions | Website sessions | `token` UNIQUE; 7 days, renewed daily while used; deleted with the account; expired ones removed hourly |
| customer_accounts | The Google sign-in linked to a website account (email codes need no row here) | UNIQUE `(provider_id, account_id)`; Google's tokens sealed with `BETTER_AUTH_SECRET` |
| customer_verifications | Pending sign-in and email-change codes | the code as a hash only; 5 minutes; expired ones removed hourly |
| pending_uploads | Uploaded images not yet known to be in use | `key` PK; written before the files; the admin app deletes the files of those unused after 24 hours, hourly, and drops the row either way |
| home_banners | The home page slideshow (admin: Home page banners) | at most 8 (the service); `link_url` CHECK: a page of the shop (`/…`, never `//host` or a backslash); title and button text not blank; deleting one is allowed (nothing refers to a banner); changes bump the catalog version |
| cod_remittances | Each COD remittance (or correction, negative) of a settlement | append-only (immutability trigger; the app user has INSERT and SELECT only); `settled_amount` is their sum; the cash figures date each on its own day |
| customer_rate_limits | Better Auth's own request counters | `key` UNIQUE; day-old ones removed hourly (the code limits per address and network use `rate_limit_buckets`) |
| orders / order_items | Orders with order-time snapshots | money identity CHECKs (`grand_total` includes `cod_fee`); `amount_paid ≤ grand_total`; `cod_fee` 0–₹500 and only on COD orders; website checkout: `gateway_order_id` (the Razorpay order, UNIQUE), `payment_due_at` (AWAITING_PAYMENT only, with source WEBSITE and PREPAID: `orders_checkout_chk`), `payment_expired_at` (cancelled for not being paid in time), and the phone check of website COD orders (`phone_check_required`, `phone_checked_at`, `phone_checked_by`; never packed, shipped or delivered unchecked: `orders_phone_check_chk`) |
| return_requests / return_request_photos | Website return requests and their photos (storefront step 7) | one waiting request per order (`open_for_order_id` UNIQUE, set while PENDING); APPROVED ⇔ `order_return_id` (the customer return it became, UNIQUE); DECLINED needs `decision_note`; a decided request and what was asked never change (triggers); inserts only for the customer's own order (and from the shop app only for a website customer). Photos: WebP only, at most 3 MB and 2,000 px a side, `size_bytes` = the stored bytes, at most 4 to a request of the same customer (trigger), deleted with the request or the account |
| order_requests | What the shop app asks the admin app to do (place an order, start its payment, cancel an order) | UNIQUE `(account_id, kind, idempotency_key)`; PENDING → PROCESSING → DONE (with the order) or REJECTED (with the error), or ABANDONED (nobody started it in time); a finished request never changes, nor what was asked; an insert must come from the account linked to its customer and be about that customer's own order (triggers); finished ones removed after 30 days |
| order_status_history | Immutable status timeline | |
| order_returns / order_return_items | Customer returns and RTOs | stock restored only on RECEIVED |
| payments / refunds | Payment records (manual, COD collections, Razorpay) | `(method, transaction_reference)` UNIQUE; refunds immutable; `RAZORPAY` payments carry Razorpay's payment id, the payment link, how the customer paid and Razorpay's fee and GST (`payment_link_id`, `gateway_*`), only they have those columns, and they are never voided (`payments_razorpay_chk`) |
| payment_links | Razorpay payment links for an order's balance due | `reference_id` and `razorpay_link_id` UNIQUE; `open_order_id` = the order while the link is CREATING or ACTIVE, else NULL, and UNIQUE: one open link per order; at least ₹1; a confirmed link has Razorpay's id and address; paid and cancelled times match the status; never deleted |
| gateway_refunds | Refunds through Razorpay while they settle | REQUESTED → PENDING → PROCESSED or FAILED; `idempotency_key` (sent as `X-Refund-Idempotency`), `razorpay_refund_id` and `refund_id` UNIQUE; a PROCESSED one points to its `refunds` row; settled ones never change and none ever changes its payment, amount or keys (trigger); recorded refunds plus those still on their way never exceed the payment (deferred trigger); `external` = made in the Razorpay Dashboard; never deleted |
| reconciliation_runs | The daily comparison with Razorpay | UNIQUE `(provider, day)`: one row per business-local day; RUNNING, MATCHED, DIFFERENCES or FAILED; `fixed` and `differences` JSON arrays; a matched day lists no differences and a finished day says when (CHECK) |
| catalog_state | The catalog version: one row the shop app keys its catalog cache with | id = 1 (CHECK); deferred triggers on `categories`, `products`, `product_variants`, `product_images`, `home_banners` and `business_settings` bump `version` once per changing transaction, as it commits (`bump_catalog_version()`: an upsert, so the row comes back if it was ever removed; at commit, so concurrent catalog changes never wait on the row mid-transaction); stock changes do not bump it |
| webhook_events | Webhooks from Razorpay and the courier, stored before they are handled | `provider` RAZORPAY or DELHIVERY (CHECK); UNIQUE `(provider, event_id)` (a repeated delivery is stored once: `sha256-…` of the exact body, for Razorpay and the courier alike; Razorpay's own event id is kept in the payload); `payload` holds only what handling needs (Razorpay's ids; the courier's AWBs and tracking updates); PENDING → PROCESSING → PROCESSED, IGNORED or FAILED; `(status, next_attempt_at)` index for the worker; handled ones are deleted after 30 days |
| shipments / shipment_events | Courier shipments and tracking | one active shipment per order; `dedupe_key` UNIQUE |
| cod_settlements | COD remittance tracking | `settled + deductions ≤ collected` |
| invoices | Immutable invoice snapshots | number UNIQUE; one ISSUED invoice per order; `cod_fee` copied from the order |
| business_settings | Shop configuration and the shop rules | id = 1 CHECK; `email_notifications` JSON = the owner's on/off switches per customer email; shop-rule columns (`cod_enabled`, `cod_fee`, `free_shipping_from`, `cod_max_order_total`, `cod_max_open_orders`, `unpaid_hold_minutes`, `unpaid_max_open_orders`, `few_left_at`, `return_window_days`, `auto_invoices`, plus `default_shipping_charge`) held to the limits of `src/modules/settings/shop-rules.ts` by `business_settings_shop_rules_chk`; the usual parcel (`parcel_weight_grams`, `parcel_length_cm`, `parcel_width_cm`, `parcel_height_cm`; admin only, the shop app's user has no right on them) held to `src/modules/settings/parcel.ts` by `business_settings_parcel_chk` |
| email_messages | Outbox and log of customer emails and the admin's security alerts | written in the business transaction that causes them; `dedupe_key` UNIQUE (one email per event; hourly keys for repeatable alerts); `(status, next_attempt_at)` index for the senders; no order exactly for test emails, security alerts and customer sign-in codes (CHECK); a sign-in code is wiped from `payload` once sent, given up or skipped; the shop app's database user may add only a new sign-in code email (trigger `email_messages_shop_guard`) |
| audit_logs | Immutable activity log | no passwords/tokens/PII; the actor is the admin (`admin_id`) or a website customer (`customer_id`), never both (`audit_logs_one_actor_chk`); the shop app's database user may add entries only as a customer (trigger `audit_logs_shop_guard`) |

## Database users

The app connects as `saree_app`, which owns nothing: it reads and writes rows, but cannot change or drop
tables, disable triggers, TRUNCATE or read `_prisma_migrations`. `saree_owner` owns the database and
every table and is used only for migrations, restores and grants; `saree_backup` reads everything.
The app user's rights also mirror the triggers below: no UPDATE or DELETE on the append-only tables
(`inventory_movements`, `order_status_history`, `shipment_events`, `refunds`, `audit_logs`), no DELETE on
`orders`, `products`, `product_variants`, `customers`, `payments`, `payment_links`, `gateway_refunds`,
`invoices` and `inventory`. Tables
that later migrations create get the app's and the backup's rights automatically (default privileges);
`pnpm db:deploy` re-applies the table-specific limits. The shop app's user, `saree_store`, gets no
default rights at all: only the table rights listed in `STORE_TABLE_RIGHTS` (`scripts/db/roles.mjs`:
INSERT on `webhook_events`, the rate limits in `rate_limit_buckets`, the five `customer_*` sign-in
tables and `customer_addresses`), the columns listed in `STORE_COLUMN_READS` (the public catalog: shop
details and rules, categories, products, variants, photos, the home banners, available stock and the catalog version;
a customer's id, name, phone and email; orders and their items as the customer sees them; the answers
to its order requests) and the columns listed in `STORE_COLUMN_WRITES` (adding and changing a
customer's name, phone and email; adding audit entries and sign-in code emails, held by the two
triggers above; filing order requests and giving up on one nobody started), and for "My orders" whole-table rights to
file return requests and their photos (not decide them) plus column reads of returns, shipments (courier,
tracking number and link), the customer's invoices (number, status and the stored snapshot) and
refunds on their way. A customer's notes, the audit log and the email outbox cannot be read at all. Cost prices, SKUs, product codes, physical, reserved
and damaged stock, tax details, the shop's addresses and its email switches cannot be read at all
(`SELECT *` on those tables is refused). Setup and details: [operations.md](operations.md#database-users).

## Integrity guarantees enforced by the database

- **Uniqueness:** SKU (products, variants), product slug and code, category slug, order number,
  invoice number, admin email, payment `(method, reference)`, AWB per provider, movement
  `reference_key`, shipment event `dedupe_key`, payment link reference and Razorpay id, Razorpay refund
  id and idempotency key, webhook event id, website account email, linked customer per website
  account, session token, `(provider_id, account_id)` of a sign-in method.
- **"At most one" markers** (nullable UNIQUE columns): default variant per product, default address per
  customer, active shipment per order, ISSUED invoice per order, open payment link per order.
- **Composite foreign keys** keep denormalized pairs consistent: `(variant_id, product_id)` on
  inventory, movements and order items; `(payment_id, order_id)` on refunds and refunds through
  Razorpay.
- **CHECK constraints:** non-negative stock buckets, `available = physical − reserved`,
  `reserved ≤ physical`; movement arithmetic (`after = before + delta`); positive quantities and
  amounts; price rules (`0 < selling ≤ MRP`, `0 < final ≤ selling`); order money identities
  (`unit_final = unit_price − unit_discount`, `line_subtotal = unit_final × qty`,
  `line_total = line_subtotal − share`, `taxable + tax = line_total`,
  `grand_total = items_subtotal − discount + shipping + cod_fee`, `0 ≤ refunded ≤ paid ≤ grand_total`);
  COD settlement bounds; singleton rows; GSTIN required when GST-registered; two-step sign-in is on
  exactly when a secret is stored, a pending set-up always has an expiry, sign-in step methods are
  `PASSWORD` / `TOTP` / `RECOVERY_CODE`; website account emails are lower-case; an audit entry has at
  most one actor; an order waiting for its online payment is a website prepaid order with a due time.
- **State machine triggers:** order status (`PENDING → AWAITING_PAYMENT → CONFIRMED/CANCELLED` beside
  the admin's path), shipments, and order requests (`order_requests_guard_update`: the shop app may only
  turn PENDING into ABANDONED).
- **Immutability triggers:** `inventory_movements`, `order_status_history`, `shipment_events`,
  `refunds`, `audit_logs` reject UPDATE and DELETE (and the app's database user has no right to
  either); `invoices` reject DELETE and any UPDATE other than cancellation fields; `payments`,
  `payment_links` and `gateway_refunds` reject DELETE; a settled refund through Razorpay rejects any
  change.
- **Shop app guards** (triggers that check `current_user = 'saree_store'`): the shop app
  may add only a pending sign-in code email without an order (`email_messages_shop_guard`), and only
  audit entries with a customer and no admin as the actor (`audit_logs_shop_guard`). So a takeover of the
  shop app can neither send a fake security alert or order email nor write history in the admin's name.
  Since the launch review (30 Nov 2026, migration `security_review_guards`):
  - `webhook_events_shop_guard`: only a new, PENDING event, never tried or claimed, due now, with an
    event type and id of a fixed shape and a payload of at most 512 KB;
  - `customer_users_shop_guard`: a website account is added unlinked, and linked only once, to a
    customer with the same email, while that email is verified and the customer's account was not
    deleted;
  - `customers_shop_guard`: the shop app changes only a customer that has its website account, and
    never one whose account was deleted;
  - `rate_limit_buckets` has row-level security: the shop app sees and changes only its own counters
    (keys starting `customer-`, `cart:`, `delivery:` or `webhook:`), never the admin's sign-in and
    two-step counters;
  - no database function can be called by `PUBLIC` (the default is revoked, for later functions too).
- **Foreign keys** use `RESTRICT` for business history (products, variants, orders, payments) so
  nothing referenced by an order can be deleted; products and categories are archived instead.

## Indexes

Beyond primary keys and UNIQUE constraints: order `placed_at`, `(status, placed_at)`,
`payment_status`, `(customer_id, placed_at)`, `customer_phone`, `source`; product `category_id`,
`(status, created_at)`, `final_price`, `name`, GIN on `tags` and `occasions`; variant
`(product_id, sort_order)`; inventory `available_quantity`; movements by variant/product/order/type
with `created_at`; customers by phone/email/name; addresses by pincode; shipments by AWB, order and
status; payments by order and `paid_at`; refunds by `refunded_at`; audit logs by entity and time and
by customer; website sessions by account and expiry; sign-in codes by identifier and expiry; orders by
`(status, payment_due_at)` (the expiry check); order requests by `(status, created_at)`.

## Concurrency model

- Stock changes lock inventory rows (`FOR UPDATE`, variant-id order) inside the order/adjustment
  transaction; CHECK constraints are the last line of defence against overselling.
- Order transitions lock the order row (`FOR UPDATE`) first, then re-check the status.
- Human-readable numbers come from `number_sequences` (`UPDATE … SET current_value = current_value + 1
  RETURNING`), which serializes concurrent callers and is gapless because it commits with the
  consuming transaction.
- Idempotent requests take a transaction-scoped advisory lock on their key.
- Single-use sign-in values are taken with conditional updates (`… WHERE consumed_at IS NULL`,
  `… WHERE used_at IS NULL`, `… WHERE totp_last_step < step`): of two parallel requests, exactly one
  succeeds.

## Money representation

`INTEGER` paise (max ₹2,14,74,836.47 per value); input validation caps unit prices at ₹10,00,000 and
order totals at ₹2,00,00,000. Aggregates are computed in SQL (`bigint`) and returned as JS numbers
(exact below 2^53).

## Backups

See [operations.md](operations.md#backups): daily `pg_dump` backups as `saree_backup`, encrypted with
the owner's public key and copied to an off-site bucket, the monthly restore test, and restores.
