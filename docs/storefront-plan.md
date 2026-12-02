# Customer website (storefront): APIs, accounts and Razorpay payments

Status on 27 Nov 2026: **a plan, with the owner's decisions settled** (section 10). None of it is built
yet. It builds on the finished admin backend.
- The security rules every step follows are in [security-plan.md](security-plan.md).
- Every business value the owner may want to change lives in one place, the **Shop rules** settings
  (section 3): the COD fee, the free-delivery amount, the return window and so on.

## 1. Ground rules (from project.md)

- The website gets its own APIs:
  - `/api/public` needs no login;
  - `/api/customer` is for a signed-in customer.

  It never calls the admin's `/api/v1` (project.md:844).
- Public responses never include any of these (project.md:845):
  - cost prices or stock details;
  - other customers' data;
  - settings.
- Website orders go through the **same services** as admin orders (project.md:108, 367). Prices, stock
  reservation, payments, invoices and customer emails therefore behave exactly the same way.
- Stock and payment data are never cached in a way that could give wrong business data
  (project.md:998).
- Build only what the launch needs, and no placeholder modules (project.md:1089, 1188).

## 2. Shape of the system (decided: one codebase, two apps)

The owner asked for the most secure and scalable option. That is **one codebase and one build, run as
two separate apps from launch**. The website adds:
- its pages in `src/app/(store)`;
- its APIs under `src/app/api/public`, `src/app/api/customer` and `src/app/api/webhooks`.

| | Shop app | Admin app |
| --- | --- | --- |
| Address | `www.<domain>` | `admin.<domain>` |
| Serves | Storefront pages, `/api/public`, `/api/customer`, `/api/webhooks`, `/media` | `/admin`, `/login`, `/api/v1`, `/api/auth` |
| Who can reach it | Everyone, through Cloudflare | Only the owner, through Cloudflare Access |
| Database user | `saree_store`: only the tables and rights the shop needs | `saree_app` |
| Secrets it holds | `BETTER_AUTH_SECRET`, `TURNSTILE_SECRET_KEY`, `GOOGLE_CLIENT_SECRET`, Razorpay keys | `AUTH_SECRET`, Razorpay keys, SMTP password, courier keys |
| Background jobs | None | Emails, expiring unpaid orders, webhook processing, reconciliation |
| Copies | As many as traffic needs | One |

- **Why this is the secure choice:**
  - The shop faces the whole internet, so that is where an attack would start.
  - A bug there lands in a process with no admin pages, no admin secret and no SMTP password.
  - Its database user can't touch admin tables or switch the database's protections off.
  - The admin app can't even be reached without passing Cloudflare Access.
- **Why it scales:**
  - The shop app can run several copies when traffic grows, without touching the admin.
  - Everything the copies share is already in PostgreSQL: sessions, rate limits, idempotency keys, the
    email outbox and webhook events. So the copies always agree.
  - A busy sale day on the website never slows the admin down.
- **How one codebase becomes two apps:**
  - An `APP_SURFACE=store|admin` setting.
  - Each app refuses the other's paths: in the proxy for pages, and in `apiHandler` for APIs (the proxy
    skips `/api`).
  - A new `STORE_URL` joins `APP_URL`, which stays the admin address. Each door checks requests against
    its own origin.
- **Emails still go out within seconds,** even though the shop app never sends email itself and never
  holds the SMTP password:
  1. it writes the email to the outbox, in the same transaction as the order;
  2. it wakes the admin app's sender with PostgreSQL `NOTIFY`;
  3. the sender, which is listening (`LISTEN`), delivers at once.
- **Orders are placed by the admin app** (built with step 6). Placing an order reads cost prices, tax
  details and stock counts, which the shop app's database user cannot read. So the shop app files the
  customer's order in `order_requests` and wakes the admin app (`NOTIFY`), which places it in one
  transaction (prices, stock and the order together) and writes the answer back, usually well under a
  second; the shop app waits for it. A request nobody started within 20 seconds is given up, so an
  order is never placed after the customer was told it failed.
- **Not chosen: a separate storefront codebase talking to an API.** It means much more code and a whole
  internal API to secure, for little extra protection at this size. One codebase also keeps an order's
  prices, stock and payment in one database transaction.

## 3. Groundwork and shop rules

The code map of 27 Nov 2026 found these gaps.

