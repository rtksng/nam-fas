# Security plan: admin, backend, database, APIs and payments

Status on 30 Nov 2026: **the launch review is done** ([section 7](#7-the-launch-review-30-nov-2026)): what
it found is fixed or written down as an accepted risk, and [launch.md](launch.md) is the go-live
checklist. Section 2 lists what was built first; items marked DONE in section 3 followed. Priorities:
- **P1:** before the customer website or online payments go live;
- **P2:** within the first month after launch;
- **P3:** as the shop grows.

The customer website and Razorpay are planned in [storefront-plan.md](storefront-plan.md). Each of its
build steps includes the security items listed here.

## 1. The goal, honestly

No system can be made impossible to break into. What this plan does is make sure that **one mistake or one
stolen password is never enough**: every layer assumes the layer in front of it can fail (defence in
depth). It targets the ways small online shops actually get hurt, roughly in order of likelihood:

| # | What could happen | How it usually happens | Main defences |
| --- | --- | --- | --- |
| 1 | Someone takes over the admin | Phishing, a reused password, a stolen laptop or session | 3.1 |
| 2 | Secrets leak | `.env` in git, backups, logs or screenshots | 3.2, 5 |
| 3 | Known bugs are exploited | Unpatched Next.js, React, Node.js, PostgreSQL or server | 3.2, 3.4 |
| 4 | Customer data leaks through an API bug | Changing an order id in a request; extra fields in a response | 3.2 |
| 5 | Payment fraud | Faked "payment successful", changed amounts, replayed webhooks | 3.5 |
| 6 | Bots and abuse | OTP/SMS pumping, password guessing, fake COD orders, stock held by unpaid orders | 3.2, 3.6 |
| 7 | Server or database broken into | An open database port, weak SSH, misconfiguration | 3.3, 3.4 |
| 8 | Data lost | Ransomware, mistakes, a failed disk | 3.3 |

## 2. Already in place

From the build and the security review of 27 Nov 2026:

- **Admin sign-in**
  - Argon2id password hashes, and the check takes the same time whether or not the account exists
    (`src/modules/auth/password.ts`).
  - Attempts are counted *before* the password check and stored in PostgreSQL, so the limits hold across
    servers: 5 per IP, plus 10 per known device or 20 for other browsers, per 15 minutes.
  - A signed "known device" cookie stops strangers from locking the owner out
    (`src/lib/auth/login-device.ts`).
  - The session cookie is encrypted, HttpOnly, Secure and SameSite=Lax. It is checked against the
    database on every request, so it can be revoked. It ends after 12 hours without activity
    (`SESSION_MAX_AGE_HOURS`) and 12 hours after signing in at most, however active (since 30 Nov 2026,
    the owner's choice: sign in once each working day).
  - A forgotten password can only be reset on the server (`pnpm admin:init --reset-password`), which
    signs out every session.
  - **Two-step sign-in** (built 27 Nov 2026, the owner turns it on in Settings): a 6-digit code from an
    authenticator app (TOTP, RFC 6238) after the password, or one of 10 one-time recovery codes.
    - The authenticator secret is encrypted with `ADMIN_TOTP_KEY` (AES-256-GCM, required in
      production); recovery codes and sign-in step tokens are stored only as SHA-256 hashes.
    - The sign-in page checks the password and the code itself; Auth.js accepts only the single-use
      ticket it gets afterwards, so its endpoint cannot be used to skip the code.
    - No code is accepted twice, even from two requests at once. Wrong codes: 5 per sign-in, and 5 per
      15 minutes / 20 per day per known device or for all other browsers together, counted only after
      the right password.
    - Turning it on or off signs out every other device. Lost phone and recovery codes:
      `pnpm admin:init --disable-two-step` on the server.
  - **Security alert emails** (built 27 Nov 2026) to the admin's own address. They cover sign-ins from a
    new browser, password and two-step changes (also those made on the server), used and new recovery
    codes, the right password with a wrong code, and the sign-in limit being reached. The last two are
    sent at most once an hour, and alerts cannot be switched off.
- **Every request**
  - Gets a request id.
  - Writes are refused unless they come from the app's own origin, which blocks cross-site request
    forgery.
  - The body size is limited while it is read.
  - Input is validated with Zod.
  - Critical writes need an idempotency key.
  - Errors never contain stack traces, SQL or secrets.
  - API responses are `no-store` unless a route says otherwise.
  - Responses carry a per-request CSP nonce and security headers: HSTS, frame blocking, nosniff, and
    referrer and permissions policies (`src/proxy.ts`, `next.config.ts`).
  - The client IP for limits is taken safely from the proxy chain (`TRUSTED_PROXY_HOPS`).
- **Startup checks:** in production the app refuses to start with:
  - http addresses, or app and auth addresses on different origins;
  - a weak or placeholder `AUTH_SECRET`;
  - a missing or malformed `ADMIN_TOTP_KEY`;
  - short webhook secrets.
- **Database**
  - Every query is parameterised (Prisma).
  - The database itself refuses to change or delete stock movements, order status history, shipment
    events, refunds and the audit log.
  - It refuses to delete orders, products, customers, payments and invoices (triggers in
    `prisma/migrations/20261126071750_integrity_constraints`).
  - **Separate database users** (built 27 Nov 2026): the app connects as `saree_app`, which owns
    nothing. It cannot change tables, switch the triggers off, TRUNCATE or read the migration history,
    and it has no right to change or delete the history rows above. Migrations run as `saree_owner`,
    backups as the read-only `saree_backup`. Passwords are SCRAM-SHA-256 hashes. The app warns at
    startup if its user could switch the protections off (`docs/operations.md#database-users`).
- **Files:** uploads are re-encoded to WebP. Shipping labels live under a private prefix that `/media`
  never serves, and paths that leave the storage folder are refused.
- **Audit and logs:** every admin change goes to an append-only audit log. Logs are JSON lines without
  request bodies, secrets or customer personal data.
- **Courier webhook:** its secret is checked before the body or the database is touched.
- **Backups:** encrypted with the owner's public key as they are written, copied every night to a bucket
  that cannot be emptied from the server, and watched by a health check. Restore-tested with one
  command. Unencrypted development dumps are readable by the owner only.
- **Supply chain:** pnpm 10 runs install scripts only for six allow-listed packages
  (`pnpm-workspace.yaml`).
- **Tests:** `tests/e2e/security.spec.ts` runs on every check and covers sessions, cross-origin writes,
  headers, private files and the health endpoint.

## 3. Plan by layer

### 3.1 Admin panel

- **P1 · Two-step sign-in (authenticator app codes) with 10 one-time recovery codes: DONE (27 Nov
  2026)**, see section 2. A stolen password alone is no longer enough once the owner turns it on in
  Settings.
  - TOTP (RFC 6238), so it works with Google or Microsoft Authenticator. No SMS, so it's free.
  - Built on Node's own crypto (no extra library), checked against the RFC test values; the QR code is
    drawn locally with `uqr` (MIT, no dependencies), so the secret never goes to a QR service.
  - The secret is stored encrypted with `ADMIN_TOTP_KEY`; code attempts are throttled like password
    attempts.
  - The owner gets an email when two-step sign-in is turned on or off, or a recovery code is used (see the
    alerts item below, done).
- **P1 · The admin gets its own address (`admin.<domain>`), behind Cloudflare Access.** Cloudflare Access
  is free under 50 users.
  - Nobody even sees the login page without first passing Cloudflare's check (a one-time code to the
    owner's email, or Google sign-in).
  - The public website refuses every admin path (`/admin`, `/login`, `/api/v1`, `/api/auth`).
  - The admin runs as its own app (storefront plan, section 2). It holds the admin secrets, which the
    public website never has.
  - **Built 28 Nov 2026 (the app side):** `APP_SURFACE=store|admin` gives each app its own door (pages in
    the proxy, APIs in `apiHandler` and the Auth.js route; however a path is spelt), each app accepts
    changes from its own address only, the shop app refuses to start in production with any admin
    secret, and it connects as `saree_store`, which may only store webhooks and use the rate limits.
    The webhooks moved to the shop app (`/api/webhooks/…`), which wakes the admin app's workers through
    PostgreSQL. Left for the deployment: the two addresses, Cloudflare and Cloudflare Access.
- **P1 · Email alerts to the owner: DONE (27 Nov 2026)**, see section 2. They cover:
  - every sign-in from a new device;
  - password and two-step changes;
  - bursts of failed sign-ins.

  These reuse the email outbox, so you find out within minutes. They need the SMTP settings; without
  them nothing is sent, and Settings says so.
- **P2 · A two-step code before dangerous actions:**
  - Razorpay refunds (**done, 28 Nov 2026**: the code, or the password while two-step sign-in is off);
  - changing payment, bank or email settings;
  - exporting customer lists.

  Then a hijacked open session cannot move money.
- **P2 · A "Sign out all devices" button and a list of active sessions.** Sessions can already be
  revoked, and they end after 12 idle hours, and 12 hours after signing in at most.
- **P3 · Staff accounts with limited permissions** when someone else helps run the shop. Never share
  the owner's login.
- **P3 · Passkeys (fingerprint or face unlock) for the admin.** They resist phishing; built with
  SimpleWebAuthn, which is open source.

### 3.2 Backend and APIs

- **P1 · Four separate doors with separate rules:**

  | Door | Who can use it | What it gets |
  | --- | --- | --- |
  | `/api/v1` | The admin session, on the admin address only | Everything it has today |
  | `/api/public` | Anyone | Read-only, never personal data |
  | `/api/customer` | A signed-in customer | Only that customer's own data |
  | `/api/webhooks` | Razorpay and the courier | Nothing without a valid signature or secret |

  A door used on the wrong address is refused: by the proxy for pages, and by the API wrapper
  (`apiHandler`) for APIs, because the proxy skips `/api`.
- **P1 · "Own data only" is enforced in one place.**
  - Customer endpoints take the customer from the session, never from an id in the URL or body.
  - Every lookup includes that customer.
  - A foreign id gets 404, so it does not even reveal that the record exists.
  - Automated tests try to read and change another customer's orders, addresses and invoices.

  **Built for the profile and addresses (28 Nov 2026):** `apiHandler`'s customer mode and
  `src/modules/customer-accounts`; the integration tests change and delete another customer's address
  and get 404. **And for website orders:** reading, paying and verifying another customer's order is a
  404; the database refuses an order request whose account is not linked to its customer, or that is
  about another customer's order.
- **P2 · Row-level security for the shop app's reads.** The shop app's database user can read the
  columns it needs of *every* customer's orders and contacts; only the app's code limits it to the
  signed-in customer. PostgreSQL row-level security (a policy on the customer id, set per request)
  would hold even if that code had a bug. Not built yet.
- **P1 · Response allow-lists.** Each public and customer response is built by a mapper that names
  every allowed field. Tests fail if any of these appear:
  - cost prices or stock details;
  - internal notes;
  - other customers' data;
  - settings.

  **Built for the public catalog (28 Nov 2026):** `src/modules/catalog/catalog.mappers.ts`, checked by
  unit, integration and e2e tests. Below the mappers, the shop app's database user can read only the
  catalog's listed columns (`STORE_COLUMN_READS`), so a cost price or a stock count cannot even be
  selected by mistake.
- **P1 · Shared rate limits.** A PostgreSQL limiter already exists (`consumeDbRateLimit` in
  `src/lib/rate-limit.ts`, used by login, password change and webhooks).
  - Every public and customer endpoint uses it, so limits hold across servers and restarts.
  - Limits apply per IP, per customer and per phone number.
  - OTP, sign-in, checkout and COD get strict limits.
  - **Built for the public catalog (28 Nov 2026):** the delivery check (30 a minute) and the cart quote
    (60 a minute) use it. The cached catalog reads keep the per-copy memory limiter: a database write for
    every page view would cost more than the read it protects.
- **P1 · Customer-entered text is untrusted everywhere.** Names, addresses, notes and return reasons
  from the website appear in the admin, in emails, PDFs and labels.
  - React's escaping stays in place: never `dangerouslySetInnerHTML` for such text.
  - Emails already escape everything.
  - The API enforces length and character limits.
- **P1 · Caching never mixes customers.** Only `/api/public` responses are cached, and none of them
  depends on who is asking. `/api/customer` and the admin are always `no-store`.
- **P1 · Redirects stay on our site.** After sign-in, a return address must be a relative path on the
  shop's own address. The admin already ignores external callback URLs, and e2e tests check it.
- **P1 · Idempotency keys scoped per customer: DONE (28 Nov 2026).** Customer endpoints include the
  customer in the key's scope (`…:customer:<account>`), so one customer can never replay another
  customer's stored response. Rate limits are counted per customer the same way.
- **P1 · A bot check:** Cloudflare Turnstile (free, no puzzles for most people) before:
  - sending an OTP (**done, 28 Nov 2026**: every code request, and the start of a Google sign-in);
  - creating an account (**done**: an account needs a code or Google, which both need the check);
  - placing a COD order (**done, 28 Nov 2026**: the shop app asks Cloudflare before filing it).

  Production refuses to start without `TURNSTILE_SECRET_KEY` while customers can sign in.
- **P1 · Razorpay exceptions to the CSP** (**done, 30 Nov 2026**, on every shop page rather than checkout
  only: a page keeps the policy it was opened with, and the shop moves between pages without reloading,
  so a checkout reached from the home page has the home page's policy). Only Razorpay's addresses (its
  payment window, its calls and images) and Cloudflare's bot check are added; scripts still need the
  page's nonce. The admin's pages keep the strict policy.
- **P1 · Secrets** live only in the server's `.env` (readable by the app's user only) or a secret
  store.
  - Never in git, logs, error messages or the browser. The Razorpay key id is the only key the browser
    sees.
  - Test and live keys are separate.
  - Changing them follows the steps in section 5.
- **P1 · An update routine.**
  - Apply Next.js, React, Node.js and PostgreSQL security releases within 48 hours.
  - Run `pnpm audit` before every deploy.
  - Keep the install-script allow-list.
- **P2 · Customer uploads** (photos for return requests): **done (29 Nov 2026).**
  - size and type limits (4 photos, 8 MB each, the real type read from the file);
  - re-encoded to WebP, which removes hidden data such as location;
  - stored privately (in the database: the shop app holds no file-storage keys) and shown only to the
    admin and that customer; deleted with the account.
- **P2 · Security events and alerts.** One record per event, and an email to the owner when a threshold
  is crossed. Events:
  - failed sign-ins and failed OTPs;
  - webhook signature failures;
  - payment mismatches;
  - refunds.

  Payment mismatches and refunds through Razorpay already email the owner (28 Nov 2026); webhook
  signature failures are logged, not yet counted.
- **P1 · Shop and admin run as two apps** from the same build (storefront plan, section 2). Each has its
  own database user and only its own secrets.
  - A bug in the public website cannot reach admin pages, the admin's secrets or the SMTP password.
  - Later, the two apps can also move to separate servers.

### 3.3 Database

- **P1 · Never reachable from the internet.** PostgreSQL listens only on localhost or a private network,
  and the firewall blocks its port. A managed database gets an IP allow-list and TLS.
- **P1 · Separate database users: DONE for the admin app (27 Nov 2026)**, see section 2. Before, one user
  (`saree_app`) owned the tables *and* ran the app; a table owner can switch triggers off, so a
  compromised app could have disabled the protections in section 2. The users (`saree_store` comes
  with the storefront):

  | User | What it can do |
  | --- | --- |
  | `saree_owner` | Owns the tables; used only to run migrations during a deploy |
  | `saree_app` | The admin app: reads and writes rows; cannot change tables or switch triggers off |
  | `saree_store` | The shop app: only the tables and rights the shop needs. No access to the admin account, its sessions or its sign-in limits, and it cannot change settings. For customer sign-in (28 Nov 2026): the customer sign-in tables and saved addresses, a customer's name, phone and email only (never the admin's notes), audit entries as a customer and sign-in code emails only, the last two held by triggers |
  | `saree_backup` | Read-only |
- **P1 · Strong database passwords** (`scram-sha-256`; done: `pnpm db:roles` generates them and sends
  only their SCRAM hashes), and TLS for any connection that is not local.
- **P1 · Encrypted daily backups, copied off the server** (built 28 Nov 2026; they run once the owner
  has made a bucket, see `docs/operations.md#off-site-backups`).
  - Encrypted with `age` (open source, post-quantum keys) while `pg_dump` writes. The server holds only
    the public key, and no unencrypted copy touches its disk.
  - 30 daily and 12 monthly copies, kept by the bucket's own lifecycle rules.
  - Storage the server cannot delete from: R2 bucket lock rules (or object lock), so ransomware can't
    wipe them. The job only ever adds files.
  - A health check service reports failed and missing runs.
  - A restore test every month: `pnpm db:backup:check`.
- **P2 · Point-in-time recovery** once online payments start. Continuous WAL archiving lets you rewind to
  just before an incident, not only to last night's backup.
- **P2 · Data retention.**
  - Delete OTP codes and expired sessions automatically (**done, 28 Nov 2026**: the admin app every hour;
    a code is also wiped from the email outbox once sent).
  - Keep orders and invoices for the GST period (about 6 years).
  - Anonymise customers who delete their account; their orders stay for tax (**done, 29 Nov 2026**).
- **Not planned: encrypting individual columns.** Search and duplicate checks need phone numbers, names
  and addresses. With a private database and encrypted disks and backups, the extra protection is small
  and the cost is high.

### 3.4 Server and network

- **P1 · Cloudflare in front of everything** (free plan).
  - Hides the server's real address and absorbs floods of traffic.
  - Adds managed firewall rules and bot protection.
  - TLS in "Full (strict)" mode.
  - The server accepts no web traffic from anywhere else.
    - Best: a Cloudflare Tunnel (free) connects the server to Cloudflare from the inside, so the server
      has no open web ports at all.
    - Otherwise, allow only Cloudflare's published IP ranges.
    - Either way, set `TRUST_CF_CONNECTING_IP=true`, as `docs/operations.md` explains.
- **P1 · Server hardening: written down, 30 Nov 2026** ([deploy/README.md](../deploy/README.md), to be
  done on the server).
  - SSH with keys only; no password or root login.
  - A firewall that allows only SSH: Cloudflare Tunnel connects out, so no web port is open.
  - Automatic security updates.
  - Each app runs as its own unprivileged user (`saree-shop`, `saree-admin`), so the website cannot read
    the admin app's settings or see its process; the settings files are readable by root only (systemd
    reads them), and the service files add systemd's sandboxing (read-only system and code, private
    temporary files, own cache folder, no new privileges, a system call filter).
  - Both apps listen on 127.0.0.1 only (ports 3001 and 3002), reached through the tunnel.
