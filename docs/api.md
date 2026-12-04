# REST API reference (`/api/v1`)

All `/api/v1` endpoints require an authenticated admin session (Auth.js cookie). The webhooks and the
shop website's APIs (the public catalog, customer sign-in and the customer's own account) live outside
`/api/v1` (see Public / infrastructure, Public catalog and Customer sign-in). Conventions (envelope, errors, pagination, idempotency, CSRF/origin rules, money in paise)
are defined in [architecture.md](architecture.md#cross-cutting-conventions).

`🔁` = requires an `Idempotency-Key` header. Money fields are integer **paise**; percentages are
**basis points**; dates are ISO-8601 strings (UTC); date filters `from`/`to` are `YYYY-MM-DD` in the
business time zone (inclusive).

## Public / infrastructure

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | `{ status: "ok", database: "ok" }` (503 if the DB is unreachable). No secrets. |
| GET | `/media/{key...}` | Public product/category/logo image from local storage (immutable cache headers). Keys under `private/` → 404. |
| POST | `/api/webhooks/razorpay` | Razorpay's webhook. No session: the `X-Razorpay-Signature` (HMAC-SHA256 of the exact body with `RAZORPAY_WEBHOOK_SECRET`) is checked before anything else; 404 while no webhook secret is set, 401 without or with a wrong signature, 400 for a body that is not an event. Stores the event once (under a hash of its exact body; Razorpay's `x-razorpay-event-id` is kept with it) and answers `{ received, duplicate }` at once; the worker handles it. An event more than 48 hours old is answered as a duplicate and ignored (an old delivery replayed changes nothing). Body at most 256 KB. |
| POST | `/api/webhooks/courier/{provider}` | The courier's tracking webhook (`delhivery`; moved from `/api/v1/shipping/webhooks/{provider}` on 28 Nov 2026). No session: the courier's shared secret is checked before the body is read (see courier-integration.md); 401 for a wrong secret; an authenticated body without tracking updates is answered `{ received: 0 }` and nothing is stored. Stores the delivery once (identical bodies share one event) and answers `{ received, duplicate }` at once; the worker applies the updates to the shipments (unknown AWBs are ignored, a repeated update changes nothing). Body at most 256 KB. |
| GET/POST | `/api/auth/*` | Auth.js endpoints (sign-in, sign-out, session, CSRF). Its credentials sign-in accepts only a single-use login ticket from the `/login` page, never an email and password. |

## Auth

| Method | Path | Body / query | Response |
| --- | --- | --- | --- |
| GET | `/auth/session` | — | `{ id, name, email, lastLoginAt }` |
| POST | `/auth/change-password` | `{ currentPassword, newPassword }` (12–128 chars, ≠ current) | `{ ok: true }`; every session is revoked and the cookie cleared — sign in again |
| GET | `/auth/two-factor` | — | `{ enabled, enabledAt, recoveryCodesLeft, recoveryCodesTotal, alertsTo }` (`alertsTo`: the address security alerts go to, `null` while email is not set up) |
| POST | `/auth/two-factor/setup` | `{ password }` | `{ secret, uri, expiresAt }`: a new authenticator secret (the key in groups of four, and the `otpauth://` address for the QR code), waiting 15 minutes for its first code. 422 when already on |
| POST | `/auth/two-factor/enable` | `{ code }` (6 digits from the app) | `{ recoveryCodes }`: 10 codes, shown once. Turns two-step sign-in on and signs out every other session. 422 when the set-up expired |
| POST | `/auth/two-factor/disable` | `{ password, code }` (app or recovery code) | `{ ok: true }`; deletes the recovery codes and signs out every other session |
| POST | `/auth/two-factor/recovery-codes` | `{ code }` (app or recovery code) | `{ recoveryCodes }`: 10 new codes; the old ones stop working |