1. **The root layout applies to every page:**
   - it sets `robots: noindex`;
   - it calls `await connection()`, which makes every page dynamic.

   Both move into the admin layout, so the shop's pages can appear in Google and be cached. **Built
   28 Nov 2026:** the admin and sign-in layouts carry both; the root layout carries neither.
2. **Category slugs change when a category is renamed.** Keep them stable, as product slugs already are,
   so links to the website never break. **Built 28 Nov 2026:** a rename keeps the slug; clearing it (or
   `slug: null`) makes a new one from the name.
3. **`apiHandler` gets `auth: "customer"`.** It checks the customer session and passes `ctx.customerId`.
   - Every route also checks that it was called on the right address.
   - Idempotency keys get the customer in their scope (today a key is global).
4. **`ServiceContext` gets a customer actor**, so status history and the audit log say "customer"
   instead of "system".
5. **Catalog queries the admin list doesn't have yet** (built with step 4, in `src/modules/catalog`):
   - look-up by slug;
   - filters for fabric, colour, saree type, occasion, price range and featured;
   - sorting by newest and by price.

   Check the indexes with `EXPLAIN`. `isFeatured` is stored today but nothing reads it.

   Checked on 28 Nov 2026 (`.local/explain-catalog.mjs`): the list walks `products (status,
   created_at)` (backwards for "newest"), and checks variants through their `(product_id, sort_order)`
   index; the text filters (fabric, colour, type, occasion) are applied to those rows, under a
   millisecond at the shop's size. Beyond about 10,000 products, add expression indexes such as
   `lower(btrim(fabric))`. The `featured` filter now reads `isFeatured`.
6. **Shop rules settings**, described below. Today there is only one flat `defaultShippingCharge`.
7. **Payments:** a `RAZORPAY` payment method and the Razorpay records described in section 7.
8. **Order status `AWAITING_PAYMENT`**, explained in section 6. The state machine and its database
   trigger gain three transitions (**built 28 Nov 2026**; orders are still created as PENDING):
   - `PENDING → AWAITING_PAYMENT`;
   - `AWAITING_PAYMENT → CONFIRMED`;
   - `AWAITING_PAYMENT → CANCELLED`.
9. **Two apps from one build** (section 2):
   - the `APP_SURFACE` and `STORE_URL` settings;
   - the `saree_store` database user;
   - the `NOTIFY`/`LISTEN` wake-up for the admin app's sender.

   **Built 28 Nov 2026** (step 3 below).
10. **The courier webhook moves** to `/api/webhooks/courier/{provider}` on the shop app, because the admin
    app sits behind Cloudflare Access. The shop app stores incoming webhooks, and the admin app's worker
    processes them. **Built 28 Nov 2026.**
11. **A COD fee line on orders.** Orders, invoices, emails and the amount the courier collects gain a
    separate "Cash on delivery fee" line. The fee is stored on each order.

### Shop rules: change a value once, it applies everywhere

Built on 28 Nov 2026: `src/modules/settings/shop-rules.ts` (types, limits, defaults, the shipping and
fee helpers), `getShopRules()` in `settings.service.ts`, Settings → Shop rules, and the COD fee line on
orders, invoices, emails and the courier's COD amount (migration `20261128090000_shop_rules`). "Free
delivery above ₹3,000" is implemented as free shipping when the goods come to ₹3,000 **or more**, after
discounts.

All the values below live in **Settings → Shop rules** in the admin, so the owner changes them in one
place and every part of the system follows:

| Rule | Value now | Used by |
| --- | --- | --- |
| Cash on delivery available | On | Website checkout, admin order form |
| COD fee | ₹39 | Every COD order, as its own line |
| Highest order total for COD | ₹10,000 | Website checkout |
| Open COD orders per customer | 2 | Website checkout |
| Delivery charge | The current flat charge (`defaultShippingCharge`) | All orders |
| Free delivery above | ₹3,000 | All orders |
| How long an unpaid online order holds stock | 30 minutes | Website checkout |
| Unpaid online orders per customer | 2 | Website checkout |
| Show "Only a few left" at | 3 or fewer | Website |
| Return window after delivery | 3 days | Website return requests |
| Automatic invoices | On: online orders when paid, COD orders on delivery | Website orders |

Fixed rules, not settings:
- customers can cancel until an order is packed;
- returns always need the owner's approval;
- an account is needed to order.