- **P1 · The admin app checks Cloudflare Access itself: DONE (30 Nov 2026).** With `CF_ACCESS_TEAM_DOMAIN`
  and `CF_ACCESS_AUD` set, every admin page, admin API call and admin sign-in request needs Cloudflare
  Access's signed token (RS256, the team's published keys, this application's audience, not expired), so
  the admin stays shut if the Access policy is ever removed by mistake or the app is reached another way.
- **P2 · Uptime and error alerts** to the owner. For example, a free uptime monitor on `/api/health`, and
  an email on repeated server errors.
- **P3 · Separate servers for the database and the app** when traffic grows.

### 3.5 Payments (Razorpay)

Built on 28 Nov 2026 for admin orders (payment links and refunds, storefront plan step 2): the webhook,
the second check of every payment with Razorpay's API, refunds after a two-step code with an
idempotency key, live keys refused outside production, owner alerts for refunds and payment problems,
and the daily reconciliation. The website's checkout followed the same day (storefront step 6).

- **P1 · The server decides every amount: DONE (28 Nov 2026).** Prices, the delivery charge and the total
  are recalculated from the database when an order is placed (by the admin app, from the shop app's
  order request). The browser never sends an amount, and the Razorpay order is made for exactly the
  order's total.
- **P1 · Every payment is verified twice before an order counts as paid: DONE (28 Nov 2026).**
  1. the checkout signature (HMAC-SHA256 with the key secret);
  2. the payment fetched from Razorpay's API, checking order id, amount, currency and status.

  A faked "payment successful" message in the browser changes nothing. Signatures are compared in
  constant time, against the Razorpay order id stored on our side. The shop app stores what the browser
  reported; the admin app checks the signature, then reads the Razorpay order's payments from the API and
  records only captured ones. **Since 30 Nov 2026 the shop app has no Razorpay key secret at all** (it
  can refund money and read every payment): it holds the key id (public) and the webhook secret only,
  and refuses to start in production with the key secret.