Login and logout are performed by the `/login` page and the header menu through server actions. The
page checks the password and, with two-step sign-in on, the app or recovery code itself, then hands
Auth.js a single-use ticket (see [architecture.md](architecture.md#authentication--sessions)). Failed
logins: generic `Invalid email or password`; rate limited after repeated failures (5 per IP plus 10 per
known device or 20 for all other browsers, per 15 minutes). Wrong two-step codes: 5 per sign-in, and 5
per 15 minutes / 20 per day (recovery codes 10 per 15 minutes) per known device or for all other
browsers together. The two-step routes allow 20 requests per 15 minutes; password checks there 5 and
wrong codes 5 per 15 minutes.

## Dashboard

| Method | Path | Query | Response |
| --- | --- | --- | --- |
| GET | `/dashboard` | `from`, `to` — inclusive business-local dates; `to` defaults to today, `from` to the 30-day period ending on `to`; at most 366 days (400 otherwise) | `{ range, catalog, inventory, orders, customers, finance, salesSeries[], statusBreakdown[], recentOrders[], lowStock[], bestSellers[] }` — every field is defined in `src/modules/dashboard/dashboard.types.ts` |

All figures come from one read-only, repeatable-read snapshot. Orders are attributed to the period by
`placedAt` and counted by their current status; **sales** = orders in CONFIRMED/PACKED/SHIPPED/DELIVERED.
`finance` keeps apart: `totalSales`, `paymentsReceived` (non-COD payments by `paidAt` + COD remittances by
`settledAt` — money that reached the business), `codCollectedByCourier` (not yet remitted), `refunds`,
`pendingPayments` and `pendingCodSettlements` (all-time open balances) and `grossProfit`
(Σ line total − GST − cost; excludes shipping income, courier costs and expenses — **not** net profit).
Low/out-of-stock counts are per SKU (variant).

## Categories

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/categories` | `search`, `status` (ACTIVE/INACTIVE/ARCHIVED, default: non-archived), `page`, `pageSize`, `sort` (`displayOrder`,`name`,`createdAt`) | rows include `productCount` |
| POST | `/categories` | `{ name, slug?, description?, imageKey?, displayOrder?, status? (ACTIVE/INACTIVE) }` | slug generated from name when omitted; must be unique |
| GET | `/categories/{id}` | — | |
| PATCH | `/categories/{id}` | any of the create fields; `status` may restore an archived category | the slug is kept when the name changes (links stay valid); `slug: null` or `""` makes it again from the name |
| POST | `/categories/{id}/archive` | — | 409 if the category still has ACTIVE products |

## Products

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/products` | `search` (name, SKU, product code, variant SKU), `categoryId`, `status`, `stock` (`in_stock`,`low_stock`,`out_of_stock`), `sort` (`created_desc`,`created_asc`,`price_asc`,`price_desc`,`name_asc`), `page`, `pageSize` | rows: id, productCode, name, sku, status, isFeatured, category, finalPrice, mrp, primary image, variantCount, available/physical totals |
| POST | `/products` | product fields (see `products.schemas.ts`: basic info, saree attributes, `additionalSpecs[]`, pricing `{ costPrice, mrp, sellingPrice, discountType, discountValue, taxRateBps, hsnCode }`, `status`, `isFeatured`, `openingStock`, `lowStockThreshold`) | creates the default variant and its inventory row (+ OPENING_STOCK movement) |
| GET | `/products/{id}` | — | full product with category, variants (+ inventory + resolved pricing), images |
| PATCH | `/products/{id}` | partial product fields; pricing as a nested partial `pricing` object (merged with the stored values) | final price recomputed server-side; price changes audited separately (`product.price_changed`); `status` may restore an archived product; the slug is not regenerated when the name changes |
| POST | `/products/{id}/archive` | — | status ARCHIVED (never deleted) |
| GET | `/products/variants` | `search`, `limit` (≤ 20) | sellable variants for the order form: product/variant names, SKU, resolved prices, available stock, thumbnail |
| POST | `/products/{id}/variants` | `{ name, sku, color?, pattern?, design?, costPrice?, sellingPrice?, status?, openingStock?, lowStockThreshold?, defaultVariantName? }` | the first named variant converts the internal default variant into a regular variant named `defaultVariantName` |
| PATCH | `/products/{id}/variants/{variantId}` | partial variant fields (not stock) | |
| POST | `/products/{id}/variants/{variantId}/archive` | — | not allowed for the last active variant or while units are reserved |
| POST | `/products/{id}/images` | `{ key, altText?, variantId?, width?, height?, sizeBytes? }` (`key` from `/uploads` with purpose `product`; `altText` defaults to the product name; dimensions are read from the stored file when omitted) | appended at the end; first image = primary; at most 20 images. An archived product's photos cannot change (422 `PRODUCT_ARCHIVED`, here and in the three below): restore it first |
| PATCH | `/products/{id}/images/{imageId}` | `{ altText?, variantId?, key? }` | `key` replaces the file (old files deleted after commit) |
| DELETE | `/products/{id}/images/{imageId}` | — | deletes the record and stored files → `{ id, deleted: true }` |
| PUT | `/products/{id}/images/order` | `{ imageIds: string[] }` (all image ids, new order) | first = primary |

## Uploads

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/uploads` | `multipart/form-data`: `file` (JPEG/PNG/WebP/AVIF, ≤ 8 MB), `purpose` (`product`,`category`,`logo`,`banner`) | `201 { key, url, thumbnailKey, thumbnailUrl, width, height, sizeBytes, mimeType }` — 415 for unsupported/corrupt files, 413 when too large |

## Inventory

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/inventory` | `search`, `categoryId`, `stock` (`all`,`in_stock`,`low_stock`,`out_of_stock`,`damaged`), `sort` (`available_asc`,`available_desc`,`name_asc`,`updated_desc`), `page`, `pageSize` | variant-level rows with physical/reserved/available/damaged, threshold (effective), valuation |
| GET | `/inventory/summary` | — | totals: units, available, reserved, damaged and valuation over everything on the shelf (not archived, paused items included); low/out-of-stock counts over items on sale only (an active product and variant), the same as the list's `stock=low_stock` / `out_of_stock` filters and the dashboard |
| GET | `/inventory/{variantId}` | — | row + last 20 movements |
| PATCH | `/inventory/{variantId}` | `{ lowStockThreshold: number \| null }` | |
| POST 🔁 | `/inventory/{variantId}/adjustments` | one of `{ kind: "replenish", quantity, reason? }`, `{ kind: "adjust", delta (±, ≠ 0), reason }`, `{ kind: "damage", quantity, reason }`, `{ kind: "write_off_damaged", quantity, reason }`, `{ kind: "reconcile", countedQuantity, reason }` | 409 `INSUFFICIENT_STOCK` when the result would be negative or below reserved |
| GET | `/inventory/movements` | `variantId`, `productId`, `orderId`, `type`, `from`, `to`, `page`, `pageSize` | newest first |

## Customers

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/customers` | `search` (name, phone, email), `sort` (`created_desc`,`name_asc`,`last_order_desc`), `page`, `pageSize` | rows include `orderCount`, `deliveredCount`, `totalSpent` (net paid), `lastOrderAt` |
| POST | `/customers` | `{ name, phone, email?, notes?, address?, allowDuplicate? }` | 409 `DUPLICATE_CUSTOMER` with `details.matches` when phone/email already exist (unless `allowDuplicate`) |
| GET | `/customers/duplicates` | `phone`, `email`, `excludeId` | potential duplicates |
| GET | `/customers/{id}` | — | customer (with `accountDeletedAt` once they deleted their website account), addresses, stats |
| PATCH | `/customers/{id}` | partial `{ name, phone, email, notes }` | |
| GET | `/customers/{id}/orders` | `page`, `pageSize` | order history |
| POST | `/customers/{id}/addresses` | address fields `{ label?, name, phone, line1, line2?, landmark?, city, state, pincode, country?, isDefault? }` | |
| PATCH | `/customers/{id}/addresses/{addressId}` | partial address | |
| DELETE | `/customers/{id}/addresses/{addressId}` | — | orders keep their snapshots |

## Orders

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/orders` | `search` (order number, customer name/phone), `status`, `paymentStatus`, `source`, `customerId`, `from`, `to`, `sort` (`placed_desc`,`placed_asc`,`total_desc`), `page`, `pageSize` | Without `status`: the orders to work on, leaving out website orders still `AWAITING_PAYMENT` and those cancelled for not being paid in time (choose their status to see them). Rows carry `phoneCheckPending` (a website COD order to call about before packing) and `returnRequestPending` (a website return request waiting for an answer) |
| POST | `/orders/quote` | the item/discount/shipping fields of create, plus `paymentMode?` (default PREPAID) and `codFee?` | server-calculated totals preview (no writes). Omitted charges follow the shop rules. `rules`: `{ shippingCharge (what the rules give this order: free from the free-shipping amount), usualShippingCharge, freeShippingFrom, codEnabled, codFee }` |
| POST 🔁 | `/orders` | `{ customerId \| newCustomer {name, phone, email?, allowDuplicate?}, shippingAddress, billingAddress?, saveAddress?, items: [{ variantId, quantity }], orderDiscount? {type, value}, shippingCharge?, source, paymentMode, codFee?, customerNotes?, internalNotes?, placedAt?, confirm? }` | `confirm: true` creates and confirms (reserves stock) atomically. Omitted `shippingCharge` and (COD) `codFee` follow the shop rules; a `codFee` above 0 needs `paymentMode: COD` (400). COD while switched off in the shop rules → 400 on `paymentMode` |
| GET | `/orders/{id}` | — | order snapshot + `items` (with `returnedQuantity`, `pendingReturnQuantity`, `returnableQuantity`) + `statusHistory` + `returns` + `paymentSummary` + `activeShipment` (summary or null, with `codAmount`: what the courier collects, fixed at booking) + `invoice` (the ISSUED one or null) + `allowedTransitions` + `editability` + `returnOptions` + `paymentDueAt` / `paymentExpiredAt` (website orders paid online) + `phoneCheck` (`{ checkedAt }` for a website COD order, else null) + `returnRequests` (`{ total, pending }`). Full payment, shipment and invoice lists come from `/payments`, `/shipping/shipments` and `/invoices` with `orderId` |
| PATCH | `/orders/{id}` | fields permitted by the order status (see lifecycles), including `codFee` | switching to COD adds the shop rules' fee unless `codFee` is given; switching to prepaid clears it |
| POST 🔁 | `/orders/{id}/status` | `{ status: CONFIRMED\|PACKED\|SHIPPED\|DELIVERED\|CANCELLED, note?, reason? (required for CANCELLED) }` | 409 `INVALID_STATE_TRANSITION` / `INSUFFICIENT_STOCK`. An `AWAITING_PAYMENT` order can only be cancelled (its payment confirms it). A website COD order is packed or shipped only after the phone check (422) |
| POST | `/orders/{id}/phone-check` | — | The owner called the customer of a website cash on delivery order: it may now be packed and handed to a courier (shipments are refused until then). Safe to repeat; 422 for an order that needs none |
| GET | `/orders/{id}/return-requests` | — | The order's website return requests, newest first: `[{ id, orderId, status, reason, details, items [{ orderItemId, name, quantity }], decisionNote, orderReturnId, createdAt, decidedAt, photos [{ id, width, height, sizeBytes }] }]` |
| POST | `/return-requests/{id}/approve` | — | Accepts a request: the customer return is recorded (as `POST /orders/{id}/returns` would, with the customer's reason) and linked; the customer gets the "return requested" email. Safe to repeat; 422 when the units can no longer be returned |
| POST | `/return-requests/{id}/decline` | `{ reason }` (≤ 500, shown to the customer) | Declines a request; the customer gets the "return declined" email with the reason. Safe to repeat; a decided request never changes |
| GET | `/return-requests/{id}/photos/{photoId}` | — | One photo (`image/webp`, never cached) |
| POST 🔁 | `/orders/{id}/returns` | `{ type: CUSTOMER_RETURN\|RTO, reason, items: [{ orderItemId, quantity }], shipmentId?, notes?, receive?: { items: [{ orderItemId, restockedQuantity, damagedQuantity }] } }` | `receive` records the inspection immediately; quantities are limited per unit (Σ non-cancelled returns ≤ ordered), so several returns — including several RTO returns of one shipment — are possible. Responses include `orderStatus` |
| POST 🔁 | `/orders/{id}/returns/{returnId}/receive` | `{ items: [{ orderItemId, restockedQuantity, damagedQuantity }], notes? }` | restores stock; order → RETURNED when everything is back |
| POST | `/orders/{id}/returns/{returnId}/cancel` | `{ reason }` | only REQUESTED returns |
| GET | `/orders/{id}/packing-slip` | — | `application/pdf` |

## Payments

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/payments` | `orderId` (required) | `{ summary: { grandTotal, amountPaid, amountRefunded, netPaid, balanceDue, paymentStatus }, payments[] (with refunds, refundable, Razorpay details and refunds through Razorpay not yet processed), codSettlements[], paymentLinks[] (newest first, with `isOpen`), razorpay: { configured, mode } }` |
| POST 🔁 | `/payments` | `{ orderId, method, amount, status? (SUCCEEDED\|FAILED), transactionReference?, paidAt?, notes? }` | only where the order page offers "Record payment", a failed try too: 422 on cancelled, returned, awaiting-payment and fully paid orders and while a payment link is open, and for a payment above the balance due; 409 duplicate reference. `RAZORPAY` cannot be recorded by hand |
| POST 🔁 | `/payments/{paymentId}/refunds` | `{ amount, reason, method?, reference?, refundedAt?, notes? }` | records money returned another way; 422 if amount > refundable (refunds still on their way through Razorpay count) |
| POST 🔁 | `/payments/{paymentId}/razorpay-refunds` | `{ amount (≥ 100), reason, code? or password? }` | refunds a `RAZORPAY` payment through Razorpay: the two-step code while two-step sign-in is on, else the password (400 on `code`/`password` when wrong; neither is stored, not even in the idempotency hash). 201 `{ gatewayRefund: { status: REQUESTED, PENDING or PROCESSED, … } }`; 502 with Razorpay's reason when it refuses. 20 per 15 minutes |
| POST | `/payments/{paymentId}/void` | `{ reason }` | SUCCEEDED payments without refunds, not created from COD collection, not `RAZORPAY` |
| GET | `/payments/razorpay` | — | `{ configured, mode (test, live or null), webhookConfigured, webhookUrl, webhookEvents[] }` (never a key) |
| POST 🔁 | `/orders/{id}/payment-links` | — | makes a Razorpay payment link for the balance due, valid 7 days: 201 the link `{ id, referenceId, shortUrl, amount, status, expiresAt, isOpen, … }`. 422 for COD, cancelled, returned or fully paid orders, or when a link is already open; 502/503 when Razorpay refuses or does not answer. A retry with the same key finishes the same link |
| POST | `/payment-links/{id}/cancel` | — | cancels an open link at Razorpay; 422 when the customer has just paid it (the payment is recorded instead) |
| POST | `/payment-links/{id}/check` | — | reads the link from Razorpay now and records any payment (what a webhook does) |
| POST | `/gateway-refunds/{id}/check` | — | reads a refund through Razorpay now, or resends an unanswered one with its idempotency key |
| GET | `/payments/razorpay/reconciliations` | — | the daily checks, newest day first (14): `{ day, status (RUNNING, MATCHED, DIFFERENCES or FAILED), paymentsChecked, refundsChecked, fixed[], differences[] ({ kind, razorpayId, orderNumber, amount, shopAmount, text }), attempts, lastError, finishedAt, manual }` |
| POST | `/payments/razorpay/reconciliations` | `{ day? }` (`YYYY-MM-DD`, business time zone; yesterday by default) | compares that day now and returns its result (audited). 400 for a future day or one more than 60 days back; 409 while that day is being checked; 503 when Razorpay does not answer (the day is marked FAILED). 10 per 10 minutes |
| GET | `/payments/cod-settlements` | `status`, `page`, `pageSize` | pending COD remittances |
| PATCH | `/payments/cod-settlements/{id}` | `{ settledAmount (cumulative), deductionAmount?, settlementReference?, settledAt?, notes? }` | status derived; each change of `settledAmount` is kept as a remittance dated `settledAt` (or now), so instalments count on their own days |

## Shipping

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/shipping/providers` | — | `[{ code, name, configured, capabilities }]` (never credentials) |
| GET | `/shipping/serviceability` | `provider`, `pincode`, `paymentMode` | `{ serviceable, codAvailable, prepaidAvailable, pickupAvailable, remarks }` (manual provider: `serviceable: null` = not verifiable) |
| GET | `/shipping/shipments` | `orderId` | shipments of an order |
| POST 🔁 | `/shipping/shipments` | `{ orderId, provider, courierName?, awbNumber?, trackingUrl?, weightGrams, lengthCm, widthCm, heightCm, actualCourierCost?, estimatedDeliveryDate?, deliveryNotes? }` | manual: AWB optional (can be added later); API providers book with the courier. 409 when an active shipment exists or a booking is uncertain |
| GET | `/shipping/shipments/{id}` | — | shipment + events + COD settlement |
| PATCH | `/shipping/shipments/{id}` | `{ awbNumber?, courierName?, trackingUrl?, actualCourierCost?, rtoCharges?, estimatedDeliveryDate?, deliveryNotes? }` | AWB editable only for manual shipments |
| POST | `/shipping/shipments/{id}/cancel` | `{ reason }` | before pickup only |
| POST 🔁 | `/shipping/shipments/{id}/events` | `{ status, occurredAt?, description?, location? }` | manual tracking update (also drives order SHIPPED/DELIVERED) |
| POST | `/shipping/shipments/{id}/sync` | — | pull tracking from the provider |
| POST | `/shipping/shipments/{id}/reconcile` | — | resolve an uncertain booking |
| POST | `/shipping/shipments/{id}/pickup` | `{ pickupDate, pickupTime? }` | providers with pickup capability only (a manual shipment's pickup is arranged with the courier: 422 `PICKUP_NOT_SUPPORTED`) |
| GET | `/shipping/shipments/{id}/label` | — | `application/pdf` |

## Invoices

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/invoices` | `orderId`, or `page`, `pageSize`, `status` (ISSUED, CANCELLED), `from`, `to` (issue date, business days), `search` (invoice number, order number, customer name) | with `orderId`: that order's invoices (issued and cancelled), newest first — a plain array; without: every invoice, newest first, a page at a time (`{ data, meta }`, rows with `customerName`) |
| POST 🔁 | `/invoices` | `{ orderId }` | order must be CONFIRMED, PACKED, SHIPPED or DELIVERED (PENDING, CANCELLED and RETURNED → 422); one ISSUED invoice per order (409 with `details.invoiceNumber`); GST orders need the business GSTIN in settings (422). Number `PREFIX/FY/00001` from a gap-free counter per Indian financial year |
| GET | `/invoices/{id}` | — | invoice with its immutable snapshot (`data`: seller, buyer, addresses, lines, GST split, totals, amount in words) |
| GET | `/invoices/{id}/pdf` | `download=1` for attachment | `application/pdf` generated from the immutable snapshot ("TAX INVOICE" with CGST+SGST or IGST when GST applies, else "INVOICE"; cancelled invoices are stamped CANCELLED) |
| POST | `/invoices/{id}/cancel` | `{ reason }` (3–500 chars) | ISSUED → CANCELLED in any order status; the number is never reused; a new invoice can then be issued. Cancelling an order does **not** cancel its invoice automatically |

## Settings

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/settings` | — | business settings (+ `logoUrl`) |
| PATCH | `/settings` | `{ shopName, logoKey, businessEmail, businessPhone, whatsappNumber, businessAddress, pickupAddress, gstRegistered, gstin, invoicePrefix, defaultShippingCharge, defaultLowStockThreshold, timeZone, codEnabled, codFee, freeShippingFrom, codMaxOrderTotal, codMaxOpenOrders, unpaidHoldMinutes, unpaidMaxOpenOrders, fewLeftAt, returnWindowDays, autoInvoices, parcelWeightGrams, parcelLengthCm, parcelWidthCm, parcelHeightCm }` (partial) | GSTIN validated (15 chars, state code) and required when GST-registered; `logoKey` must come from `/uploads` with purpose `logo`; `timeZone` must be an IANA name such as `Asia/Kolkata` (abbreviations like `IST` and raw offsets are rejected); currency is fixed to INR. Shop rules (paise / whole numbers): `codFee` 0–50,000, `freeShippingFrom` 0–1,00,00,000 or null (never free), `codMaxOrderTotal` 100–1,00,00,000, `codMaxOpenOrders` and `unpaidMaxOpenOrders` 1–20, `unpaidHoldMinutes` 10–240, `fewLeftAt` 0–100, `returnWindowDays` 0–30; a rule change is audited as `settings.shop_rules_updated` with old and new values. The usual parcel for one saree (whole numbers; the shipment form starts from it): `parcelWeightGrams` 50–5,000 g, `parcelLengthCm` and `parcelWidthCm` 5–150, `parcelHeightCm` 1–100 |

## Home page banners

The slideshow at the top of the website's home page (admin: Home page banners). At most 8 banners; the
website shows the shown ones (`isActive`) in order. Every change is audited (`home_banner.*`) and shows on
the website with the next request (the catalog version).

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| GET | `/home-banners` | — | every banner in slideshow order: `{ id, title, subtitle, imageKey, imageUrl, thumbnailUrl, linkUrl, buttonLabel, sortOrder, isActive, createdAt, updatedAt }` |
| POST | `/home-banners` | `{ title (≤ 80), subtitle? (≤ 160), imageKey, linkUrl, buttonLabel? (≤ 30, default "Shop now"), isActive? }` | added last; `imageKey` from `/uploads` with purpose `banner`; `linkUrl` must be a page of the shop (`/…`, never another site: the database checks it too); 409 when there are 8 already |
| PATCH | `/home-banners/{id}` | any of the create fields | a replaced picture is deleted after the commit |
| DELETE | `/home-banners/{id}` | — | deletes the banner and its picture → `{ id, deleted: true }` |
| PUT | `/home-banners/order` | `{ ids: string[] }` (every banner once, first slide first) | 409 when the list changed meanwhile |

## Customer emails

Order emails are queued automatically by the order, payment, shipping, return and invoice actions (see
[architecture.md](architecture.md#customer-emails)); these endpoints are the admin's view of them.

| Method | Path | Body / query | Notes |
| --- | --- | --- | --- |
| GET | `/emails` | `status?`, `type?` (a customer email type, `TEST` or `SECURITY_ALERT`), `orderId?`, `search?` (order number or address), `page`, `pageSize` | the email log, newest first: `{ id, type, status, orderId, orderNumber, toEmail, subject, attempts, lastError, nextAttemptAt, sentAt, createdAt, manual }` |
| GET | `/emails/settings` | — | `{ configured, sender: { from, host } \| null, replyTo, types: [{ type, enabled, defaultEnabled }] }` |
| PATCH | `/emails/settings` | `{ types: { ORDER_PACKED: true, … } }` | switches kinds of email on or off (audited) |
| POST | `/emails/test` | `{ to }` | sends a test email immediately; returns the email with status `SENT` or `FAILED` + `lastError` (10 per 10 minutes) |
| POST | `/emails/{id}/resend` | `{ toEmail? }` | 201: a new copy of an order email (optionally to a corrected address), sent within seconds even if the order has moved on. Test emails and security alerts: 422 |
| GET | `/emails/preview` | `type` | `{ subject, html, text, source: "sample" }` with made-up example data |
| GET | `/emails/{id}/preview` | — | a logged email rendered with its order's current data (`source: "order"`, no attachments) |

Types: `ORDER_RECEIVED`, `ORDER_CONFIRMED`, `ORDER_PACKED` (off by default), `ORDER_SHIPPED`,
`OUT_FOR_DELIVERY`, `DELIVERY_FAILED`, `ORDER_DELIVERED`, `ORDER_CANCELLED`, `PAYMENT_RECEIVED`,
`REFUND_ISSUED`, `RETURN_REQUESTED`, `RETURN_RECEIVED`, `INVOICE_ISSUED` (PDF attached), `TEST`.
Statuses: `PENDING` (waiting or waiting for a retry), `SENDING`, `SENT`, `FAILED`, `SKIPPED` (no longer
relevant, e.g. "shipped" when the order was delivered before the email went out).

## Public catalog (no sign-in)

For the shop website, on the shop app's address (the admin app answers 404; storefront-plan.md §4). No
session and no Idempotency-Key. Every answer is built field by field (`src/modules/catalog`): no cost
price, SKU, product code, stock count, tax detail or anything archived. Shown: ACTIVE products in an
ACTIVE category with at least one ACTIVE variant. Stock is `stockStatus`: `IN_STOCK`, `FEW_LEFT` (at the
"few left" shop rule or fewer) or `SOLD_OUT`. Answers are cached by the catalog version (an edit in the
admin shows with the next request) and are at most 60 seconds old; the cart quote reads stock live.

| Method | Path | Query / body | Response |
| --- | --- | --- | --- |
| GET | `/api/public/shop` | — | `{ name, logoUrl, phone, whatsapp, email, gstin (only when GST-registered), delivery { charge, freeFrom }, cod { enabled, fee, maxOrderTotal }, returns { windowDays } }` |
| GET | `/api/public/categories` | — | `[{ name, slug, description, imageUrl, thumbnailUrl, productCount }]`, active categories in display order |
| GET | `/api/public/products` | `q` (search, at most 60 characters: each of its first 5 words must appear in the name, fabric, colour, saree type or category name), `category` (slug), `fabric`, `color` (a variant's colour matches too), `sareeType`, `occasion` (list filters: one value or several joined by `\|`, e.g. `fabric=Organza\|Linen`, at most 10; a product matches any of them; they ignore case), `minPrice`, `maxPrice` (paise, the product's price), `featured`, `inStock` (`true`/`1`), `sort` (`newest` default, `price_asc`, `price_desc`), `page` (1–200; 24 a page) | `{ data: [card], meta }`; card = `{ name, slug, category { name, slug }, price (lowest variant), priceMax (highest, when they differ), mrp, discountPercent, image, hoverImage (the next photo of the whole product, or null), stockStatus, isFeatured, isNew (added in the last 14 days), colors (its colour choices, at most 6, or [])}` |
| GET | `/api/public/products/{slug}` | — | the card plus `shortDescription, description, attributes { fabric, sareeType, color, pattern, design, weavingType, borderType, palluDesign, workType, occasions[], lengthCm, widthCm, hasBlousePiece, blousePieceDetails, washCare, countryOfOrigin }, specs [{ label, value }], images [{ url, thumbnailUrl, altText, width, height, variantId }], variants [{ id, name (null for a product without choices), color, pattern, design, price, mrp, discountPercent, stockStatus }]`; 404 when not shown |
| GET | `/api/public/filters` | `category` (optional slug) | `{ fabrics, colors, sareeTypes, occasions: [{ value, count }], price { min, max } or null }` |
| — | (home page) | — | read on the server, no endpoint: the shown home banners in order, `[{ title, subtitle, imageUrl, linkUrl, buttonLabel }]` (`listPublicHomeBanners`, cached like the rest) |
| GET | `/api/public/delivery` | `pincode` (6 digits) | `{ pincode, deliverable, deliveryCharge, freeDeliveryFrom, cod { available, fee, maxOrderTotal } }`; 30 a minute per IP (shared by every copy of the shop app) |
| POST | `/api/public/cart/quote` | `{ items: [{ variantId, quantity (1–10) }] (1–30, each variant once), paymentMode (PREPAID default, COD) }` | `{ lines [{ variantId, productName, variantName, slug, thumbnailUrl, quantity, unitMrp, unitPrice, lineTotal, stockStatus, problem (UNAVAILABLE, SOLD_OUT, NOT_ENOUGH_STOCK or null), message }], paymentMode, totals { items, savings, delivery, codFee, total }, cod { available, reason }, canCheckout }`. A line with a problem is left out of the totals and never says how many are left; an item not shown on the website comes back without its name. Writes nothing; same-origin only; 60 a minute per IP (shared by every copy of the shop app) |

## Customer sign-in and account (website)

For the shop website, on the shop app's address (the admin app answers 404, and so does the shop app
until `BETTER_AUTH_SECRET` is set; storefront-plan.md §5, operations.md "Customer sign-in"). Changes
(POST, PATCH, DELETE) are accepted only from the shop's own address.

**Sign-in** is Better Auth at `/api/customer/auth/*`. Its answers are Better Auth's own JSON (not the
`{ data }` envelope; errors are `{ code, message }`), never cached. Bodies at most 16 KB. Where the
bot check is on (`TURNSTILE_SECRET_KEY`), the code and Google requests need the Turnstile token in the
`x-captcha-response` header. Only the endpoints below are open: every other Better Auth endpoint
(passwords, password resets, linking accounts, listing sessions, …) answers 404.

| Method | Path (under `/api/customer/auth`) | Body | What it does |
| --- | --- | --- | --- |
| POST | `/email-otp/send-verification-otp` | `{ email, type }`: `sign-in`, or `email-verification` (the first step of an email change: only with a session, for the account's own address) | `{ success: true }` whether or not the address has an account; queues a 6-digit code (valid 5 minutes). 400 (`INVALID_EMAIL`) for something that is not an email address, before anything is counted. 429 for a second code to the same address within a minute, over ten a day to one address or fifty a day from one network; 503 while email is not set up, the whole shop's limit (60 an hour, 300 a day) is reached, or, for an address without an account, the new addresses' share of it (40 an hour, 200 a day) is used up |
| POST | `/sign-in/email-otp` | `{ email, otp }` | Signs in and sets the session cookie, `__Secure-saree-customer.session_token` on https (7 days, renewed daily while used, at most 30 days after signing in); makes the account on the first sign-in. 3 tries per code, then a new code is needed |
| POST | `/sign-in/social` | `{ provider: "google", callbackURL }` (a path on the shop) | `{ url, redirect }`: where to send the browser for Google (when Google is set up). Google returns to `GET /callback/google` |
| GET | `/get-session` | — | `{ session, user }` or `null`; `user` holds `id, name, email, emailVerified, image, customerId` |
| POST | `/sign-out` | `{}` | Ends this session |
| POST | `/revoke-sessions` | `{}` | Signs out everywhere (every session of this account) |
| POST | `/email-otp/request-email-change` | `{ newEmail, otp }`: `otp` is the code sent to the current address | Checks it, then queues a code to `newEmail` (nothing is sent when that address already has an account). Without the current address's code: 400 |
| POST | `/email-otp/change-email` | `{ newEmail, otp }`: the code sent to `newEmail` | Changes the account's email (and the linked customer's) |

**The customer API** (`/api/customer/*`) uses the `{ data }` envelope like `/api/v1`, needs the session
cookie (401 without one), and is never cached. Every answer is the signed-in customer's own; another
customer's id answers 404. Rate limits are counted per customer.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/customer/me` | — | `{ name, email, emailVerified, phone, profileComplete }`; `phone` is null and `profileComplete` false until the first save |
| PATCH | `/api/customer/me` | `{ name?, phone? }` (at least one; both the first time) | the same. The first save creates the customer, or links the one customer without an account that has this verified email. The phone is a contact number (Indian numbers become `+91…`), not checked by a code. 20 a minute |
| GET | `/api/customer/addresses` | — | `[address]`, the default first; `[]` until the profile is complete |
| POST | `/api/customer/addresses` | `{ label?, name, phone, line1, line2?, landmark?, city, state, pincode, country?, isDefault? }` | 201 with the address; the first one becomes the default. 422 until the profile is complete, or with 20 addresses saved already (`TOO_MANY_ADDRESSES`). 30 a minute |
| PATCH | `/api/customer/addresses/{id}` | partial address | the address |
| DELETE | `/api/customer/addresses/{id}` | — | `{ deletedId, defaultAddressId }` (another address becomes the default); orders keep their own copy |

An address is `{ id, label, name, phone, line1, line2, landmark, city, state, pincode, country,
isDefault, createdAt, updatedAt }`. The customer's changes are written to the audit log with the
customer as the actor.

## Website orders (checkout)

On the shop app, for the signed-in customer (storefront-plan.md §6). The shop app files each order with
the admin app, which places it in one transaction (usually well under a second): 503 when it does not
start in time (nothing was ordered), or, after a longer wait, "check your orders before ordering again".
An order is the customer's own; another customer's id answers 404. Prices, the delivery charge and the
COD fee come from the catalogue and the shop rules, never from the browser.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST 🔁 | `/api/customer/orders` | `{ items: [{ variantId, quantity (1–10) }] (1–30, each once), addressId (a saved address), paymentMode: COD or PREPAID, customerNotes? (≤ 500) }`; the Turnstile token in `x-captcha-response` when the bot check is on (every order) | 201 `{ order, payment }`. COD: CONFIRMED (stock reserved; the "order confirmed" email), `payment` null. PREPAID: AWAITING_PAYMENT (stock held until `paymentDueAt`, from the unpaid-hold shop rule) and `payment` = what Razorpay Checkout needs, or null when Razorpay could not be reached (then call `/pay`). 422 with `details.items [{ variantId, problem (UNAVAILABLE, SOLD_OUT, NOT_ENOUGH_STOCK), message }]` (never how many are left), or `details.reason`: COD_NOT_AVAILABLE (switched off, over the COD limit, too many open COD orders), TOO_MANY_UNPAID, UNPAID_COOLDOWN (three unpaid orders ran out within 24 hours: online orders pause for a while), ONLINE_PAYMENT_OFF. The same key again answers the same order (`Idempotent-Replayed`). 10 a minute |
| GET | `/api/customer/orders` | `page` (10 a page) | `{ data: [{ id, orderNumber, status, paymentMode, paymentStatus, website, placedAt, paymentDueAt, total, itemCount, firstItemName, moreItems }], meta }`, newest first: every order of the customer (website and WhatsApp orders alike), leaving out website orders cancelled for not being paid in time |
| GET | `/api/customer/orders/{id}` | — | the order (below) |
| POST | `/api/customer/orders/{id}/pay` | — | `{ keyId, razorpayOrderId, amount, currency, name, description, prefill { name, email, contact }, dueAt }` for an order waiting for its payment (the Razorpay order is made now if the first try failed). 422 once it is paid, or when it no longer waits (not paid in time). 20 a minute |
| POST | `/api/customer/orders/{id}/pay/verify` | `{ razorpayOrderId, razorpayPaymentId, razorpaySignature }` (what Checkout's handler receives) | For the Razorpay order stored for this order (400 for another). The admin app checks the signature with the key secret (one app for both checks it at once: 400 when wrong; the shop app has no key secret, so a wrong one is simply never acted on), then reads the payment from Razorpay, as for the `order.paid` webhook (whichever comes first): the order, usually CONFIRMED and PAID within a second. Still AWAITING_PAYMENT after 10 seconds means "confirming": look at the order again. 20 a minute |

| POST | `/api/customer/orders/{id}/cancel` | `{ reason? }` (≤ 300) | A website order still AWAITING_PAYMENT, or CONFIRMED without a shipment (not packed): cancelled by the admin app, its stock back on sale, the "order cancelled" email (not for an unpaid order), and every online payment refunded in full through Razorpay by itself. The order, CANCELLED; asking again answers the same. 422 once packed or on its way, or for an order not placed on the website. 10 a minute |
| POST | `/api/customer/orders/{id}/return-requests` | multipart: `request` = JSON `{ reason (DAMAGED, WRONG_ITEM, NOT_AS_SHOWN, CHANGED_MIND, OTHER), details? (≤ 1000), items [{ orderItemId, quantity }] }`, and up to 4 `photos` (JPEG, PNG, WebP or AVIF, each ≤ 8 MB; the whole request ≤ 12 MB, so shrink photos in the browser) | 201 the request (as in `returnRequests` below). A delivered website order, within the return window (a shop rule, days after delivery), units not already in a return, one waiting request per order. Photos are re-encoded (WebP, ≤ 1,600 px, metadata such as the location removed). 10 an hour |
| GET | `/api/customer/orders/{id}/return-requests/{requestId}/photos/{photoId}` | — | one of the customer's own photos (`image/webp`, never cached) |
| GET | `/api/customer/orders/{id}/invoice` | — | the order's issued invoice as a PDF download; 404 until there is one. 30 a minute |
| POST | `/api/customer/me/delete` | `{ confirm: true }` | Deletes the website account: its sessions, sign-in methods, saved addresses and return photos; the shop's customer record is anonymised ("Deleted customer") and marked `accountDeletedAt`, which also clears the admin's notes; orders and invoices keep their own copy of the details (tax law). Needs a sign-in within the last 10 minutes (422 `SIGN_IN_AGAIN`) and no open order or waiting return request (422 `OPEN_ORDERS`). Clears the session cookie. 5 an hour |

A website order is `{ id, orderNumber, status, paymentMode, paymentStatus, website, placedAt, paymentDueAt
(while AWAITING_PAYMENT), paymentExpired, items [{ id, productName, variantName, quantity, unitMrp,
unitPrice, lineTotal, returnableQuantity }], totals { items, discount, delivery, codFee, total, paid,
refunded, refunding }, shippingAddress, customerNotes, timeline [{ step (PLACED, CONFIRMED, PACKED,
SHIPPED, DELIVERED, CANCELLED, RETURNED), at }], shipment { courierName, trackingNumber, trackingUrl,
status } | null, invoice { invoiceNumber, issuedAt } | null, returns [{ id, status, requestedAt,
receivedAt, items }], returnRequests [{ id, status (PENDING, APPROVED, DECLINED), reason, details, items,
decisionNote, createdAt, decidedAt, photoIds }], actions { canPay, canCancel, canRequestReturn,
returnWindowEndsAt } }`. Nothing internal: no cost, SKU, tax detail, the owner's notes, the reason the
owner typed for a return, or the phone check.