How it works:
- **One place in the database.** The values are columns of the single `business_settings` row.
  - Each column has a database check, with the same limits in the Zod schema. For example, the COD fee
    must be ₹0–₹500 and the return window 0–30 days.
- **One reader in the code:** `getShopRules()` in the settings module.
  - Checkout, the cart quote, the admin order form, `/api/public/shop` and the background jobs all call
    it.
  - No value is typed anywhere else in the code.
- **Changing a value:**
  1. The owner edits it in Settings and saves.
  2. An audit entry records the old and new value.
  3. It takes effect straight away, because the website's `shop-rules` cache tag is refreshed.
- **Admin orders follow the same rules, as defaults.** The order form pre-fills the delivery charge (free
  above ₹3,000) and adds the COD fee to COD orders. The owner can still change both for a single order.
- **Old orders never change.** Each order stores the COD fee and delivery charge it was placed with. A new
  fee never alters earlier orders or their invoices.
- **The website shows the current values,** for example "Free delivery above ₹3,000" and "Cash on
  delivery: ₹39 fee".
- **GST:** the COD fee is handled like the delivery charge, which carries no separate GST in the current
  design. Confirm with your CA whether either should be taxed.
- **Never shop rules:** passwords, keys and other secrets. They stay in the server's environment, never in
  the database or the admin.

## 4. Public API (`/api/public`, no login)

| Method | Path | Returns | Caching |
| --- | --- | --- | --- |
| GET | `/api/public/shop` | Shop name, logo, phone, WhatsApp, email, GSTIN, and the shop rules customers need (delivery, COD, returns) | Cached; refreshed when settings or shop rules change |
| GET | `/api/public/categories` | Active categories: name, slug, image, order | Cached, tag `catalog` |
| GET | `/api/public/products` | Product cards: name, slug, image, price, MRP, discount, stock status. Filters: category, fabric, colour, saree type, occasion, price range, featured, in stock. Sorting: newest, price. Pages of 24 | Cached per query, tag `catalog` |
| GET | `/api/public/products/{slug}` | Details, attributes, images, active variants with price and stock status | Cached, tag `product:{id}` |
| GET | `/api/public/filters` | The values each filter can take (fabrics, colours, saree types, occasions, with counts) and the price range, over the shop or one category | Cached |
| GET | `/api/public/delivery?pincode=` | Whether we deliver there, COD availability, delivery charge | From the shop rules; rate-limited |
| POST | `/api/public/cart/quote` | Current prices, stock status and totals for a cart, via `quoteOrder` (no writes) | Never cached; rate-limited |

- **What the website shows:**
  - only ACTIVE products in an ACTIVE category, with ACTIVE variants (the admin can also sell INACTIVE
    products on WhatsApp; the website cannot);
  - stock as a status, never a number: "In stock", "Only a few left" (at 3 or fewer, a shop rule) or
    "Sold out".
- **Allow-list mappers.** Every response is built by a `toPublic…` mapper that lists each allowed field.
  Tests fail if any of these appear:
  - cost prices;
  - physical, reserved or damaged stock;
  - product codes;
  - archived data.
- **Caching** (built differently from the first plan): the admin app runs in another process, and
  Next.js `revalidateTag` only clears the cache of its own process, so the admin could never clear the
  shop app's cache. Instead:
  - the shop app keeps answers in its own memory (`src/modules/catalog/catalog.cache.ts`), keyed by the
    **catalog version**;
  - database triggers bump that version (`catalog_state`) as the transaction that changes a product,
    variant, photo, category or the shop settings commits (once per transaction, so concurrent changes
    never wait on it), and every lookup reads it first, so an edit or a product taken off sale shows
    with the next request;
  - each answer is kept at most 60 seconds, so stock statuses (orders change stock all the time, so they
    do not bump the version) are at most a minute old;
  - the cart quote and order placement always read stock live.
- **Delivery look-ups.** With the manual provider, the answer is "we deliver across India", with the
  charge and COD from the shop rules (rate-limited per IP). A courier's own PIN-code check needs its API
  token, which only the admin app holds; checkout (step 6) asks it through the admin app, with the
  answers kept per PIN code.