- **P1 · Webhooks: DONE (28 Nov 2026)** for payment links and refunds (`/api/webhooks/razorpay`; see
  [lifecycles.md](lifecycles.md#online-payments-razorpay)), and for the website's checkout (`order.paid`,
  28 Nov 2026). The rules below hold.
  - The signature is checked on the exact raw body before anything else, with a separate webhook
    secret.
  - Each event is stored under a hash of its exact body and processed once; events older than 48
    hours are ignored, so an old delivery replayed later changes nothing (30 Nov 2026).
  - Razorpay delivers events at least once and in any order, so every handler is safe to repeat.
  - The endpoint answers within 5 seconds and leaves the work to the background worker. Razorpay
    switches off a webhook that keeps failing.
  - Webhooks take the same code path as checkout, so the order gets paid even if the customer closes
    the tab.
  - Optionally, only Razorpay's published IP addresses may reach the webhook path.
- **P1 · Card and UPI details never touch our servers.** Razorpay's checkout collects them, and we store
  only Razorpay's ids. Razorpay is PCI DSS Level 1 certified, so this keeps the shop out of most PCI DSS
  work.
- **P1 · Razorpay account security.**
  - Two-step login on the Razorpay dashboard.
  - Only the owner has admin rights.
  - Live keys exist only on the production server; everywhere else uses test keys. **Enforced:** the
    app refuses `rzp_live_` keys unless it runs in production.
- **P2 · Refunds** only from the admin, after a two-step code, and recorded in the audit log: **DONE (28
  Nov 2026).**
  - The code (or the password while two-step sign-in is off) is checked after the amount, so a refused
    refund never uses one up; neither is stored, not even inside the idempotency hash.
  - Refunds can never exceed what was paid, counting refunds still on their way (checked under the
    order lock and by a deferred database trigger).
  - Each refund request carries an idempotency key, so a retry never refunds twice.
  - The owner gets an email about every refund sent through Razorpay, and about payments that need
    attention (paid more than owed, paid after cancelling, refund failed, webhook given up).
- **P2 · Daily reconciliation: DONE (28 Nov 2026).** Yesterday's Razorpay payments and refunds are
  compared with ours, and the owner gets an email about any difference. The check first records what a
  lost webhook would have recorded, and emails again if it cannot reach Razorpay for about 8 hours
  ([lifecycles.md](lifecycles.md#online-payments-razorpay)).

### 3.6 Customer accounts

- **P1 · OTP rules: DONE for email codes (28 Nov 2026).**
  - 6 digits, valid for 5 minutes, at most 3 tries (Better Auth's defaults), and a 60-second wait before
    resending.
  - Codes are stored hashed (`storeOTP: "hashed"`), never in plain text. The code email is wiped from
    the outbox once sent, cannot be previewed or sent again in the admin, and is not sent once expired.
  - Limits per address (one a minute, ten a day), per network (fifty a day), for the whole shop (60 an
    hour, 300 a day: codes share the mail account with order emails), and per phone number when phone
    codes come. The admin app's sender has its own limits too (20 a day to one address, 120 an hour, 600
    a day), so even a tampered-with shop app cannot send more, and the owner gets an alert (30 Nov 2026).
  - Made-up addresses cannot pause sign-in for everyone (4 Dec 2026; the owner chose this over raising
    the limits or an alert). The address is checked with Better Auth's own rule (`z.email()`) before
    anything is counted, and codes to addresses without an account also count against their own share
    of the whole shop's limit (40 an hour, 200 a day: `CODE_LIMITS.newAddressesPerHour` and `PerDay`),
    so at least 20 an hour and 100 a day stay for existing accounts. Not closed: someone who first makes
    about 30 accounts with mailboxes of their own could still use up the 300 a day (ten codes to each,
    from six or more networks).
  - Codes for checking an email address only for a signed-in customer's own address; every Better Auth
    endpoint the shop does not use (passwords, password resets, account linking, …) answers 404.
  - Only Indian (+91) numbers for SMS and WhatsApp.
  - The bot check runs before a code is sent.
  - The answer is the same whether or not an account exists, except while the new addresses' share is
    used up (only during such an attack): a new address is then refused, an existing one gets its code.
- **P1 · Better Auth configuration: DONE (28 Nov 2026).**
  - Version 1.7.16 or later; earlier versions have published sign-in flaws. Pinned at 1.7.28, install
    scripts and telemetry off.
  - Its own `BETTER_AUTH_SECRET`. Without it, Better Auth would fall back to the admin's `AUTH_SECRET`.
  - Its rate limiter uses the database store, and the same trusted-proxy rules as the admin for client
    IPs (our route hands it the IP; a header sent by the client is replaced).
  - On the shop app only; the admin app refuses its secrets in production.
- **P1 · Customer sessions: DONE (28 Nov 2026).**
  - Cookies and tables separate from the admin's.
  - HttpOnly, Secure, SameSite=Lax, and host-only (never shared with other subdomains).
  - Valid 7 days and renewed daily while in use (Better Auth's defaults), with "Sign out everywhere";
    never more than 30 days after the sign-in however much it is used, and only for a verified email
    (30 Nov 2026).
  - The session cookie cache stays off, so a revoked session stops working at once.
- **P1 · Account changes need proof: DONE for email (28 Nov 2026).**
  - A Google sign-in is linked to an existing account only when Google reports the email as verified,
    and the account's own email is verified too (Better Auth's defaults, kept).
  - Changing the email needs a code sent to the *current* address and one sent to the *new* address, so
    a stolen session cannot move the account. The phone will need a code to the new number.
  - A website account is linked to an existing customer only through a verified email that exactly one
    customer without an account has.
- **P1 · COD orders need a verified phone number.** This stops fake COD orders that tie up stock and
  courier costs. Phone codes are not built yet (they need a paid SMS or WhatsApp service). **Until then
  (the owner's choice, 28 Nov 2026):** a website COD order is confirmed but marked for a phone check;
  the owner calls the customer, and the order cannot be packed, shipped or booked with a courier before
  the check is recorded (the app refuses it, and so does a database check). Each customer may have at
  most 2 open COD orders, each at most ₹10,000 (shop rules), behind a sign-in and the bot check. Since
  30 Nov 2026 every website order passes the bot check (online ones too), and a customer whose unpaid
  orders ran out three times in a day cannot hold stock with new online orders for a while.
- **P2 · Privacy (India's DPDP Act):**
  - a privacy policy, and consent at sign-up (**built, 30 Nov 2026**: `/privacy` and `/terms`, written from
    what the system does, linked on the sign-in page and at checkout; to be reviewed before launch);
  - a way for customers to download or delete their data (orders are kept for tax; account deletion is
    **built**, 29 Nov 2026: a recent sign-in, then the account, addresses and photos are deleted and the
    customer record anonymised, the owner's notes included, cleared by a database trigger so the shop app
    never gets rights on them);
  - telling affected customers and the Data Protection Board after a breach.

  Confirm the details with your CA or lawyer.

## 4. How we check it

- **Every new endpoint** ships with tests for:
  - who may call it;
  - exactly what it returns (the allow-list);
  - its rate limits;
  - the own-data rule.

  Extend `tests/e2e/security.spec.ts` to the public and customer APIs and the webhooks.
- **Before launch:**
  - a review against the OWASP ASVS level 2 checklist (**done**, 30 Nov 2026: section 7);
  - an OWASP ZAP scan (free, open source) of a production build (**done**, 30 Nov 2026: section 7), and
    a baseline scan of the real address before opening ([launch.md](launch.md), step 9);
  - a check of the Cloudflare, firewall and database-user settings ([launch.md](launch.md)).
- **Before taking real money:** an external penetration test, if the budget allows.
- **Every month:**
  - a backup restore test (`pnpm db:backup:check`);
  - `pnpm audit`;
  - a look through the admin sign-in history and the security events.

## 5. If something goes wrong

1. **Close the door.**
   - Turn on Cloudflare's "Under attack" mode.
   - Block the admin address in Cloudflare Access.
   - Sign out every admin session (`pnpm admin:init --reset-password`).
2. **Change every secret:**
   - `AUTH_SECRET` (this signs everyone out);
   - the database passwords;
   - the Razorpay keys and webhook secret;
   - the SMTP app password;
   - the courier keys.
3. **Find out what happened** from the audit log, the security events, the server logs and the Razorpay
   dashboard.
4. **Repair** by restoring from backup. With point-in-time recovery you can restore to just before the
   incident.
5. **Tell the people affected**, and the Data Protection Board as the DPDP Act requires.

## 6. Order of work

Most items are built together with the storefront steps in [storefront-plan.md](storefront-plan.md). Three
are worth doing on the existing admin **first**, because they protect the shop today:

1. **Two-step sign-in for the admin**, plus the new-device and security emails (both done).
2. **Separate database users and encrypted off-site backups** (both done; the backups need the owner's
   bucket). The users changed the deployment scripts and `docs/operations.md`.
3. **The admin behind Cloudflare Access** when it is deployed ([launch.md](launch.md), step 5; the
   admin app checks Access's token itself once `CF_ACCESS_*` are set). While one app serves both, the
   path `/api/webhooks/` (Razorpay's and the courier's webhooks, moved there on 28 Nov 2026) needs a
   bypass rule; with two apps the webhooks reach the public shop app and need none.

## 7. The launch review (30 Nov 2026)

**How it was done:**
- `pnpm audit`: one moderate advisory in a library the database tools use (`effect`, through the
  Prisma command line, never in the running apps), fixed by pinning the patched version
  (`pnpm-workspace.yaml`). Now: no known vulnerabilities.
- A review against OWASP ASVS level 2, area by area: the admin's sign-in, payments and orders, the
  database and its users, customer accounts, the server set-up.
- OWASP ZAP 2.17.1 against production builds of both apps on a computer: crawling, the passive checks,
  and the active attacks against the shop app. No high or medium alerts were left.

**Fixed:**
- *Payments and orders:* the shop app no longer holds Razorpay's key secret (the admin app checks
  Checkout's signatures); an unpaid order cannot be confirmed by hand; Razorpay webhooks are kept by a
  hash of their body, and old ones are ignored; two payments of the same order are recorded one after the
  other, never side by side; a website order whose placing was interrupted is never placed twice, and
  old order requests are not picked up again; a customer whose cancelling failed once can try again,
  and is told plainly when it did not go through; every website order passes the bot check; unpaid
  online orders that keep running out pause new ones for that customer.
- *Customers:* unused sign-in endpoints switched off; codes for checking an address only for the signed-in
  customer's own one; shop-wide and sender-side limits on code emails, with an alert; sessions at most 30
  days and only for verified emails; the "back to where you were" link after signing in can no longer
  send people to another website (open redirect); the account and checkout pages send signed-out
  visitors to sign in first; at most 20 saved addresses; return photos bigger than 25 megapixels are
  refused before they are decoded; code emails are forgotten after 30 days.
- *Database:* the shop app's user sees and changes only its own rate-limit counters (row rules), never
  the admin's sign-in limits; it can only add new, pending webhook events of a fixed shape, link a
  website account only to the customer with the same verified email, and change only customers whose
  account it holds; no database function can be called by everyone; backups leave out the rate-limit
  counters and refuse to write an unencrypted file unless `--plain` is given; the shop app does not start
  in production unless it runs as `saree_store`.
- *Courier:* a courier webhook only makes the shop ask the courier's API; it never marks an order
  delivered (or cash collected) on its own word.
- *Browser and server:* admin pages are isolated from other windows (`Cross-Origin-Opener-Policy:
  same-origin`); shop pages allow only Razorpay's payment windows and payment sheet; API answers, images
  and Next.js files get strict headers too; the email connection must be encrypted (only a relay on the
  same computer may talk plainly); setup and backup passwords are refused in a running app's settings;
  one app for both with a separate shop address is refused; image addresses must be https; the admin
  password reset always asks for the new password, never reusing the setup one; the admin app can check
  Cloudflare Access's token itself; separate system users and sandboxing for the two apps.
- *Settled by the owner afterwards (30 Nov 2026):* the admin is signed out 12 hours after signing in,
  however active, as ASVS level 2 asks (it was 7 days); and the server refuses what the admin screens
  deliberately do not offer (photo changes on an archived saree, a pickup for a parcel sent without a
  connected courier, a failed payment try where "Record payment" is not offered).

**Accepted, with the reason** (look again as the shop grows):
- *Proof checks inside a session* (the password or code asked again before a refund or a security change)
  are limited less tightly than signing in, and send no alert: reaching them already takes Cloudflare
  Access, the password and the two-step code.
- *Known-browser cookies* cannot be withdrawn one by one, and such a browser gets no new-device email; a
  stranger could fill the sign-in limit of the owner's own network. Both need getting past Cloudflare
  Access first; changing the password signs every device out.
- *No breached-password list:* the single admin password is chosen once by the owner, with two-step
  sign-in and Access in front.
- *Admin cookie names without the `__Host-` prefix:* only our own shop app runs on the sibling
  subdomain.
- *A tampered-with shop app could cancel every unshipped paid website order:* the refunds go back to the
  people who paid, never anywhere else, and the owner gets an email for each cancellation.
- *The shop app can read any customer's details* (column rights do not limit rows): it must, to serve
  every customer. Row rules tied to the signed-in customer are a P3 item.
- *No overall cap on the work the shop app files* (orders, cancellations): each customer is limited
  (sign-in, unpaid and COD limits, the bot check, the cool-down), and the owner sees every order.
- *Backups are encrypted but not signed:* anything that can write to the bucket could put a made-up
  "backup" there. The monthly check restores into a throwaway database first, and a restore runs as the
  table owner, which cannot run programs on the server. Restore only files whose time matches the
  nightly job.
- *Private shipping labels* sit under `private/` in the same bucket as public images when S3 is used:
  that prefix must never be made public ([operations.md](operations.md#production-setup)).
- *Linking a website account to an existing customer* (same verified email, exactly one such customer)
  is recorded in the audit log but sends no email.
- *ZAP's remaining notes:* `style-src 'unsafe-inline'` (the UI library sets style attributes; every
  script still needs the page's one-time key), no CSP on Next.js's static file folders (they hold no
  pages), and a "no CSRF token" note on forms that are protected by the same-origin check and SameSite
  cookies instead.
