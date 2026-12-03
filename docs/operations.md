# Operations: setup, production, backups

## Local development

Prerequisites: Node.js ≥ 22.12 (24 recommended), pnpm (via `corepack enable pnpm`), PostgreSQL 15+
binaries on `PATH` (the project-local cluster uses them; any reachable PostgreSQL server works too).

```bash
pnpm install
pnpm db:local:init        # creates .local/postgres (port 5433), the four database users, DBs saree_dev/test/e2e; writes DB URLs to .env
cp .env.example .env      # only if you are NOT using db:local:init; then fill in DATABASE_URL etc.
# add AUTH_SECRET to .env:  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
# add ADMIN_TOTP_KEY too:    node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
pnpm db:deploy            # apply migrations (as the table owner) and the app user's rights
pnpm db:seed              # business settings + standard saree categories (idempotent)
pnpm admin:init           # create the single administrator (prompts; password is hidden)
pnpm demo:load            # optional: the 60-saree demo with its photos (for trying the shop, never the live one)
pnpm dev                  # http://localhost:3000: the shop; the admin is at /admin
```

With one app for both (development), `/` is the shop's home page and the admin lives under `/admin`
(sign in at `/login`). The admin app on its own opens its dashboard at `/`.

The local cluster does not start automatically after a reboot: run `pnpm db:local:start`
(`db:local:stop`, `db:local:status`). Its superuser password is in `.local/postgres/superuser.pass`.
It uses the same [database users](#database-users) as production; re-running `pnpm db:local:init` on
an older cluster (one user for everything) converts it, keeping the data and the app's password.

Quality gates: `pnpm lint`, `pnpm typecheck`, `pnpm test` (unit + PostgreSQL integration),
`pnpm test:e2e` (Playwright), `pnpm build` — or `pnpm verify` for all but e2e.

## Production setup

**Going live:** follow [launch.md](launch.md) (the owner's checklist, in order) and
[deploy/README.md](../deploy/README.md) (the server: two apps under their own users, Cloudflare Tunnel as
the only way in, so no reverse proxy or open web port is needed). The notes below explain each part, and
what to do with another set-up (a reverse proxy such as nginx instead of the tunnel).

1. **Database**: PostgreSQL 15+, never reachable from the internet (listen on localhost or a private
   network; a managed database gets an IP allow-list). Create the shop database and the
   [database users](#database-users) (`pnpm db:roles`). Enable TLS (`?sslmode=require` in the URLs)
   for any connection that is not local. Keep the server time zone at UTC (the app also pins the session
   to UTC).
2. **Environment**: set every variable from `.env.example` in the host's secret store. Required:
   `DATABASE_URL` (the app user, `saree_app`), `AUTH_SECRET` (48+ random bytes; the app refuses fewer than 43 characters or the
   `.env.example` placeholder), `APP_URL` and `AUTH_URL` (the same public https origin — the app will
   not start in production otherwise; plain http is accepted only for `localhost`), and
   `ADMIN_TOTP_KEY` (32 random bytes, see [Two-step sign-in](#two-step-sign-in)). A
   `DELHIVERY_WEBHOOK_SECRET` or `RAZORPAY_WEBHOOK_SECRET`, if set, must be at least 32 characters
   ([Online payments](#online-payments-razorpay)).
3. **Reverse proxy** (nginx, Caddy, …) in front of `next start`, which should listen on 127.0.0.1 only
   (`pnpm exec next start -H 127.0.0.1`):
   - forward `Host` and `X-Forwarded-Proto`, and append the client address to `X-Forwarded-For`
     (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`). The app takes the client
     IP from the entry `TRUSTED_PROXY_HOPS` places from the right (default 1 = one proxy); with a CDN
     or load balancer in front of the proxy, raise it to the number of proxies. Behind Cloudflare you
     may instead set `TRUST_CF_CONNECTING_IP=true` (only if the origin accepts traffic from Cloudflare
     alone). A wrong value lets attackers choose their own IP and dodge the login limits.
   - cap request bodies (`client_max_body_size 12m;` covers image uploads) and rate-limit `/login`,
     `/api/auth/` and `/api/webhooks/` (e.g. nginx `limit_req`). The app enforces its own body limits
     too.
4. **Images**: use `STORAGE_DRIVER=s3` with a bucket/CDN (`S3_PUBLIC_BASE_URL`) so uploads survive
   redeploys, or mount a persistent volume at `STORAGE_LOCAL_DIR` for single-server hosting.
   Shipping labels are stored under the `private/` prefix — do not make that prefix public.
5. **Build & migrate**:
   ```bash
   pnpm install --frozen-lockfile
   pnpm db:deploy          # prisma migrate deploy as the table owner, then the rights (never `migrate dev`
                           # in production); needs MIGRATION_DATABASE_URL, see Database users below
   pnpm build
   pnpm exec next start -H 127.0.0.1   # under your process manager (port 3000, loopback only)
   ```
6. **First run**: `pnpm db:seed` (optional categories) and `pnpm admin:init` (interactive, or with
   `ADMIN_EMAIL`/`ADMIN_NAME`/`ADMIN_PASSWORD` set for one run, then remove them).
7. **HTTPS** is required in production (Secure cookies, HSTS). Terminate TLS at the proxy/CDN.
8. **Health check**: `GET /api/health` → 200 `{ status: "ok", database: "ok" }` / 503.
9. **Logs** are JSON lines on stdout/stderr (no secrets or customer PII); ship them to your log store.
10. **Multiple instances**: login throttling uses PostgreSQL and works across instances; the general API
   rate limiter is per instance (in memory).
11. **Backups**: set up the [encrypted off-site backups](#off-site-backups) before the first real order.
12. **Online payments** (optional): Razorpay live keys and the live webhook, as in
    [Online payments](#online-payments-razorpay). Try a test link end to end first.
13. **The website** (when it launches): the same build runs as two apps, as in
    [Running the shop and the admin as two apps](#running-the-shop-and-the-admin-as-two-apps). Until then
    one app serves the admin and the webhooks (`APP_SURFACE` unset). Customer sign-in needs its own
    settings, as in [Customer sign-in](#customer-sign-in-website).

Forgotten admin password: run `pnpm admin:init --reset-password` on the server (revokes all sessions).

## Running the shop and the admin as two apps

One build, two apps (docs/storefront-plan.md §2). The shop app faces the whole internet; the admin app
only the owner. A bug in the shop app lands in a process with no admin pages, no admin secret and a
database user that can barely do anything.

| | Shop app | Admin app |
| --- | --- | --- |
| `APP_SURFACE` | `store` | `admin` |
| Address | `STORE_URL`, e.g. `https://www.<domain>` | `APP_URL` = `AUTH_URL`, e.g. `https://admin.<domain>` |
| Answers | the website, `/api/public/…` (the catalog), `/api/customer/…` (customer sign-in, profile, addresses and orders), `/api/webhooks/…` (Razorpay, the courier), `/api/health`, `/media` | `/admin`, `/login`, `/api/v1`, `/api/auth`, `/api/health`, `/media` |
| `DATABASE_URL` | `saree_store` (the `STORE_DATABASE_URL` that `pnpm db:roles` writes) | `saree_app` |
| Secrets | `BETTER_AUTH_SECRET`, `TURNSTILE_SECRET_KEY` and `GOOGLE_CLIENT_SECRET` ([customer sign-in](#customer-sign-in-website)), `RAZORPAY_KEY_ID` and `RAZORPAY_WEBHOOK_SECRET` (the key id for Checkout; never the key secret, which can refund money), `DELHIVERY_WEBHOOK_SECRET`. Also `SMTP_HOST` and `EMAIL_FROM` without the password: it only queues sign-in codes | everything else |
| Images (S3) | `S3_PUBLIC_BASE_URL` only: it shows images, never uploads | the bucket, its keys and `S3_PUBLIC_BASE_URL` |
| Background work | none | placing and cancelling website orders (the shop app's order requests), expiring unpaid ones, return request emails, automatic invoices, emails (sign-in codes too), webhooks, Razorpay checks, the daily reconciliation, the hourly clean-up of expired customer sessions and codes |
| Reached by | everyone, through Cloudflare | the owner only, through Cloudflare Access |

- **Each app answers 404 for the other's paths:** pages in the proxy (the router's prefetches too),
  APIs in `apiHandler` and the Auth.js route, however the path is spelt (`/%61dmin` is still `/admin`).
  Each app also accepts changes (POST, PATCH, DELETE) only from its own address.
- **The shop app refuses to start in production** with any admin secret in its environment
  (`AUTH_SECRET`, `ADMIN_TOTP_KEY`, `SMTP_PASSWORD`, `RAZORPAY_KEY_SECRET`, `DELHIVERY_API_TOKEN`,
  `MIGRATION_DATABASE_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`), without an https `STORE_URL`, or with the same address as
  `APP_URL`. Give the admin app `STORE_URL` too: Settings → Online payments shows the Razorpay webhook
  address from it. **The admin app refuses the shop's secrets** in the same way (`BETTER_AUTH_SECRET`,
  `GOOGLE_CLIENT_SECRET`, `TURNSTILE_SECRET_KEY`), so neither app can sign in the other's users.
- **Its database user is `saree_store`.** It may store webhooks (not even read them back), count rate
  limits, and read the public catalog column by column: no cost price, SKU, product code or stock count
  can be read at all. For customer sign-in it may also use the customer sign-in tables and the saved
  addresses, read and change a customer's name, phone and email (never the admin's notes), add audit
  entries as a customer (never as the admin) and queue sign-in code emails (no other kind of email):
  triggers in the database refuse anything else. For checkout it files order requests (only for the
  account's own customer and orders) and reads orders as the customer sees them, never their cost, SKUs,
  tax detail or internal notes; it cannot write an order, a payment or stock. Each website step adds just
  what it needs ([Database users](#database-users)).
  **In production the shop app does not start unless its database user is `saree_store`** (its log says
  why: given `saree_app` by mistake, say); elsewhere it logs the problem.
- **The catalog is cached in the shop app's memory**, keyed by a catalog version that the database
  bumps with every change to the catalog or the shop settings, so the admin's edits show on the website
  with the next request, and stock statuses are at most a minute old. Each copy of the shop app keeps
  its own cache; nothing needs setting up.
- **The admin app does the work at once.** The shop app never sends an email or handles a webhook: it
  saves the work (an outbox row, a webhook event) and wakes the admin app through PostgreSQL (`NOTIFY`
  on the channel `nam_fas_work`, delivered when the transaction commits). The admin app listens on a
  database connection of its own and reconnects by itself. Its timers pick up anything missed, for
  example while it restarts: webhooks every minute, emails every `EMAIL_RETRY_INTERVAL_SECONDS`.
- **Webhooks go to the shop's address:** `https://www.<domain>/api/webhooks/razorpay` and
  `https://www.<domain>/api/webhooks/courier/delhivery`. No Cloudflare Access bypass is needed. While one
  app still serves both behind Cloudflare Access, bypass the path `/api/webhooks/` instead.
- **Run only one admin app.** The shop app can run as many copies as traffic needs (everything they
  share is in PostgreSQL).

Trying the shop app's door on a computer (a production build; the admin's secrets from `.env` blanked,
as the shop app refuses them):

```bash
pnpm build
APP_SURFACE=store STORE_URL=http://localhost:3001 DATABASE_URL="<STORE_DATABASE_URL from .env>" \
  AUTH_SECRET= ADMIN_TOTP_KEY= SMTP_PASSWORD= RAZORPAY_KEY_SECRET= DELHIVERY_API_TOKEN= MIGRATION_DATABASE_URL= \
  pnpm exec next start -p 3001
# /admin and /api/v1/… answer 404, /api/health answers 200, webhooks are stored.
```

## Database users

The app does not connect as the user that owns the tables. Four users, each with only what it needs
(`scripts/db/roles.mjs`):

| User | Used by | Can |
| --- | --- | --- |
| `saree_owner` | `pnpm db:deploy`, `db:migrate`, `db:restore`, `db:grants` (`MIGRATION_DATABASE_URL`) | own the database and every table: change tables, migrate |
| `saree_app` | the running app, or the admin app once there are two (`DATABASE_URL`) | read, add, change and delete rows; nothing else |
| `saree_backup` | `pnpm db:backup` (`BACKUP_DATABASE_URL`) | read every table |
| `saree_store` | the shop app ([two apps](#running-the-shop-and-the-admin-as-two-apps); its `DATABASE_URL` is `STORE_DATABASE_URL`) | only what `STORE_TABLE_RIGHTS` and `STORE_COLUMN_READS` list: add webhook events, use the rate limits, read the public catalog's columns. No other table or column, and nothing a later migration adds, until a website step lists it |

What this protects: even someone who takes over the running app cannot change or drop tables, switch
off the triggers that keep the stock ledger, audit log, refunds and order history unchangeable, empty
tables with TRUNCATE, or read the migration history. The app user also has no right at all to change or
delete those history rows, or to delete orders, products, customers, payments and invoices: the rights
mirror the triggers, so either alone would stop it (a unit test keeps the two lists in step). Passwords
are stored as SCRAM-SHA-256 hashes, sent already hashed, so they never appear in the database's logs.
Every check runs in `tests/integration/database-users.test.ts`, and the whole test suite runs its code
as `saree_app`, which shows that the app needs no more than this.

**Setting up a server** (PostgreSQL on the same machine, run once as a user with a superuser login):

```bash
# Typed in, not on the command line: the admin password stays out of the shell history and process list.
read -rs DB_ADMIN_URL && export DB_ADMIN_URL   # paste postgresql://postgres:…@localhost:5432/saree
pnpm db:roles -- --env-file /srv/saree/.env     # creates the users, hands the database to saree_owner,
unset DB_ADMIN_URL                              # writes the four URLs (no password is printed)
```

It is safe to run again (passwords already in the env file are kept). Then:
- `STORE_DATABASE_URL` belongs to the shop app alone, as its `DATABASE_URL`. Remove it from the admin
  app's environment; while one app serves both, it is not used.
- **Keep `MIGRATION_DATABASE_URL` out of the running app's environment.** Move that line from the app's
  `.env` to a file only the deploy user can read (for example `/srv/saree/deploy.env`, mode 600) and
  load it just for migrations: `set -a; . /srv/saree/deploy.env; set +a; pnpm db:deploy`. A production
  server that finds it in its own environment logs a warning at startup.
- `BACKUP_DATABASE_URL` is only needed where the backup job runs.
- At startup the app logs an error if its database user owns the tables or is a superuser; in production
  the shop app does not start at all unless it runs as `saree_store`.
- After changing rights by hand, or restoring with other tools, run `pnpm db:grants` (as the owner).

**Managed databases without a superuser** (some providers): create the four users with the provider's
tools, make `saree_owner` the database's owner (`ALTER DATABASE … OWNER TO saree_owner`), run
`pnpm db:deploy` with `MIGRATION_DATABASE_URL` as `saree_owner`, and the rights follow
(`pnpm db:grants` runs as part of it). If the tables already exist under the provider's admin user,
transfer them first (`REASSIGN OWNED BY <admin> TO saree_owner` in the shop database, if the provider
allows it).

## Two-step sign-in

The owner turns it on in **Settings → Two-step sign-in**: password, then scan the QR code with an
authenticator app (Google Authenticator, Microsoft Authenticator, or any app that shows 6-digit sign-in
codes), enter its first code, and save the 10 recovery codes (copy or download; they are shown once).
From then on, signing in asks for the app's code after the password. Each recovery code works once
instead of an app code; **New recovery codes** in Settings replaces them all. Turning it on or off signs
out every other device.

**`ADMIN_TOTP_KEY`** encrypts the authenticator secret in the database (AES-256-GCM). Production refuses
to start without it; development derives one from `AUTH_SECRET` when it is empty.
- Generate it once: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
- Keep a copy in the same safe place as your database backups: a restored database needs the same
  key.
- Never change it while two-step sign-in is on. If it is changed or lost, app codes stop working, but
  recovery codes still work (they are only hashed): sign in with one, turn two-step sign-in off and on
  again in Settings, and scan the new QR code.

**Phone and every recovery code lost:** on the server, run `pnpm admin:init --disable-two-step`. It
turns two-step sign-in off and signs out every device; sign in with the password and turn it on again.

## Customer sign-in (website)

Customers sign in on the shop's website with Google or with a 6-digit code sent to their email
(storefront-plan.md §5). It is separate from the admin's sign-in in every way: its own secret, tables
and cookies. It stays off (its addresses answer 404) until `BETTER_AUTH_SECRET` is set, and the admin
app never serves it.

**Settings for the shop app:**
- `BETTER_AUTH_SECRET`: 32 random bytes or more, made once:
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Never reuse
  `AUTH_SECRET`. Changing it later signs every customer out; nothing else is lost.
- `TURNSTILE_SECRET_KEY` (required in production): Cloudflare's free bot check, run before a code is
  sent, before a Google sign-in starts and before every website order is placed. In the Cloudflare
  dashboard: **Turnstile → Add widget**, the shop's domain, mode "Managed". The secret key goes here and
  the site key in `TURNSTILE_SITE_KEY` (public: the website's pages show the check with it; the app
  refuses the secret without it). For a test server, Cloudflare publishes test keys that always pass.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (optional, both or neither): in the Google Cloud console's
  Google Auth Platform (once called "OAuth consent screen"), give the shop's name, logo and privacy
  policy link, then create an OAuth client of type **Web application** with the authorised redirect URI
  `https://www.<domain>/api/customer/auth/callback/google`. Google sign-in is free.
- `SMTP_HOST` and `EMAIL_FROM`, the same as the admin app's, **without `SMTP_PASSWORD`**: the shop app
  only queues each code in the outbox, and the admin app sends it within seconds. With email not set
  up, asking for a code answers "cannot be sent right now".

**How it behaves:**
- **Codes:** 6 digits, valid 5 minutes, 3 tries. At most one a minute and ten a day to one address,
  fifty a day from one network, and 60 an hour (300 a day) for the whole shop, so order emails always
  get through. The admin app's sender keeps its own count as well (20 a day to one address, 120 an hour,
  600 a day): anything beyond is held back and you get an alert, which would mean the shop app was
  tampered with. The answer is the same whether or not the address has an account. Codes
  are stored only as hashes; the code email is wiped from the outbox once sent (or given up); the
  Customer emails page lists it without the code, and it cannot be previewed or sent again. A code older
  than 5 minutes is not sent.
- **Sessions:** 7 days, renewed daily while used, but never more than 30 days after signing in (then
  the customer signs in again); "sign out everywhere" ends them all at once. The
  cookie (`__Secure-saree-customer.session_token` on https; without the `__Secure-` prefix on a local
  http address) is HttpOnly, SameSite=Lax, Secure on https, and belongs to the shop's address only.
- **A new email address** needs a code sent to the current address and another to the new one, so
  someone holding a stolen session cannot move the account to their own address.
- **Linking to your customers:** when a website account's email is verified and **exactly one** of your
  customers without an account has that email, the account is linked to that customer, and that
  person's earlier orders become theirs (the "My orders" page comes in storefront step 7). So type
  customers' emails carefully in the admin: a wrong address would hand that customer's orders to
  whoever owns it. With two customers on the same email, nothing is linked.
- **Otherwise** a new customer is created when the person first saves their name and phone number. The
  phone is a contact number, not checked by a code yet (phone codes need a paid SMS or WhatsApp service).
  You will see possible duplicates in the admin as usual.
- Customers' own changes (their details, addresses) appear in the audit log with the customer as the
  actor, never as the admin.
- **Clean-up:** every hour the admin app deletes expired sessions, expired codes and day-old rate-limit
  counters, and the Customer emails page forgets code emails after 30 days.
- **Only what the website uses is open:** Better Auth's other endpoints (passwords, password resets,
  linking more accounts, …) answer 404, and a code for checking an email address is sent only to a
  signed-in customer's own address.

**On a development computer:** with `BETTER_AUTH_SECRET` in `.env`, the one app serves sign-in at
`http://localhost:3000/api/customer/auth/…`. Codes are emailed through the `.env` mail settings, so use
Mailpit (see [Customer emails](#customer-emails)) unless you mean to send real email. Turnstile and
Google stay off while their keys are empty.

## The website (shop pages)

The shop's pages (storefront step 8) are served by the shop app (or by the one app for both):
- **Browsing:** the home page (your banners as an editorial spread, "Woven across India" with your
  collections, new in, the occasion guide from haldi to reception, the heirloom edit of your featured
  sarees, everyday sarees, a WhatsApp line), all sarees and each collection with a filter panel (colour,
  price, style, fabric, occasion, in stock; several values of one filter at once) and sorting, search
  (name, fabric, colour, style or collection; every word must match), and each saree's page (photos,
  colour choices, add to cart or buy now, a PIN code delivery check, the details, similar sarees).
- **The look** is the shop's own (ivory, ink and the shop's maroon; Newsreader and Hanken Grotesk): the colours
  are the `.store-root` block of `src/app/globals.css`, the buttons and links `src/components/store/ui.ts`.
- **Buying:** the cart is kept in the customer's browser (it works before signing in; prices and stock
  always come fresh from the shop). Checkout needs a sign-in (an emailed code, or Google), the
  customer's name and mobile number once, and an address; then online payment (Razorpay's window) or
  cash on delivery; every order passes the bot check.
- **After buying:** My orders (each order's steps, tracking, invoice download, paying an unpaid order,
  cancelling before packing, asking for a return with photos) and the account page (details,
  addresses, signing out everywhere, deleting the account).
- **Help pages:** delivery and cash on delivery, cancellations and returns, contact, privacy policy and
  terms of sale. The amounts, days and limits in them come from Settings → Shop rules, so they change
  when you change a rule.

**Before launch:**
- **Have the privacy policy and terms of sale read by someone qualified** (`/privacy`, `/terms`). They
  describe what the shop really does, in plain words, but they are not legal advice. The returns page
  also states the conditions for a return (unused, unwashed, with tags and blouse piece): change them in
  `src/app/(store)/returns/page.tsx` if yours differ.
- **Make the shop look like yours:** your logo (Settings → Business profile), a photo for each category, good
  photos and descriptions for each saree (at least two each: the second shows when a pointer rests on
  the card), the **featured** switch on your finest sarees (the premium edit), and 2 to 4 wide pictures
  in **Home page banners** (landscape, about 2400 × 1600 pixels, the subject in the right half: the
  title shows beside the photo, which is cropped to fit each screen). Without banners the home page starts with a short welcome (`src/app/(store)/page.tsx`).
- **The demo catalogue** (`pnpm demo:load`, 60 sarees with SKUs DEMO-…) is only for trying the website
  out: never load it on the live shop. `pnpm demo:remove` takes it off a test copy. Its photos are kept in
  the repository (`scripts/demo/photos`), so it works on any computer after the setup above; refresh them
  with `node scripts/demo/export-photos.mjs` after making new ones.
- Fill in the phone, WhatsApp number and email in Settings → Business profile: the footer, contact page and "ask us on
  WhatsApp" links use them.

**Search engines:** the catalog pages carry titles, descriptions and product details Google can read
(price, stock), `/sitemap.xml` lists every saree and category, and `robots.txt` keeps crawlers out of
the cart, checkout, sign-in and account pages (which are also marked "do not index"). Filtered and
sorted copies of a list point search engines at the plain list. The admin app's `robots.txt` keeps
every crawler out.

**Safety:** the shop's pages may load only two outside services: Razorpay's payment window and
Cloudflare's bot check (every other script needs the page's one-time key). The admin's pages allow
neither.

## Website checkout

Customers order on the website with cash on delivery or by paying online (storefront-plan.md §6). The
shop app never writes an order itself: it files the order for the admin app, which places it within
about a second (prices, stock and the order in one transaction). **So the admin app must be running for
the website to take orders**; while it restarts, customers are told to try again (nothing is ordered).

**What you see in the admin:**
- **Cash on delivery** orders arrive confirmed, with the "order confirmed" email sent, and marked
  **Call first** in the orders list. The website does not verify phone numbers yet, so call or WhatsApp
  the customer; when the order is genuine, press **Phone checked** on the order page. Until then the
  order cannot be packed, shipped or booked with a courier. Cancel an order that is not genuine.
- **Online payments:** an order waits as **Awaiting payment** while the customer pays (its stock held for
  the unpaid-hold time in Settings → Shop rules, 30 minutes by default). It is not in the orders list or
  the dashboard until paid (choose "Awaiting payment" in the list to see these). Paid: it becomes a
  normal confirmed order, with the "order confirmed" and "payment received" emails. Not paid in time:
  it is cancelled by itself, without an email, and the stock released (choose "Cancelled" to see it).
  A customer whose unpaid orders ran out three times within a day cannot place more online orders for
  a while (cash on delivery still works within its own limits), so nobody can keep sarees off sale.
- **A payment after the time ran out** (a payment window left open) is refunded to the customer
  automatically; you get an alert email, and the customer the refund email.

**My orders** (what customers can do afterwards):
- **Cancel** a website order before it is packed (or while unpaid). The stock goes back on sale, an
  online payment is refunded in full through Razorpay by itself, and you get an email. Money they paid
  you another way is yours to refund (the email says so), and so is cancelling an invoice already issued
  (online payments get theirs within a minute; the email names it). Packed orders: they contact you.
- **Ask for a return** of a delivered website order within the return window (Settings → Shop rules,
  3 days by default), with a reason and up to 4 photos. You get an email; the order shows **Return
  requested** in the list. On the order page, look at the photos, then **Accept return** (it is recorded
  under Returns: arrange the pickup, receive and inspect it, then refund) or **Decline** with a reason,
  which the customer gets by email.
- **Download the invoice.** With "invoices are issued automatically" on (Settings → Shop rules), a website
  order's invoice is issued within a minute of being paid online, or of a COD delivery, and emailed. If
  that fails (for example business details missing), you get an email and issue it from the order page.
- **Delete their account** (after signing in again, with no order or return request still open). Their
  personal details are removed and the customer record shows "Deleted customer"; their orders and
  invoices keep the details, as tax law requires. Your notes on that customer are cleared too, and the
  customer's page says when the account was deleted (notes you write afterwards stay).

**Set-up:** the Razorpay key id on both apps and the key secret on the admin app only (the shop app opens
Checkout with the key id; the admin app checks each payment's signature and reads the payment from
Razorpay before the order counts as paid), and tick `order.paid` in the Razorpay
webhook ([Online payments](#online-payments-razorpay)). Without the keys, the website offers cash on
delivery only. Cash on delivery follows Settings → Shop rules (on or off, the most an order may come to,
open COD orders per customer, the ₹39 fee). Production also needs Turnstile (customer sign-in), which
checks for a person before every order is placed.

## Customer emails

Order updates are emailed to customers who have an email address (see
[architecture.md](architecture.md#customer-emails)). They stay off until an SMTP account is set in the
environment; then restart the app and use **Customer emails → Send test email**.

- **Gmail (free, about 500 emails a day):** turn on 2-Step Verification for the shop's Google account and
  create an app password (Google Account → Security → 2-Step Verification → App passwords). Then
  `SMTP_HOST="smtp.gmail.com"`, `SMTP_PORT="465"`, `SMTP_USER` = the Gmail address,
  `SMTP_PASSWORD` = the app password, `EMAIL_FROM="Shop name <the Gmail address>"`.
- **Your own domain (better delivery, e.g. orders@yourshop.in):** Zoho ZeptoMail or any transactional
  provider. ZeptoMail: `SMTP_HOST="smtp.zeptomail.in"`, `SMTP_PORT="587"`, `SMTP_USER="emailapikey"`,
  `SMTP_PASSWORD` = the send-mail token, `EMAIL_FROM` = an address on the verified domain. Add the SPF,
  DKIM and DMARC DNS records the provider gives you, or emails land in spam.
- **Brevo, where outgoing SMTP is blocked** (Railway's Hobby plan blocks it; so do some other hosts):
  Brevo sends over HTTPS instead (free for 300 emails a day). Make a free Brevo account, add the sender
  address under **Senders** and confirm it, and make an API key (**SMTP & API → API keys**). The admin
  app gets `EMAIL_PROVIDER="brevo"`, `BREVO_API_KEY` and `EMAIL_FROM`; the shop app gets
  `EMAIL_PROVIDER="brevo"` and `EMAIL_FROM` only (it refuses the key: it only queues emails). Until
  your own domain is authenticated in Brevo, Brevo shows its own address as the sender and some emails
  may land in spam; once the domain's DNS records are added there, emails come from your address.
- **Replies** go to `EMAIL_REPLY_TO`, else the business email in Settings.
- **Always encrypted:** port 465 (`SMTP_SECURE`) encrypts from the start; on 587 the mail server must
  switch to encryption (STARTTLS) or nothing is sent, so the password and the sign-in codes never cross
  the internet in the clear. Only a mail relay on the same computer (`localhost`) may talk plainly.
- **Local development:** run [Mailpit](https://mailpit.axllent.org/) and set `SMTP_HOST="localhost"`,
  `SMTP_PORT="1025"`, `EMAIL_FROM="Test Shop <shop@example.test>"`; every email lands in Mailpit's web
  inbox instead of reaching real customers.

Emails are written to the `email_messages` table in the same transaction as the order change and sent
right after the response; failures are retried after 1, 5 and 30 minutes, then shown as **Failed** on
the Customer emails page with the reason and a **Send again** button. Several app instances can run at
once safely. If you outgrow Gmail's daily limit, switch the SMTP settings to a transactional provider; no
code changes are needed.

**Security alerts** use the same email setup and go to the admin's own email address (the one used to
sign in). They cover:
- a sign-in from a browser that has not signed in before;
- a password change, and a password reset on the server;
- two-step sign-in turned on or off, on the server too;
- a recovery code used, and new recovery codes made;
- the right password with a wrong two-step code;
- too many failed sign-ins.

They cannot be switched off. The last two are sent at most once an hour, however often they happen.
Each alert says when, from which browser and IP address, and what to do if it wasn't you; alerts never
contain links. They appear in the Customer emails log as "Security alert"; Settings → Two-step sign-in
shows where they go. Without email settings, none are sent.

The same alerts also cover online payments (see [Online payments](#online-payments-razorpay)): every
refund sent through Razorpay, and any Razorpay payment or refund that needs the owner.

## Online payments (Razorpay)

Razorpay payment links let WhatsApp and Instagram customers pay online by UPI, card or netbanking: the
owner makes a link on a prepaid order (**Payments → Create payment link**), sends it on WhatsApp, and the
payment is recorded on the order by itself, with the "payment received" email. Refunds go back through
Razorpay from the same Payments section. Settings → **Online payments** shows what is set up and what is
missing.
How it works inside: [lifecycles.md](lifecycles.md#online-payments-razorpay).

**1. Keys (start with test keys).** In the Razorpay Dashboard, switch to Test mode, open Account &
Settings → API keys and generate a key (Razorpay shows the secret once). Put both in `.env` and restart:

```bash
RAZORPAY_KEY_ID="rzp_test_…"
RAZORPAY_KEY_SECRET="…"
```

- Test mode moves no real money. Pay a test link with the UPI id `success@razorpay` (or
  `failure@razorpay` for a failed try), or a test card such as `4100 2800 0000 1007` with any future
  date, any CVV and any OTP of 4–10 digits. Razorpay allows only 30 payment links in test mode in all.
- Live keys (`rzp_live_…`) are refused everywhere except a production server, so a development or test
  copy can never take real money. The app warns in its log when production runs on test keys.
- With [two apps](#running-the-shop-and-the-admin-as-two-apps), the key secret goes to the **admin app
  only**: the shop app gets `RAZORPAY_KEY_ID` and `RAZORPAY_WEBHOOK_SECRET`, and refuses to start in
  production with the key secret (it can refund money and read every payment).

**2. Webhook (once the shop runs on its public address).** Razorpay tells the shop about payments and
refunds within seconds. Razorpay cannot reach `localhost` or tunnels such as ngrok, so on a development
computer use **Check payment** on the order (the shop also checks open links every 10 minutes).
1. Dashboard → Account & Settings → Webhooks → Add new webhook. URL: `https://<your shop address>/api/webhooks/razorpay`
   with [two apps](#running-the-shop-and-the-admin-as-two-apps), or the one app's address while there
   is one (Settings → Online payments shows it, with a copy button). In test mode Razorpay asks for an
   OTP: it is `754081`.
2. Secret: at least 32 random characters (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`).
3. Events: `order.paid` (the website's checkout), `payment_link.paid`, `payment_link.expired`,
   `payment_link.cancelled`, `refund.processed`, `refund.failed`.
4. Put the secret in `.env` as `RAZORPAY_WEBHOOK_SECRET="…"` and restart. Settings → Online payments
   then says the webhook is set up.
5. **While one app serves both behind Cloudflare Access**, add a bypass rule for the path
   `/api/webhooks/` (it covers the courier webhook too): Razorpay cannot sign in. The shop app of the
   two-app setup is public and needs none. Every webhook is still checked against its signature before
   anything else happens.
6. Optional, as an extra lock: let only Razorpay's addresses reach that path (Cloudflare or nginx). The
   list on 28 Nov 2026 (razorpay.com/docs/security/whitelists): `52.66.75.174`, `52.66.76.63`,
   `52.66.151.218`, `35.154.217.40`, `35.154.22.73`, `35.154.143.15`, `13.126.199.247`,
   `13.126.238.192`, `13.232.194.134`, `18.96.225.0/26`, `18.99.161.0/26`. Check it again before relying
   on it.

Live and test webhooks are set up separately (each mode has its own list and its own secret).

**3. Razorpay account safety.** Turn on two-step login for the Razorpay Dashboard, keep the owner as the
only admin there, and keep live keys only on the production server. To change a key or the webhook
secret, make the new one in the Dashboard, put it in `.env`, restart, then delete the old one. Razorpay
retries webhooks signed with the old secret for up to 24 hours; those fail after the change. Use the
Dashboard's **Replay** for any it lists as failed (replays are signed with the current secret), or press
**Check payment** on the orders concerned.

**How payments and refunds behave:**
- A link is for the order's whole balance due, valid for 7 days, and can be paid once. While it is
  open, the order's total and payment mode cannot change, the order cannot be cancelled and no payment
  can be recorded by hand (the order page says why; cancelling the order from its menu cancels the link
  first). Cancel the link, change the order, then make a new link.
- A payment is recorded only after Razorpay's own API confirms it (amount, currency, captured), never
  on the webhook's word alone, and only once however many webhooks arrive.
- **Refund through Razorpay** asks for the two-step code (or the password while two-step sign-in is
  off), and the owner gets an email about every one. It is a normal-speed refund: free, but Razorpay
  keeps its fee on the original payment; the money comes out of the Razorpay balance and reaches the
  customer in about 5–7 working days. Razorpay cannot refund payments older than 6 months: return that
  money another way and record the refund. A refund cannot be undone.
- Refunds made in the Razorpay Dashboard are recorded on the order by the webhook.
- **The owner is emailed** when a payment arrives for a cancelled order (refund it), a payment could
  not be recorded because it is more than the order owes (refund it in the Dashboard), a refund failed,
  or a webhook could not be handled even after a day of retries.
- **Daily check.** Every night from 2 am (the shop's time zone), the app compares yesterday's Razorpay
  payments and refunds with its own records. It first records anything a lost webhook would have
  recorded, then lists what still differs: a payment or refund one side has and the other hasn't, a
  different amount, or a refund through Razorpay still waiting after a day. The owner gets one email a day
  when something differs, and another if the check could not reach Razorpay for about 8 hours (it
  retries every 30 minutes). Settings → Online payments shows every day's result and **Check yesterday
  now**; any of the last 60 days can be checked again through the API. A payment that Razorpay took
  outside the shop's links (another Razorpay product) shows as a difference too.

**Costs (Razorpay's pricing page, May 2026):** about 2% per payment plus 18% GST on that fee (UPI: no
MDR, but a 2% platform fee), no setup or yearly fee; payment links cost nothing extra; normal refunds
are free. Money reaches the bank account about 2 working days after a payment.

## Backups

What to back up: the **PostgreSQL database** (all business data) and the **image storage**
(local directory or S3 bucket — enable bucket versioning). Backups run as the read-only `saree_backup`
user (`BACKUP_DATABASE_URL`) and restores as the owner, which then re-applies the app user's rights.
`.env` secrets belong in your secret store. Keep a copy of `ADMIN_TOTP_KEY` next to the backup private
key, because two-step sign-in's app codes need it after a restore.

### Off-site backups

How the database backups are protected (security plan 3.3):
- **Encrypted while they are written**, with your backup *public* key (the open-source
  [age](https://age-encryption.org) format, post-quantum keys). No unencrypted copy touches the server's
  disk. Only the *private* key opens a backup, and it never goes on the server. So a stolen server,
  bucket key or backup file is still unreadable.
- **Copied off the server every night** to a bucket where copies can't be deleted or replaced before
  their time is up: Cloudflare R2's bucket lock rules, or object lock on other providers.
- **Kept for a year:** every backup for 30 days, and the first backup of each month for 365 days. The
  bucket's own rules remove old copies. The server never deletes anything in the bucket, and never
  lists or reads from it.
- **Watched:** a free health check service emails you when a backup fails, and also when none arrives.
- **Tested:** once a month you restore one on your own computer with a single command.

Setting it up takes about half an hour, in five steps.

#### 1. Make the backup key pair (on your computer, once)

```powershell
pnpm db:backup:key
```

This writes `.local/backup-private-key.txt` and `.local/backup-public-key.txt` (`--out <folder>` writes
them elsewhere). It never prints the private key, and it never replaces existing key files.
- **Private key** (one line starting with `AGE-SECRET-KEY-PQ-1`): save it in your password manager,
  and keep a printed copy with your important papers. **Without it nobody can open the backups, not
  even the developer.** Then delete the file.
- **Public key** (a long line starting with `age1pq1`): it goes on the server in step 3. It can lock
  backups but can't open them.

Never put the private key on the server: `pnpm db:backup` refuses to run if it finds one in
`BACKUP_PUBLIC_KEY`.

#### 2. Make the bucket

**Cloudflare R2** (recommended, since the shop will use Cloudflare anyway; free for the first 10 GB a
month, and downloads are free):
1. Cloudflare dashboard → **R2 object storage** → create a bucket, for example `saree-backups`.
2. In the bucket: **Settings** → **Bucket lock rules** → **Add rule**. Add one rule with prefix
   `daily/` and a retention period of 30 days, and one with prefix `monthly/` and 365 days. Then
   **Save changes**. Until a copy's time is up, nobody using a bucket key can delete or replace it.
3. **Settings** → **Object Lifecycle Rules** → **Add rule**. Add one rule that deletes objects with
   prefix `daily/` after 31 days, and one that deletes objects with prefix `monthly/` after 366 days.
4. **R2 object storage** → **Account Details** → **Manage** (next to API Tokens) → **Create Account
   API token**. Give it the permission **Object Read & Write**, for the `saree-backups` bucket only.
   Copy the **Access Key ID** and **Secret Access Key** (the secret is shown once), and the endpoint
   `https://<account id>.r2.cloudflarestorage.com`. R2 has no write-only key; the lock rules are what
   stop this key from deleting backups.

**Backblaze B2** (also works; free for the first 10 GB):
- Turn **Object Lock** on for the bucket, with a default retention of 30 days.
- Add custom lifecycle rules: `daily/` files hidden after 30 days and `monthly/` after 365 days, each
  deleted 1 day after hiding.
- Make an application key for this bucket only, with **Write Only** access. Use the endpoint shown on
  the Buckets page (`https://s3.<region>.backblazeb2.com`); the region is worked out from it.
- Optional: to lock monthly copies for a full year as well, give the key the `writeFileRetentions`
  capability (keys made in the web page don't get it; use the B2 command-line tool) and set
  `BACKUP_S3_OBJECT_LOCK="compliance"`.

Whichever you choose, turn on two-step sign-in for that account: whoever has your login can change the
bucket's rules.

#### 3. The backup job on the server

Put the job's settings in their own file, `/etc/saree/backup.env`, readable by root only
(`sudo install -m 600 /dev/null /etc/saree/backup.env`: systemd reads it for the job), and never give
it to a running app:

```bash
BACKUP_DATABASE_URL="postgresql://saree_backup:…@localhost:5432/saree"   # written by pnpm db:roles
BACKUP_PUBLIC_KEY="age1pq1…"                                             # the public key file's contents
BACKUP_S3_ENDPOINT="https://<account id>.r2.cloudflarestorage.com"
BACKUP_S3_BUCKET="saree-backups"
BACKUP_S3_ACCESS_KEY_ID="…"
BACKUP_S3_SECRET_ACCESS_KEY="…"
BACKUP_HEALTHCHECK_URL="https://hc-ping.com/…"                           # step 4
```

The server needs `pg_dump` of the same or a newer major version than PostgreSQL itself (on Ubuntu, the
`postgresql-client-<version>` package). Try one run by hand:

```bash
sudo sh -c 'cd /srv/saree/app && set -a && . /etc/saree/backup.env && set +a && \
  runuser -u saree -- node scripts/db/backup.mjs --out /srv/saree/backups'
# Encrypted backup written: /srv/saree/backups/backup-saree-2026-12-01T21-00-00.dump.age (…)
# Copied off-site: daily/backup-saree-2026-12-01T21-00-00.dump.age
# Copied off-site: monthly/backup-saree-2026-12-01T21-00-00.dump.age (this month's long-term copy)
```

Then run it every night with a systemd timer (21:00 UTC is 02:30 in India):

```ini
# /etc/systemd/system/saree-backup.service
[Unit]
Description=Saree shop: encrypted database backup, copied off-site
Wants=network-online.target
After=network-online.target postgresql.service

[Service]
Type=oneshot
User=saree
WorkingDirectory=/srv/saree/app
EnvironmentFile=/etc/saree/backup.env
# The path that `command -v node` prints:
ExecStart=/usr/bin/node scripts/db/backup.mjs --out /srv/saree/backups
Nice=10
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

# /etc/systemd/system/saree-backup.timer
[Unit]
Description=Nightly saree shop backup

[Timer]
OnCalendar=*-*-* 21:00:00 UTC
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now saree-backup.timer
systemctl list-timers saree-backup.timer        # when it runs next
journalctl -u saree-backup -n 30                # what the last runs said
```

**On Railway** (no server of your own): a cron service runs the same script every night.
- A service from the repository with its **Dockerfile path** set to `deploy/railway/backup.Dockerfile`
  (PostgreSQL 18's `pg_dump` and Node.js; the other services keep Railway's own builder), the **cron
  schedule** `30 21 * * *` (21:30 UTC, 03:00 in India), restart policy **Never**, and a small **volume**
  at `/data` (it remembers the month of the last monthly copy; `BACKUP_KEEP_LOCAL=0` keeps no dumps on
  it).
- Its variables are the ones above, with `BACKUP_DATABASE_URL` on the private network
  (`postgres-<name>.railway.internal:5432`), `BACKUP_S3_REGION=auto` and `BACKUP_KEEP_LOCAL=0`. Only
  this service holds them: never the admin or shop app.
- Watch patterns `scripts/db/**`, `deploy/railway/**`, `package.json` and `pnpm-lock.yaml`, so other
  changes don't rebuild it. A run that fails shows as failed in Railway, and the health check emails you.

Without systemd, a cron line does the same:
`0 21 * * * cd /srv/saree/app && node --env-file=/etc/saree/backup.env scripts/db/backup.mjs --out /srv/saree/backups >> /var/log/saree-backup.log 2>&1`
in root's crontab (cron uses the server's time zone; the systemd timer is better: the job then runs as
`saree`).

**What each run does:**
1. `pg_dump` as `saree_backup`, encrypted as it streams, into
   `backups/backup-<db>-<UTC time>.dump.age`.
2. Uploads it to `daily/`. The first successful backup of each month (UTC) goes to `monthly/` as well.
   Each upload carries the file's SHA-256 and MD5, so the bucket refuses a copy damaged on the way.
3. Keeps the newest 7 encrypted copies on the server (`BACKUP_KEEP_LOCAL`).
4. Pings the health check.

If an upload fails, it is tried again after 10 s and 60 s. A run that still fails exits with an error,
keeps its encrypted copy on the server and pings `…/fail`. The bucket settings are optional:
`BACKUP_S3_REGION` (worked out from the endpoint), `BACKUP_S3_PREFIX` (a folder in the bucket; the lock
and lifecycle prefixes then start with it) and `BACKUP_S3_OBJECT_LOCK` (see B2 above; leave it empty on
R2). A bucket without a public key is refused: backups only ever leave the server encrypted.

#### 4. Get told when backups stop

Create a free account at [healthchecks.io](https://healthchecks.io) (open source; the free plan has 20
checks). Add a check that expects a ping every day, with 2 hours' grace, and put its ping address in
`BACKUP_HEALTHCHECK_URL`. It emails you when a backup reports a failure (the reason is in the check's
events), and also when no backup reports at all, for example when the server is down or the timer is
broken. A mistyped address still looks fine to the job, so make sure the check shows "up" after the
first backup.

#### 5. Every month: test a restore (on your computer)

1. Download the newest file from the bucket's `daily/` folder (R2: the bucket → **Objects** →
   `daily/` → the newest file → **Download**).
2. Start your local database (`pnpm db:local:start`), then:
   ```powershell
   pnpm db:backup:check -- C:\Users\<you>\Downloads\backup-saree-2026-12-01T21-00-00.dump.age
   ```
   Paste the private key when asked (it isn't shown), or pass `--key-file <file>`. The check restores
   the backup into a separate database (`<your database>_restore_check`), shows what is in it, then
   removes that database again. Your other databases are not touched:
   ```text
   Checking backup-saree-2026-12-01T21-00-00.dump.age (made 2026-12-01 21:00 UTC)
     Opened with the private key; every part passed the integrity check.
     Restored into the check database saree_dev_restore_check.
     It holds 1,204 orders, 873 customers, 152 products, 1,100 invoices.
     Newest order: 2026-12-01 18:42 UTC.
     Database version: 20261127200100_security_alerts_without_order.
     The check database was removed again.
   The check passed: this backup restores.
   ```
3. If the numbers look right, delete the downloaded file. Restored customer data sits on your computer
   for those few minutes, so keep its disk encrypted (BitLocker or FileVault).

### Backups by hand, and on a development computer

```bash
pnpm db:backup                       # with BACKUP_PUBLIC_KEY: backups/…dump.age; without: refused
pnpm db:backup -- --plain            # no key on purpose (a development computer): a plain …dump
pnpm db:backup -- --out /mnt/backups # another folder
pnpm db:backup -- --no-upload        # encrypted, but not copied to the bucket this time
```

Without a public key, `pnpm db:backup` refuses to run, so a server whose key went missing never writes
unencrypted dumps quietly. `--plain` writes a plain `backups/backup-<db>-<UTC time>.dump` that only you
can read: fine for a development computer, never for production. Backup files and their folder are
created readable by the owner only. A backup never replaces an existing file. `sslmode` and
`sslrootcert` in the database URL are passed on to `pg_dump` and `pg_restore`. Managed PostgreSQL
providers' automated backups and point-in-time recovery are a good addition.

### Restore

```bash
# On the server (or a new one, after `pnpm db:roles`). Stop the app first.
pnpm db:restore -- /path/to/saree-…dump.age --yes   # asks for the private key (paste it; not shown)
pnpm db:restore -- /path/to/saree-…dump --yes       # a plain backup
pnpm db:deploy                                      # apply migrations newer than the backup, if any
# Into another database: --target-url postgresql://saree_owner:…@host:5432/<database>
```

The restore needs `--yes`, and it stops before touching the database if the key is wrong or the file is
damaged. An encrypted backup is first decrypted into a private temporary folder, and every part is
checked. Only a file that passes goes to `pg_restore`, and that plain copy is deleted as soon as the
restore ends. `--key-file <file>` (or `BACKUP_PRIVATE_KEY_FILE`) reads the private key from a file
instead of asking. After restoring, the command shows what the database holds, like the monthly check.

`--clean --if-exists --single-transaction` replaces the existing objects atomically: if anything
fails, the target database is left unchanged. The dump includes CHECK constraints and immutability
triggers, so integrity rules are restored too. The restore runs as the table owner
(`MIGRATION_DATABASE_URL`) and then re-applies the app and backup users' rights (`pnpm db:grants`).
After a restore on a new server, use the same `ADMIN_TOTP_KEY` as before, or two-step sign-in's app
codes stop working (recovery codes still work).

**Without this project:** the standard `age` tool (version 1.3 or newer) opens a backup too:
`age -d -i backup-private-key.txt saree-…dump.age > saree.dump`. The result is a normal `pg_restore`
file.

### Verification (performed during development)

- A backup of the development database was restored into a scratch database and checked: the row
  counts matched, and every integrity trigger was there.
- `tests/integration/offsite-backup.test.ts` runs the real scripts against the test database, with a
  stand-in bucket on the same computer:
  - an encrypted backup is copied to `daily/` and `monthly/`;
  - the copy in the bucket opens with the private key;
  - the monthly check restores it and then removes its database;
  - `pnpm db:restore` restores it and re-applies the app user's limits;
  - a refused upload, a missing public key and a private key on the server are all reported, and the
    health check is told.
- `tests/unit/offsite-backup.test.ts` checks that each upload is signed correctly and carries the
  file's SHA-256 and MD5, and that failed uploads are tried again.
- Not yet tried against a real R2 or B2 bucket. The uploads follow each provider's documented S3 API,
  and the first run by hand in step 3 is that test.