- **Built 28 Nov 2026** (step 4): `src/modules/catalog` (rules, schemas, allow-list mappers, the cache,
  the queries), the routes under `src/app/api/public`, and read rights for `saree_store` column by
  column (`STORE_COLUMN_READS`: no cost price, SKU, product code or stock count can be read at all).

## 5. Customer accounts and API (`/api/customer`)

### Sign-in with Better Auth

- **Better Auth** is open source (MIT), free and self-hosted. Version **1.7.16 or later** is needed (that
  release fixed several sign-in flaws, including one where a phone number could be claimed before it was
  verified); the shop pins **1.7.28**, with its install scripts and telemetry off.
- **Mounted at `/api/customer/auth/*`** (`basePath`, handler in
  `src/app/api/customer/auth/[...all]/route.ts`), on the shop app only, and only once
  `BETTER_AUTH_SECRET` is set (404 otherwise). The admin's Auth.js keeps `/api/auth/*`.
- **Separate from the admin:**
  - its own secret, `BETTER_AUTH_SECRET` (without it, Better Auth would reuse the admin's
    `AUTH_SECRET`); the admin app refuses it in production;
  - its own tables through the Prisma adapter, written by hand rather than by `npx auth generate`:
    `customer_users`, `customer_sessions`, `customer_accounts`, `customer_verifications` and
    `customer_rate_limits`;
  - its own cookies (`saree-customer.*`), host-only on the shop address.
- **Sign-in methods** (plugins):
  - Google (`socialProviders.google`, when its keys are set) and an email code (`emailOTP`) at launch,
    both free;
  - a phone code (`phoneNumber`) by WhatsApp or SMS later, when you decide to pay for it.

  A verified phone number is required for COD (decision 4). Until phone codes exist, the phone a
  customer saves is a contact number only: **checkout (step 6) must settle how COD works meanwhile.**
- **Settings that matter for security** (security plan 3.6):
  - codes are stored hashed (`storeOTP: "hashed"`; the default is plain text), 6 digits, valid 5
    minutes, 3 tries;
  - at most one code a minute and ten a day to an address, and fifty a day from one network, counted in
    PostgreSQL (shared by every copy of the shop app), on top of Better Auth's own limiter, which uses
    the database store and the client IP from our trusted-proxy rules (never a header the client sent);
  - Cloudflare Turnstile before a code is sent or a Google sign-in starts (required in production);
  - the session cookie cache stays off, so a revoked session stops working at once;
  - a new email needs a code to the current address and one to the new address.
- **The shop app never sends email.** A code is queued in the outbox as a `CUSTOMER_CODE` email; the
  admin app sends it within seconds (woken by `NOTIFY`) and then wipes the code from the outbox. The
  admin's email log lists code emails without the code: they cannot be previewed or sent again, and
  one is not sent at all once 5 minutes old.
- **Phone-only accounts** (with phone codes, later) get a placeholder email, because Better Auth always
  needs one (`signUpOnVerification.getTempEmail`). It must never be copied into `customers.email`, or
  order emails would go nowhere.
- **Linking to existing customers.** Each website account links to at most one row in `customers`
  (`customer_users.customer_id`, unique).
  - If the account's verified email matches exactly one customer who has no account yet, the account is
    linked to it, and that person's earlier WhatsApp orders appear under "My orders" (step 7). This is
    checked on each request until the account is linked. A verified phone will link the same way once
    phone codes exist.
  - Otherwise the customer is created when the person first saves a name and phone (`customers.phone`
    is required), and the admin's duplicate warning shows possible matches.
  - Once linked, the customer's email follows the account's.
- **Built 28 Nov 2026** (step 5): `src/modules/customer-accounts` (the Better Auth set-up, the session
  lookup, linking, the profile and the address book), customer auth in `apiHandler`, the customer as the
  audit actor (`audit_logs.customer_id`), the routes under `src/app/api/customer`, the code email, the
  hourly clean-up in the admin app, and the `saree_store` rights for all of it. Database triggers stop
  the shop app from queuing any other kind of email or writing audit entries as the admin. Deleting an
  account (`/api/customer/me/delete`) comes with step 7.

### Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET, PATCH | `/api/customer/me` | **Built.** Name, email and contact phone (both needed once, to complete the profile). The email changes through sign-in (codes to the current and the new address); the phone will need a code once phone codes exist |
| GET, POST, PATCH, DELETE | `/api/customer/addresses[/{id}]` | **Built.** Saved addresses, using the existing customer services (once the profile is complete) |
| POST | `/api/customer/orders` | **Built.** Place an order: items, a saved address, online payment or COD. Needs an `Idempotency-Key` |
| GET | `/api/customer/orders` | **Built.** The customer's own orders |
| GET | `/api/customer/orders/{id}` | **Built.** Details, status timeline, tracking link, invoice, returns and what can be done |
| POST | `/api/customer/orders/{id}/pay` | **Built.** Start or retry the Razorpay payment |
| POST | `/api/customer/orders/{id}/pay/verify` | **Built.** Razorpay Checkout's success data: ids and signature |
| POST | `/api/customer/orders/{id}/cancel` | **Built.** Cancel before packing |
| POST | `/api/customer/orders/{id}/return-requests` | **Built.** Ask for a return: reason and photos, within the return window |
| GET | `/api/customer/orders/{id}/invoice` | **Built.** The invoice PDF, once issued |
| POST | `/api/customer/me/delete` | **Built.** Delete the account. Personal data is anonymised; orders stay for tax |

