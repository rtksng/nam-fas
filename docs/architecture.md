# Architecture

Saree Shop Admin is a **feature-based modular monolith**: one Next.js (App Router) application that
contains the admin UI, the versioned REST API (`/api/v1`) and the business services, backed by
PostgreSQL through Prisma.

```mermaid
flowchart LR
  subgraph Browser
    UI[Admin UI<br/>React + TanStack Query]
  end
  subgraph Next.js app (Node.js runtime)
    PX[proxy.ts<br/>optimistic auth redirect<br/>CSP nonce + security headers]
    PAGES[App Router pages<br/>server layout guard]
    API[Route handlers /api/v1<br/>apiHandler wrapper]
    AUTH[Auth.js v5<br/>/api/auth/*]
    SVC[Business services<br/>src/modules/*]
    LIB[lib: db, errors, logger,<br/>validation, storage, pdf,<br/>rate-limit, idempotency, sequences]
  end
  DB[(PostgreSQL)]
  ST[(Local disk / S3-compatible storage)]
  COURIER[Courier APIs<br/>Delhivery]
  UI -->|fetch JSON| API
  UI --> PAGES
  PX --> PAGES
  PX --> API
  API --> SVC
  AUTH --> SVC
  SVC --> LIB
  LIB --> DB
  LIB --> ST
  SVC -->|adapter| COURIER
  COURIER -->|webhooks| API
```

**One build, two apps** (`src/lib/surface.ts`; [operations.md](operations.md#running-the-shop-and-the-admin-as-two-apps)).
`APP_SURFACE=store` runs the shop app (the website, `/api/public/…`, `/api/customer/…`, `/api/webhooks/…`;
database user `saree_store`),
`APP_SURFACE=admin` the admin app (`/admin`, `/login`, `/api/v1`, `/api/auth`, the background work),
and `all` (the default) both in one process. Each app answers 404 for the other's paths: pages in
`proxy.ts`, APIs in `apiHandler` and the Auth.js route. Only the admin app runs the workers
(`instrumentation.ts`); the shop app saves work for them (an outbox row, a webhook event) and wakes
them through PostgreSQL `NOTIFY` on the channel `nam_fas_work` (`src/lib/work-signal.ts`), which is
delivered when the transaction commits. The admin app `LISTEN`s on a connection of its own. The shop
app's public catalog (`modules/catalog`, `/api/public/...`) is cached in its own memory, keyed by a
catalog version that database triggers bump whenever the catalog or the shop settings change, so the
admin's edits show on the website at once without either app reaching into the other. Website
customers sign in on the shop app with Better Auth (`modules/customer-accounts`,
`/api/customer/auth/…`), which has its own secret, tables and cookies; see Authentication & sessions.
Website orders (`modules/checkout`, `/api/customer/orders`) need cost prices, tax details and stock,
which the shop app's database user cannot read, so the shop app files each one in `order_requests`
and wakes the admin app (`NOTIFY`, kind `order`); the admin app's checkout code places it in one
transaction and writes the answer back, while the shop app's request waits for it (usually well under
a second). Razorpay Checkout's verify call is stored like a webhook and settled by the same worker.

## Request lifecycle

`Route handler → apiHandler (request id, the app's door, origin/CSRF check, authentication, path params, optional
preflight, rate limit, Zod validation of query/body, idempotency key) → business service (transaction)
→ Prisma → JSON response`. Errors thrown anywhere are converted by the wrapper into the standard
error envelope. Bodies are read through a bounded reader (`lib/api/body.ts`) that stops with 413 as
soon as the route's limit is exceeded, whatever `Content-Length` claims (JSON 1 MiB by default,
uploads and webhooks have their own limits, Auth.js POSTs 64 KiB). The courier webhook's preflight
checks the shared secret before rate limiting or reading the body.

Route handlers stay thin: parse → call one service function → return. Business rules live in
`src/modules/<module>/*.service.ts` (server-only) and pure, unit-testable rules in
`src/modules/<module>/*.rules.ts` (client-safe, no I/O). Services never import React or route code
and are reusable by the future storefront's public APIs.