Every endpoint takes the customer from the session (401 without one), and a foreign id gets 404. Rate
limits and idempotency keys are counted per customer, so one customer can never replay another's
stored answer. See [api.md](api.md#customer-sign-in-and-account-website) for the built ones.

## 6. Website orders: life cycle

### Online payment (Razorpay)

1. **The customer places the order.** The server:
   - recalculates prices, the delivery charge and the total;
   - creates the order (source `WEBSITE`, payment mode `PREPAID`, status **`AWAITING_PAYMENT`**);
   - **reserves the stock immediately**, so nobody else can buy the last piece while the customer pays.

   These orders are:
   - hidden from the admin's working lists;
   - left out of sales figures;
   - sent no "order received" email.

   A customer can have at most 2 unpaid online orders at a time (a shop rule), so nobody can tie up
   stock.
2. **The server creates a Razorpay order** for exactly that amount, with our order number as the receipt,
   and returns its id to the checkout.
3. **The customer pays** in Razorpay Checkout: UPI, card, netbanking or wallet.
4. **The payment is confirmed** by whichever comes first: the verify call or the webhook. Both use the
   same code, which runs only once:
   1. check the signature;
   2. fetch the payment from Razorpay;
   3. compare amount, currency and order;
   4. record the payment (method `RAZORPAY`, reference = the Razorpay payment id, which is unique);
   5. move the order to `CONFIRMED`;
   6. send the "order confirmed" and "payment received" emails.
5. **Not paid within 30 minutes** (a shop rule): the admin app's worker cancels the order and releases
   the stock. No email is sent.
6. **A payment arrives after the order expired:** it is refunded through Razorpay automatically, the
   customer gets an email and the owner gets an alert.

### Cash on delivery

- **Allowed only when all of these hold:**
  - the phone number is verified;
  - COD is switched on;
  - the PIN code supports COD;
  - the total is at most ₹10,000;
  - the customer has fewer than 2 open COD orders.

  The limit, the count and the on/off switch are shop rules.
- **The ₹39 COD fee** (a shop rule) is added to the order as its own line.
- **The order is confirmed at once:** stock is reserved and the "order confirmed" email goes out.

### Built 28 Nov 2026 (step 6)

- `src/modules/checkout`: the order requests (shop app ↔ admin app), placing website orders, settling
  their payments, the expiry check (every minute, in the admin app's checkout worker) and the customer's
  order endpoints; the routes under `src/app/api/customer/orders`.
- **Cash on delivery, as the owner chose on 28 Nov 2026** (decision 4 asked for a verified phone, and
  phone codes are not built yet): website COD orders are confirmed at once, as planned, and marked for a
  **phone check**. The owner calls or WhatsApps the customer, presses "Phone checked" on the order page,
  and only then can the order be packed or handed to a courier (the app and a database check both refuse
  it before). The orders list shows "Call first" on these orders. Once phone codes exist, a verified
  phone can skip the call. The other COD rules hold: switched on, within the COD total and the open COD
  orders limit, the ₹39 fee. The bot check (Turnstile) runs before every order is placed (COD and,
  since the launch review, online ones too).
- **What the website can order:** only what it shows (active products of active categories, active
  variants, priced). A problem line says which item and why (unavailable, sold out, not enough), never
  how many are left, and nothing is reserved.
- **Unpaid online orders** are left out of the orders list and the dashboard while they wait, and also
  once cancelled for not being paid in time (choose their status in the list to see them). Before
  cancelling one, the admin app asks Razorpay whether it was paid after all.
- **The PIN-code check** for COD uses the shop rules (the manual courier: COD everywhere while it is
  switched on); a courier's own COD check comes with its API.
- Invoices for paid website orders (automatic, a shop rule) come with step 7, with "My orders".

### After confirmation

Everything works exactly as admin orders do today: packing, shipment, courier updates, delivery,
invoice, returns and the status emails.

### Customer cancellation, returns and invoices

- **Cancelling:** allowed while the order is `CONFIRMED`, i.e. not yet packed.
  - An online payment is refunded in full through Razorpay automatically.
  - A COD order has nothing to refund.
- **Returns:**
  1. The customer sends a return request (reason and photos) within 3 days of delivery (a shop rule).
  2. The owner approves or declines it in the admin.
  3. Approval creates the return in the existing returns module: pickup, receiving and refund.
- **Invoices** are issued automatically (a shop rule switch). Customers download them from "My orders".
  - Paid online: issued automatically when payment succeeds.
  - COD: issued on delivery, so a refused COD parcel never needs a credit note.

**Built 29 Nov 2026 (step 7):**
- **My orders** lists every order of the customer (WhatsApp orders too, once the account is linked),
  leaving out website orders never paid in time. An order shows its steps (from the order's own
  timestamps, never the owner's notes), the courier and tracking link, the invoice, returns and return
  requests, and what can be done now.
- **Cancelling** is for website orders (others: "contact the shop"): still unpaid, or confirmed with no
  shipment. Filed for the admin app like an order: the stock goes back on sale, every Razorpay payment is
  refunded in full by itself (money paid another way is left to the owner, who is told), and the owner
  is emailed about every cancellation.
- **Return requests** are for delivered website orders, within the window, for units not already in a
  return, one waiting request per order (a database rule). Up to 4 photos, re-encoded and kept in the
  database (the shop app holds no file-storage keys). The owner is emailed within a minute; accepting
  records the customer return; declining needs a reason, which the customer gets by email (new email
  "Return declined"). A decided request never changes.
- **Invoices** are issued automatically by the admin app's worker within a minute (when the shop rule is
  on); an order that ever had an invoice is left alone, and a failure is reported to the owner once.
  Customers download the PDF, rendered from the invoice's stored snapshot.
- **Deleting the account** needs a sign-in within the last 10 minutes and no open order or waiting
  return request. The account, its sessions, addresses and return photos are deleted, and the customer
  record is anonymised, the owner's notes included (owner's choice, 30 Nov 2026); orders and invoices
  keep their own copy (tax law).

## 7. Razorpay

### Building blocks

- **Server adapter** `src/lib/payments/razorpay.ts` (built 28 Nov 2026 for payment links and refunds;
  creating orders comes with checkout). It uses Node's own `fetch` and crypto rather than the official SDK:
  the SDK (2.9.8) needs axios, sets no timeout, cannot send the refund idempotency header and compares
  webhook signatures with a plain `===`.
  - Signatures are checked in constant time (`verifyWebhookSignature`, with Node's `timingSafeEqual`).
  - Signatures are checked against the Razorpay order id stored on our side, never the one the browser
    sends back.
  - Amounts are whole paise, ₹1 at least. The receipt is our order number, which is unique and within
    Razorpay's 40-character limit.
  - Refund requests carry an `X-Refund-Idempotency` key, so a retry never refunds twice.
- **Keys:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. Test keys
  (`rzp_test_…`) everywhere except production.
- **Data:**
  - **`payments`** gets:
    - a new method, `RAZORPAY`;
    - the Razorpay payment id as the transaction reference. The pair (method, reference) is already
      unique, so a payment can never be recorded twice;
    - new columns for the Razorpay order id, the payment kind (UPI, card, …), the fee and its tax.
  - **`gateway_refunds`** is a new table that can change: requested → processed or failed. The
    existing `refunds` table cannot be changed after writing, so a row is added there only once
    Razorpay reports the refund as processed.
  - **`webhook_events`** is a new table: event id (unique), type, received at, processed at, result.
    Every event is handled once, and no secrets or card data are stored.
- **Webhook endpoint** `POST /api/webhooks/razorpay`.
  - It reads the raw body with a size cap and checks `X-Razorpay-Signature` (HMAC-SHA256 with the
    webhook secret) before parsing anything.
  - It stores the event under its `x-razorpay-event-id` and answers at once. Razorpay counts anything
    slower than 5 seconds as a failure, retries for 24 hours and then switches the webhook off. The
    background worker does the processing.
  - Razorpay may send an event more than once and in any order, so every handler is safe to run twice.
  - Events handled:
    - `payment.captured`, `payment.failed`, `order.paid`;
    - `refund.processed`, `refund.failed`;
    - `payment_link.paid`, `payment_link.expired`.
  - Optionally, Cloudflare or nginx accepts this path only from Razorpay's published IP addresses. The
    signature stays the real check.
- **Razorpay dashboard:**
  - automatic capture is on;
  - webhooks point to the production address only;
  - two-step login is on.

### In the admin

- **On the order page:**
  - the online payment's details (Razorpay ids, method, status);
  - a **Refund through Razorpay** button. It asks for a two-step code, allows partial refunds and
    never refunds more than was paid.
- **A Payment link button** for WhatsApp and Instagram orders.
  1. It creates a Razorpay payment link for the balance due, valid for 7 days. Its reference is the
     order number plus a counter, because Razorpay never accepts the same reference twice.
  2. The owner copies the short link and sends it on WhatsApp.
  3. When the customer pays, the webhook records the payment and the customer gets the "payment
     received" email.

  This brings online payment to the shop's existing WhatsApp orders **before the website even
  launches**.
- **A daily reconciliation** of Razorpay against our records, with an email to the owner about any
  difference (security plan 3.5; built 28 Nov 2026).

### Costs and testing

- **Fees** (Razorpay pricing page, May 2026):
  - about 2% per payment for domestic cards, netbanking and wallets;
  - UPI has no MDR, but a 2% platform fee applies;
  - 18% GST on the fee;
  - no setup or yearly fee.

  Money reaches your bank account 2 working days after a payment (T+2).
- **Testing** uses test keys (`rzp_test_…`), Razorpay's test cards and the UPI id `success@razorpay`, so
  nothing real is charged. The e2e tests use the same.

## 8. Background jobs

Background jobs run only in the admin app. The shop app wakes them with PostgreSQL `NOTIFY` when
something needs doing at once. They follow the email worker's pattern: rows are claimed with
`SKIP LOCKED`, so running more copies later stays safe. The jobs:
- sending customer emails (as today);
- processing stored webhooks from Razorpay and the courier;
- expiring unpaid online orders (every minute; built, with the order requests the shop app files);
- checking pending refunds;
- the daily Razorpay reconciliation;
- clearing old OTP codes, sessions and rate-limit rows (built: every hour);
- emailing the owner about new return requests, and issuing automatic invoices (built, every minute).

## 9. Build steps

Every step ships with unit, integration and e2e tests, plus its items from the security plan. The
security plan's three first items (its section 6) come before step 1.

1. **Shop rules settings and the COD fee line** (section 3; **built 28 Nov 2026**). Admin orders use them
   at once: free shipping from ₹3,000, and the ₹39 fee on WhatsApp COD orders. The website-only rules are
   stored and shown in Settings, ready for the website steps.
2. **Razorpay for admin orders:** payment links and refunds (**built 28 Nov 2026**; see
   [lifecycles.md](lifecycles.md#online-payments-razorpay) and
   [operations.md](operations.md#online-payments-razorpay)).
   - Useful at once for WhatsApp orders.
   - It builds the payment parts (adapter, webhook, records) before any website exists.
   - While one app serves both (before the shop launches), the webhook paths need a Cloudflare Access
     bypass; with two apps they reach the shop app, which needs none.
3. **Groundwork** (section 3; **built 28 Nov 2026**; see
   [operations.md](operations.md#running-the-shop-and-the-admin-as-two-apps)):
   - the two apps from one build (`APP_SURFACE`, `STORE_URL`), with door checks in the proxy, in
     `apiHandler` and in the Auth.js route, and each app accepting requests from its own origin only;
   - the `saree_store` database user, which so far may only store webhooks and count rate limits;
   - the `NOTIFY`/`LISTEN` wake-up for the admin app's email sender and webhook worker;
   - the courier webhook moved to `/api/webhooks/courier/{provider}`: stored on arrival, then handled by
     the admin app's worker, like Razorpay's;
   - the layout changes;
   - category slugs that stay the same on a rename.

   Moved to the steps that first need them: the public mappers and the catalog queries (step 4), and
   customer auth in `apiHandler` with the customer actor and customer idempotency scopes (step 5).
4. **Public catalog APIs** with caching, with the public mappers and the catalog queries of section 3
   (**built 28 Nov 2026**; see section 4 and [api.md](api.md#public-catalog-no-sign-in)).
5. **Customer sign-in** (Better Auth), profile and addresses, with customer auth in `apiHandler` and the
   customer actor (section 3; **built 28 Nov 2026**; see section 5,
   [api.md](api.md#customer-sign-in-and-account-website) and
   [operations.md](operations.md#customer-sign-in-website)).
6. **Checkout:** COD first, then Razorpay (`AWAITING_PAYMENT`, expiry, verify and webhook) (**built 28
   Nov 2026**; see section 6, [api.md](api.md#website-orders-checkout) and
   [operations.md](operations.md#website-checkout)).
7. **My orders:** list, details, invoice download, cancellation and return requests (**built 29 Nov 2026**,
   with automatic invoices and account deletion; see section 6 and
   [api.md](api.md#website-orders-checkout)).
8. **Storefront pages** (design and build; **built 30 Nov 2026**, see
   [operations.md](operations.md#the-website-shop-pages)):
   - the admin's maroon and warm neutrals, Cormorant Garamond for headings (self-hosted), phone first;
   - catalog pages rendered on the server from the catalog cache (search engines read them; every page
     is rendered per request for its CSP nonce): home, all sarees and categories with filters, sorting
     and search (`q` added to the public list), the product page with schema.org data, a sitemap and
     robots.txt per app;
   - the cart in the browser (variant ids and quantities only; prices from the cart quote), sign-in with
     Turnstile (`TURNSTILE_SITE_KEY`), checkout with Razorpay Checkout or COD, My orders (pay, cancel,
     invoice, return requests with photos shrunk in the browser), the account page;
   - help and policy pages written from the shop rules;
   - Razorpay and Turnstile allowed in the CSP of the shop's pages only.
9. **Launch checklist** (**done 30 Nov 2026** as far as it goes without the owner's accounts):
   - the security plan's checks: the ASVS level 2 review and the ZAP scan are done, with their fixes and
     accepted risks in [security-plan.md §7](security-plan.md#7-the-launch-review-30-nov-2026); an
     external penetration test if the budget allows;
   - the go-live steps for the owner in [launch.md](launch.md): Razorpay live keys (after trying every
     way of paying in test mode), the domain, Cloudflare, Cloudflare Tunnel and Cloudflare Access
     (checked by the admin app too), email, backups and monitoring;
   - the server set-up in [deploy/README.md](../deploy/README.md), with templates in `deploy/`.

## 10. Decisions (settled by the owner on 27 Nov 2026)

| # | Question | Decision |
| --- | --- | --- |
| 1 | Inside this app, or a separate one? | One codebase run as **two apps**, shop and admin (section 2). The owner asked for the most secure and scalable option. |
| 2 | Sign-in methods at launch | Google and an email code. A phone code by WhatsApp or SMS comes later. |
| 3 | Account required to order? | Yes |
| 4 | Cash on delivery | Allowed up to ₹10,000 with a verified phone, at most 2 open COD orders per customer, confirmed at once. **COD fee ₹39.** Until phone codes exist (28 Nov 2026): confirmed at once, and the owner calls the customer before packing. |
| 5 | How long an unpaid online order holds stock | 30 minutes |
| 6 | Cancellations and returns | Customers can cancel until the order is packed. Returns within **3 days** of delivery, after the owner approves. |
| 7 | Stock numbers on the website | No numbers: "Only a few left" at 3 or fewer |
| 8 | Delivery charge | The current flat charge, **free above ₹3,000** |
| 9 | Invoices | Automatic: online orders when paid, COD orders on delivery |
| 10 | Domain | Not chosen yet. The shop will use `www.` and the admin `admin.` of it. |

Every amount, count and time limit above, and the automatic-invoice switch, is a **shop rule**
(section 3). The owner can change them in Settings at any time, and the whole system follows.