## Folder structure

```
assets/fonts/                the Noto fonts the PDFs embed (₹ and Hindi; NOTICE.md: SIL Open Font License)
deploy/                      the server: settings templates, systemd services, Cloudflare Tunnel (deploy/README.md)
prisma/                      schema.prisma, migrations/, seed.ts
prisma.config.ts             Prisma CLI config (schema, migrations, seed, datasource)
scripts/                     init-admin.ts, db/local-postgres.mjs, db/backup.mjs (encryption:
                             db/backup-keys.mjs, bucket: db/offsite.mjs), db/restore.mjs, db/backup-check.mjs
src/
  proxy.ts                   the app's door (prefetches too) + Cloudflare Access token (admin pages, when set up)
                             + optimistic session check + CSP nonce + security headers
  app/
    (auth)/login/            login page (server action: password → two-step code → Auth.js signIn with a ticket)
    (store)/                 the shop's pages (the shop app): home, sarees/[slug], category/[slug], cart,
                             checkout, sign-in, account/(orders), help and policy pages; per request
    robots.ts, sitemap.ts    robots.txt per app, the shop's sitemap
    (admin)/admin/           authenticated admin pages (layout performs the secure session check)
      dashboard/ products/ inventory/ orders/ customers/ settings/
      <route>/_components/   page-specific client components (private folders)
    api/auth/[...nextauth]/  Auth.js handlers
    api/health/              liveness + DB check (public)
    api/v1/**                REST API (admin-only unless noted)
    api/webhooks/razorpay/   Razorpay's webhook (public, signature-checked; the shop app)
    api/webhooks/courier/    the courier's tracking webhook (public, shared secret; the shop app)
    media/[...key]/          public product/category/logo images from local storage
  modules/<name>/            business modules: *.schemas.ts (Zod, client-safe),
                             *.rules.ts (pure logic, client-safe), *.service.ts (server-only),
                             *.types.ts (DTOs)
  components/ui              shadcn/ui primitives
  components/layouts         sidebar, header, breadcrumbs, page header
  components/forms           form field helpers, money input, submit bar
  components/tables          data table, pagination, toolbar, filters
  components/shared          status badges, empty/error states, confirm dialog, money/date display
  components/store           the shop's components (header, product cards, listing, product page, cart,
                             checkout, account, orders, Turnstile, Razorpay Checkout)
  lib/                       db, auth, api, errors, logger, validation, storage, pdf, money,
                             datetime, rate-limit, idempotency, sequences, security (request checks,
                             security/cloudflare-access.ts: the admin's Access token), http (client),
                             payments/razorpay.ts (Razorpay's REST API, no SDK)
  hooks/                     client hooks (debounce, idempotency key, api query helpers)
  config/                    env.ts (server env validation), constants.ts (client-safe)
  types/                     shared/global types (Auth.js augmentation)
  generated/prisma/          Prisma client (generated, git-ignored)
tests/unit | tests/integration | tests/e2e | tests/helpers
docs/
```

## Module dependency structure

Arrows mean "may call". There are no cycles; lower layers never import higher ones.

```mermaid
flowchart TD
  dashboard --> db[(prisma - read only)]
  invoices --> orders
  invoices --> settings
  shipping --> orders
  shipping --> payments
  shipping --> settings
  payments --> orders_read[orders tables: payment fields only]
  payments --> razorpay
  orders --> razorpay_core[razorpay: open-link check only]
  razorpay --> payments_core[payments core: lock and recompute]
  razorpay --> auth
  orders --> customers
  orders --> products
  orders --> inventory
  orders --> settings
  products --> categories
  products --> inventory
  inventory --> settings
  auth --> audit
  categories --> audit
  products --> audit
  inventory --> audit
  orders --> audit
  payments --> audit
  shipping --> audit
  invoices --> audit
  settings --> audit
  customers --> audit
  razorpay --> audit
  customer_accounts[customer-accounts] --> customers
  customer_accounts --> notifications[notifications: queue the code email]
  customer_accounts --> audit
  checkout --> orders
  checkout --> razorpay_pay[razorpay: payment core, refunds, adapter]
  checkout --> webhooks[webhooks: store the verify call]
  razorpay -.->|dynamic import| checkout
```

| Module | Owns tables | Key public functions (all accept a `ctx: ServiceContext`) |
| --- | --- | --- |
| `auth` | admins, admin_sessions | `verifyCredentials`, `createSession`, `validateSession`, `revokeSession`, `changePassword` |
| `audit` | audit_logs | `recordAudit(tx, entry)` |
| `settings` | business_settings | `getSettings`, `updateSettings`, `getShopRules` (the shop rules: `shop-rules.ts`) |
| `categories` | categories | `listCategories`, `getCategory`, `createCategory`, `updateCategory`, `archiveCategory` |
| `products` | products, product_variants, product_images | `listProducts`, `getProduct`, `createProduct`, `updateProduct`, `archiveProduct`, variant + image functions, `searchSellableVariants` |
| `inventory` | inventory, inventory_movements | `applyMovement(tx)`, `reserveForOrder(tx)`, `releaseOrderReservation(tx)`, `shipOrderItems(tx)`, `restockReturnItem(tx)`, `createInventoryForVariant(tx)`, admin adjustments, list queries |
| `customers` | customers, customer_addresses | `listCustomers`, `getCustomer`, `createCustomer`, `updateCustomer`, address functions, `findDuplicates` |
| `orders` | orders, order_items, order_status_history, order_returns, order_return_items | `quoteOrder`, `createOrder`, `updateOrder`, `transitionOrder` (confirm/pack/ship/deliver/cancel), `markOrderShipped(tx)`, `markOrderDelivered(tx)`, returns functions, list/get |
| `payments` | payments, refunds, cod_settlements | `recordPayment`, `recordRefund`, `voidPayment`, `recomputeOrderPayments(tx)`, `recordCodCollection(tx)`, `updateCodSettlement` |
| `razorpay` | payment_links, gateway_refunds, reconciliation_runs | `createOrderPaymentLink`, `cancelOrderPaymentLink`, `refreshPaymentLink`, `refundThroughRazorpay`, `refreshGatewayRefund`, `receiveRazorpayWebhook`, `razorpayWebhookHandler`, `runRazorpaySweep`, `reconcileDay`, `runDueReconciliation`, `findOpenPaymentLink(tx)` (the orders and payments guards) |
| `webhooks` | webhook_events | `storeWebhookEvent`, `processDueWebhookEvents`, `removeOldWebhookEvents`, `startWebhookWorker` (each provider's module handles its own events) |
| `shipping` | shipments, shipment_events | provider registry, `checkServiceability`, `createShipment`, `cancelShipment`, `recordManualEvent`, `applyShipmentEvents(tx)`, `syncTracking`, `reconcileBooking`, `receiveCourierWebhook`, `courierWebhookHandler`, `schedulePickup`, `getLabel` |
| `invoices` | invoices | `issueInvoice`, `cancelInvoice`, `getInvoice`, `listInvoices`, `renderInvoicePdf`, `renderPackingSlipPdf` |
| `dashboard` | — (read only) | `getDashboard({ from, to })` |
| `customer-accounts` | customer_users, customer_sessions, customer_accounts, customer_verifications, customer_rate_limits (through Better Auth) | `customerAuth()` (the Better Auth set-up), `getCurrentCustomer(headers)`, `ensureCustomerLink`, `getMyProfile`, `updateMyProfile`, `listMyAddresses`, `addMyAddress`, `updateMyAddress`, `deleteMyAddress` (the customers module's address functions, for the signed-in customer only), `removeExpiredCustomerAuthRows` |
| `return-requests` | return_requests, return_request_photos | Shop app: `requestMyReturn` (photos through `lib/storage/images.reencodeImage`), `myReturnPhoto`. Admin app: `listOrderReturnRequests`, `approveReturnRequest` (through `orders/returns.service.createReturnTx`), `declineReturnRequest`, `getReturnRequestPhoto`, `notifyNewReturnRequests` |
| `checkout` | order_requests | Shop app: `placeMyOrder`, `getMyOrder`, `startMyPayment`, `verifyMyPayment`, `fileOrderRequest`, `waitForOrderRequest`. Admin app: `processDueOrderRequests` (claims with `SKIP LOCKED`), `carryOutPlaceRequest` / `carryOutPayRequest` (website orders through `orders.insertWebsiteOrderTx`, `confirmOrderStep`, `awaitPaymentStep`), `ensureRazorpayOrder`, `settleCheckoutPayments` (also from the Razorpay webhooks and the reconciliation, by dynamic import), `expireUnpaidOrders`, `startCheckoutWorker`; "My orders": `listMyOrders`, `getMyOrder`, `cancelMyOrder` (the admin app's `carryOutCancelRequest` refunds Razorpay payments), `myInvoicePdf`, `issueDueWebsiteInvoices` |
| `catalog` | catalog_state (read only otherwise) | the shop website's public catalog: `getPublicShop`, `listPublicCategories`, `listPublicProducts`, `getPublicProduct`, `getPublicFilters`, `checkDelivery`, `quoteCart`; allow-list mappers (`catalog.mappers.ts`) and the version-keyed cache (`catalog.cache.ts`) |

Functions suffixed `(tx)` take a `Prisma.TransactionClient` and are designed to be composed inside
another module's transaction (e.g. `orders.transitionOrder` calls `inventory.reserveForOrder(tx)`).

## Cross-cutting conventions

### API envelope
- Success: `{ "data": T }`; paginated lists: `{ "data": T[], "meta": { page, pageSize, total, totalPages } }`.
- Error: `{ "error": { "code", "message", "details"?, "requestId" } }` — never stack traces, SQL or
  secrets. Status codes: 400 `VALIDATION_ERROR`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`,
  404 `NOT_FOUND`, 409 `CONFLICT` / `INVALID_STATE_TRANSITION` / `INSUFFICIENT_STOCK` /
  `DUPLICATE_CUSTOMER`, 413 `PAYLOAD_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`,
  422 `BUSINESS_RULE_VIOLATION` / `IDEMPOTENCY_KEY_REUSED`, 429 `RATE_LIMITED`,
  502 `PROVIDER_ERROR`, 503 `PROVIDER_UNAVAILABLE`, 500 `INTERNAL_ERROR`.
- List query params: `page` (1-based), `pageSize` (default 20, max 100), `sort`, `search`, filters.

### Authentication & sessions
Auth.js v5 Credentials provider, Argon2id passwords. JWT session strategy in an encrypted,
HTTP-only, `SameSite=Lax`, `Secure` (production) cookie. The JWT carries `sid` (an `admin_sessions`
row) and `sv` (admin session version). Every `auth()` call re-validates the row (not revoked, not
expired) and the version — so logout revokes that device immediately and a password change
(`session_version + 1`, all rows revoked) logs out every session. `proxy.ts` only performs an
optimistic cookie-presence redirect; the admin layout and every API handler perform the real check.
Login attempts are rate limited in PostgreSQL (15-minute windows), and every attempt is counted
atomically **before** the password is checked, so parallel requests cannot slip past the limit:
5 per client IP (IPv6 grouped by /64) plus either 10 per known device or 20 for all other browsers
together. A known device is a browser that signed in before: it holds an HttpOnly cookie with a random
id signed with `AUTH_SECRET` (`lib/auth/login-device.ts`, OWASP device-cookie pattern), so strangers'
failed attempts can never lock the owner out of their usual phone or computer. The client IP is the
`X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` places from the right (`CF-Connecting-IP` only with
`TRUST_CF_CONNECTING_IP=true`). Password changes are limited the same way (5 per 15 minutes).

**Sign-in steps and two-step sign-in** (`modules/auth/auth.service.ts`, `second-factor.ts`,
`two-factor.service.ts`). The `/login` server action does every check itself, in up to three steps:

1. `beginAdminLogin` checks the password (throttled as above). Without two-step sign-in it returns a
   login ticket. With it, it returns a second-step token, which the page keeps for 5 minutes in an
   HttpOnly, `SameSite=Strict` cookie sent only to `/login` (`lib/auth/login-challenge.ts`).
2. `completeAdminTwoFactor` checks a 6-digit app code (TOTP, RFC 6238: SHA-1, 30-second steps, one step
   of clock drift either side) or one of 10 recovery codes, and returns a login ticket.
3. Auth.js's Credentials `authorize` accepts **only** `{ ticket }` and calls `redeemLoginTicket`, which
   turns it into a session once (60 seconds). So posting an email and password straight to
   `/api/auth/callback/credentials` signs nobody in, and no step can be skipped.

Only SHA-256 hashes of step tokens (`admin_login_steps`) and recovery codes (`admin_recovery_codes`)
are stored. The authenticator secret is sealed with AES-256-GCM under `ADMIN_TOTP_KEY`
(`lib/auth/secret-box.ts`), bound to the admin row as additional data. No code is accepted twice:
`admins.totp_last_step` records the last accepted time step, and it is updated in the same statement
that accepts the code, so two parallel requests with one code cannot both win; a recovery code is
marked used in the same way. Limits: 5 codes per sign-in; wrong app codes 5 per 15 minutes and 20 per
day, recovery codes 10 per 15 minutes, per known device (from the password step) or for all other
browsers together. They are counted only after the right password, so strangers cannot use them up.
A ticket is refused when it was made before the latest password change, or when it is password-only
and two-step sign-in has been turned on since. Turning two-step sign-in on or off signs out every
other device and ends half-done sign-ins; a password change does the same for every device.

**Website customers** (`modules/customer-accounts`; storefront-plan.md §5) sign in with Better Auth on
the shop app at `/api/customer/auth/*`: Google, or a 6-digit email code (hashed, 5 minutes, 3 tries,
queued in the outbox for the admin app to send). Nothing is shared with the admin's sign-in: its own
`BETTER_AUTH_SECRET`, `customer_*` tables and `saree-customer.*` cookies (host-only, HttpOnly,
SameSite=Lax). Sessions live in the database (cookie cache off), 7 days, renewed daily. Customer
routes use `apiHandler({ auth: "customer" })`: it answers 404 on the admin app or without the
secret, loads the session through `getCurrentCustomer` (imported only when needed, so the admin app
never loads Better Auth), answers 401 without one, links the account to its `customers` row
(`ensureCustomerLink`), and hands the route `customer` (account id, customer id, email). Rate limits
and idempotency scopes are per customer, and `ctx.customerId` makes the customer the actor of the
audit entries the route writes (`audit_logs.customer_id`; `admin_id` stays NULL).

### Database users
The app connects as `saree_app`, a database user that owns nothing: it reads and writes rows but cannot
change tables, switch off the protective triggers or TRUNCATE, and it has no UPDATE/DELETE right on
the history tables (the rights mirror the triggers). Migrations, restores and grants run as
`saree_owner` (`MIGRATION_DATABASE_URL`, which the running app should not have); backups as the
read-only `saree_backup`. At startup `lib/database-user-check.ts` logs a warning (an error in production)
if the app's user owns the tables or is a superuser. See [operations.md](operations.md#database-users).

### CSRF and origin checks
State-changing API requests (POST/PUT/PATCH/DELETE) must carry an `Origin` (or
`Sec-Fetch-Site: same-origin`) matching the app origin; JSON bodies require
`Content-Type: application/json`. Courier webhooks are exempt and authenticate with
provider-specific secrets. Auth.js protects its own endpoints with its CSRF token. Better Auth's
routes get the same origin check from our route (`/api/customer/auth/[...all]`), on top of Better
Auth's own.

### Idempotency
Critical POSTs (create order, order status change, payment, refund, inventory adjustment,
shipment creation, manual shipment event, return, invoice) require an `Idempotency-Key` header
(8–100 chars, `[A-Za-z0-9_-]`). Inside the business transaction the service takes
`pg_advisory_xact_lock(scope:key)`, replays a stored response if the key was already used with the same
request hash (`Idempotent-Replayed: true`), rejects reuse with a different body (422), and otherwise
stores the response in `idempotency_records` in the same transaction (24 h retention). Database
constraints provide a second layer (`reference_key`, `active_for_order_id`, `(method, reference)`).
On customer routes the scope includes the customer (`<scope>:customer:<account id>`), so one customer
can never replay another's stored response.

### Money, discounts and tax
- Integer paise everywhere (API, DB, services). The UI converts rupee strings to paise with string
  arithmetic (`lib/money`), never floats. Percentages are basis points.
- Product: `finalPrice = sellingPrice − discount`; PERCENTAGE discount = `round(price × bps / 10000)`;
  rules: `0 < sellingPrice ≤ MRP`, `costPrice ≥ 0`, `0 < discount < sellingPrice`, final price `> 0`.
- Order: `lineSubtotal = unitFinalPrice × qty`; order discount allocated to lines by the
  largest-remainder method; `grandTotal = itemsSubtotal − orderDiscount + shippingCharge`.
- Prices are **GST-inclusive** (MRP convention). When the business is GST-registered (settings) the
  included tax per line is `round(lineTotal × r / (10000 + r))`; invoices split it into CGST+SGST
  (same state) or IGST (different state). No GST is computed or shown when the business is not
  registered. Shipping charges carry no separate GST in the MVP.
- All totals are computed on the server; client totals are previews only (`POST /orders/quote`).

### Time
Timestamps are `timestamptz` (UTC). Display uses the business time zone from settings (default
`Asia/Kolkata`). Date-range filters (`from`/`to` = `YYYY-MM-DD`) are interpreted in the business
time zone. Order numbers use the business-local year (`ORD-2026-00001`); invoice numbers use the
Indian financial year (`INV/2627/00001`, ≤ 16 characters for GST).

### Logging & errors
`lib/logger` writes structured JSON lines (`level, time, msg, requestId, ...`) with recursive
redaction of secrets (password, token, secret, authorization, cookie, api key). Request logs contain
method, route, status, duration, admin id — never bodies or customer PII. `lib/errors` defines
`AppError` subclasses; Prisma errors are mapped (unique → 409, not found → 404, FK/CHECK → 409/422).

### Storage
`lib/storage` exposes a `StorageProvider` (`put`, `read`, `delete`, `exists`, `publicUrl`) with a local
disk implementation (development; `STORAGE_LOCAL_DIR`, served by `/media/*`) and an S3-compatible
implementation (production; signed with `aws4fetch`). Only object keys are stored in PostgreSQL.
Uploads are validated by size, magic bytes and a full decode with `sharp`, re-encoded to WebP
(metadata stripped, max 2000 px) with a 400 px thumbnail. Keys under `private/` (shipping labels)
are never served publicly.

### Security headers
`proxy.ts` sets a nonce-based CSP (`default-src 'self'`, `script-src 'self' 'nonce-…' 'strict-dynamic'`,
`object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), plus
`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options` and HSTS in
production. Environment variables are validated with Zod at startup (`src/config/env.ts`); in
production the app refuses to start without https `APP_URL` and `AUTH_URL` on the same origin (plain
http only for localhost), with a placeholder or short `AUTH_SECRET` (< 43 characters), a webhook
secret shorter than 32 characters or an http courier API URL.

### Customer emails
`modules/notifications` emails customers about their orders (received, confirmed, packed, shipped,
out for delivery, delivery failed, delivered, cancelled, payment received, refund, return requested,
return received, invoice with the PDF attached) through SMTP with Nodemailer (`lib/email/mailer.ts`:
Gmail, Zoho ZeptoMail or any provider). The design keeps order actions fast and emails reliable:

- **Transactional outbox.** The services call `queueOrderEmail(tx, …)` inside the same transaction as
  the change (`orders.core` `moveStatus` for every status, plus order creation, payments, refunds,
  returns, invoices and shipment events). The `email_messages` row commits or rolls back with the
  change; `dedupe_key` makes a second "confirmed" email for the same order impossible. Nothing is
  queued while SMTP is not configured, for an order without an email address, or for a switched-off
  kind of email.
- **Sent right after the response.** Queueing registers Next.js `after()`, so the email is sent within
  a second or two of the action without the admin ever waiting for the mail server. Queueing also
  signals the admin app's sender (`NOTIFY`, delivered at commit), so an email the shop app queues goes
  out as fast; the shop app itself never sends.
- **Background sender.** `instrumentation.ts` starts a small loop per server process
  (`EMAIL_RETRY_INTERVAL_SECONDS`, default 30) that retries failures after 1, 5 and 30 minutes (then
  marks them FAILED) and picks up anything missed, e.g. after a restart. Next.js loads server modules
  once for `instrumentation.ts` and once for the routes, so the shared state lives on `globalThis` (the
  SMTP pool, the dispatch runner) and nothing that crosses the two copies may rely on a plain
  `instanceof`: `EmailSendError` carries a `Symbol.for` brand for that reason.
- **Safe to scale out.** Senders claim rows with `FOR UPDATE SKIP LOCKED` and a 5-minute lease, so any
  number of processes can send at once without duplicates; each sends up to 4 emails in parallel over a
  pooled SMTP connection (3 connections, reused).
- **Rendered at send time** from the current data with pure templates (`notifications.templates.ts`:
  one content model rendered to HTML and plain text, everything escaped, links http(s) only). An email
  that no longer makes sense is SKIPPED instead (e.g. "shipped" when the order was delivered in the same
  update, a voided payment, a cancelled invoice).
- **Admin module** (`/admin/emails`): the log with status, failure reason and "Send again" (optionally
  to a corrected address), on/off switches per kind with previews, a test email, and an email card on
  every order.
- **Security alerts** (`modules/security-alerts`) reuse the outbox: type `SECURITY_ALERT`, no order, sent
  to the admin's own address.
  - The sign-in steps and the security changes call `queueSecurityAlert(tx, …)` inside their
    transaction. The failed-attempt alerts are queued outside one and can never fail the request.
  - The payload holds what the email says (time, IP address, the browser in plain words such as "Chrome
    on Windows", the sign-in method, the recovery codes left), never a secret. It is rendered with the
    same templates, without the customer "contact us" footer and without links.
  - Alerts a stranger can repeat (right password with a wrong code, the sign-in limit reached) share a
    dedupe key per clock hour, so a flood sends one email an hour.
  - `admin:init --reset-password` and `--disable-two-step` write their alert straight into the outbox.

### Razorpay
`lib/payments/razorpay.ts` talks to Razorpay's REST API with `fetch` (timeouts, no redirects, answers
checked with Zod) and checks webhook signatures in constant time. Like the courier calls, Razorpay
calls run **outside** database transactions: a request is saved first (a payment link as CREATING, a
refund as REQUESTED with its own idempotency key), Razorpay is asked, and the answer is applied in a
new transaction under the order lock. A lost answer is recovered by the link's reference or the
refund's key. Webhooks are stored (`webhook_events`) and handled by the webhook worker
(`modules/webhooks`, one for every provider: it claims rows with `SKIP LOCKED`, retries for about a
day, and removes handled events after 30 days). The Razorpay worker (`razorpay.worker.ts`) catches up
on anything a missing webhook would have said, and compares each day with Razorpay's own lists the next night (`reconciliation.service.ts`). See [lifecycles.md](lifecycles.md#online-payments-razorpay).

### Courier integration
`modules/shipping/providers` defines `ShippingProviderAdapter` with optional capabilities. The
manual provider (always available) records courier/AWB details entered by the admin and generates a
printable label. The Delhivery adapter is enabled only when its credentials are configured. Provider
calls run **outside** database transactions with timeouts; results are applied in a subsequent
transaction, so courier failures never corrupt order or inventory data. The courier's tracking
webhook (`/api/webhooks/courier/{provider}`) is stored like Razorpay's and applied by the same webhook
worker (`courier-webhooks.service.ts`). See [courier-integration.md](courier-integration.md).

## Related documents
- [database.md](database.md) — ERD, tables, constraints and invariants
- [lifecycles.md](lifecycles.md) — order, inventory, payment and shipping lifecycles
- [api.md](api.md) — endpoint reference
- [roadmap.md](roadmap.md) — implementation roadmap and status
