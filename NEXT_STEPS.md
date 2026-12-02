# Handover — Saree Shop Admin (28 Nov 2026)

The MVP is complete: every phase in [docs/roadmap.md](docs/roadmap.md) is done, the admin pages have
been reviewed, and the whole app passes its checks (numbers below). The requirements are in
[project.md](project.md); the design is in [docs/](docs/) (start with
[architecture.md](docs/architecture.md), [lifecycles.md](docs/lifecycles.md) and [api.md](docs/api.md)).

**Nothing has been committed to git yet** (every file is untracked). Commit when you are happy with it.

---

## 1. Running it

```bash
# Git Bash, inside the project folder — use an UPPER-CASE drive letter (see §6)
cd "D:/my-work/saree"
pnpm db:local:start        # project-local PostgreSQL on port 5433 (stopped at the end of each session)
pnpm admin:init            # once: saree_dev (the real development database) has no administrator yet
pnpm dev                   # http://localhost:3000
```

The app connects as the database user `saree_app`, which cannot change tables; new migrations run as
`saree_owner` (`pnpm db:migrate` / `pnpm db:deploy` pick `MIGRATION_DATABASE_URL` from `.env`), see
"Database users" below.

Checks: `pnpm verify` (lint, typecheck, unit + integration tests, production build) and `pnpm test:e2e`
(builds the app and runs Playwright against the isolated `saree_e2e` database; set `E2E_SKIP_BUILD=1`
to reuse an existing build). Stop the database with `pnpm db:local:stop`.

To look around with test data, start the **shared verification server** (scratch database
`saree_ui_shared`, uploads in `.local/ui-storage`; `saree_dev` and `storage/` stay untouched):
`node .local/start-ui-server.mjs` → http://localhost:3200, signing in with the throwaway admin in
`.local/ui-admin.json` (git-ignored). The `saree-ui-shared` entry in `.claude/launch.json` starts the same
server from Claude's preview tools. It runs `next dev`, so it cannot run while your own `pnpm dev` does;
then use `node .local/start-ui-prod-server.mjs` instead (`next start` on port 3300, same database; needs
`pnpm build` first; `saree-ui-shared-prod` in `launch.json`).

## 2. State on 30 Nov 2026

| Check | Result |
| --- | --- |
| Typecheck / lint | 0 errors (1 expected TanStack Table warning from the React Compiler lint) |
| Unit tests | 803 passed (58 files) |
| Integration tests (PostgreSQL) | 587 passed (44 files), the code running as the restricted `saree_app` user (and the `saree_store` checks as the shop app's user) |
| Production build | passes |
| Playwright e2e | 22 passed (6 specs: sign-in, full order flow, every admin page at 1440 px and at 390 px, security incl. the Razorpay webhook and the public catalog, two-step sign-in, the shop's pages); the server under test sends no email and has no Razorpay keys |
| `pnpm verify` | passes (lint + typecheck + 1,390 tests + build) |
| Prettier | whole repository formatted (`pnpm format:check` clean; Markdown is hand-formatted by design) |

What happened in this session:

- **Lead review of all admin pages.** Five reviewers (catalog, order entry + COD settlements, order
  detail, inventory + customers, dashboard + settings) read every page file against
  `.local/notes/page-briefs-wave-b.md` and fixed about 50 defects, for example: product saves now send
  only changed fields (a save could silently undo a price or status change made elsewhere); unsaved
  edits survive a failed background refresh; "Create anyway"/"Save anyway" for duplicate customers sent
  the values from before the warning; later COD remittances were back-dated to the previous
  remittance's date; refunds and damaged-stock write-offs are now confirmed first (they cannot be
  undone); a cancelled or returned order with an issued invoice always shows the warning; courier
  tracking links must be http(s); dashboard definitions open with a tap on phones; settings no longer
  wipe a stored GSTIN. Every change was checked against the snapshot `C:/Users/singhritik/.saree-snapshots/phase2`.
- **Browser walkthrough** of the order flow on the verification server (create + confirm → payment →
  refund confirmation → manual shipment → delivered → invoice → all four PDF links return PDFs), COD
  settlements, the dashboard, and every page at 390 px (no sideways scrolling). The rest is covered by
  the new e2e smoke test, which opens every admin page at 1440 and 390 px and fails on console errors,
  failed API calls or sideways scrolling.
- **Known issues from the last session:** the picker's clear button overflow is fixed; the React
  `flushSync` warning only ever appeared right after a hot reload (development only — not reproducible
  in any flow); the CSP change for plain-http production builds works (the e2e run uses one).
- **Security review** (server side) and fixes:
  - Sign-in attempts are now counted *before* the password check (parallel requests could bypass the
    limit), and a browser that signed in before gets its own counter via a signed "known device" cookie,
    so strangers can no longer lock the owner out (`src/lib/auth/login-device.ts`). Same race fixed for
    password changes.
  - The client IP for rate limiting is the `X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` places from the
    right (it took the client-controlled leftmost one); IPv6 is grouped by /64; `CF-Connecting-IP` only
    with `TRUST_CF_CONNECTING_IP=true`.
  - Request bodies are read with a hard byte limit (chunked uploads could exhaust memory); Auth.js POSTs
    are capped at 64 KiB; the courier webhook checks its secret before touching the database or the body.
  - Production refuses to start with http `APP_URL`/`AUTH_URL` (except localhost), different origins, a
    placeholder or short `AUTH_SECRET`, a short webhook secret or an http courier URL.
  - Backups are written owner-only and keep the database URL's TLS settings.
  - Smaller items: plain error messages ("web address name" instead of "slug", date ranges, country),
    the Delhivery label download is size-capped.
- **Docs updated:** architecture (request lifecycle, sign-in throttling, startup checks), operations
  (reverse-proxy checklist, backups), roadmap, README, `.env.example` (`TRUSTED_PROXY_HOPS`,
  `TRUST_CF_CONNECTING_IP`).

### Customer emails (added 27 Nov 2026, afternoon)

- **What customers get:** order received, confirmed, packed (off by default), shipped (courier, tracking
  number, Track button), out for delivery (with the cash-on-delivery reminder), delivery attempt failed,
  delivered, cancelled (with a refund note when they had paid), payment received, refund sent, return
  requested, return received, and the invoice with its PDF attached. Only customers with an email address
  get emails; internal notes and reasons are never emailed.
- **Admin:** a new **Customer emails** page (sidebar): the log with status, failure reason, preview and
  "Send again" (optionally to a corrected address); **Email types** with on/off switches and previews;
  **Send test email**. Every order page has a *Customer emails* card.
- **How it stays fast and reliable** (see [architecture.md](docs/architecture.md#customer-emails)): emails
  are written to an outbox table in the same transaction as the order change, sent right after the
  response (seconds), retried after 1, 5 and 30 minutes, and senders claim rows with `SKIP LOCKED`, so
  several app instances never send twice.
- **To switch it on:** add the SMTP settings to `.env` (Gmail app password, steps in
  [operations.md](docs/operations.md#customer-emails) and on the Customer emails page), restart, and press
  *Send test email*. Until then nothing is queued.
- **Local testing without sending anything:** `node .local/smtp-sink.mjs` accepts every email and saves
  it in `.local/smtp-sink/`; `.local/ui-server-env.json` points the verification server at it.
- **Checked for real** on a production build against that local mail server: the "order confirmed"
  email arrived about 0.6 s after the order was saved; with the mail server stopped, orders still saved
  normally, the email waited with the reason ("Could not reach the mail server…") and went out by itself
  on the 1-minute retry once the server was back; a test email shows the mail server's reason in the
  dialog. That check found and fixed one bug: emails sent right after a request stored "could not be
  prepared" instead of the mail server's reason, because Next.js loads the mailer twice (see §6).
- **SMTP:** the owner has since put a real SMTP account in `.env`, so the development server sends real
  emails (including security alerts to the admin's address).
- **The test servers never use that account.** The e2e server and both verification-server scripts
  override the `SMTP_*` and `EMAIL_FROM` settings, and a unit test (`tests/unit/e2e-server-env.test.ts`)
  guards the e2e part.
- **One slip, 27 Nov 2026:** before that guard existed, one e2e run sent about 15 test security alerts
  through the real account to `e2e-owner@example.test`. `.test` addresses cannot receive mail, so they
  only produced bounce notices.

### Next phase (planned 27 Nov 2026, not started)

The owner asked for the customer website, Razorpay and "ultra secure" protection, and settled every
decision the same day. The plans:
- **[docs/storefront-plan.md](docs/storefront-plan.md):**
  - one codebase run as **two apps**: a public shop app and a private admin app;
  - public and customer APIs;
  - customer sign-in with Better Auth (Google and email code; phone code later);
  - website orders with a new `AWAITING_PAYMENT` status that holds stock for 30 minutes while the
    customer pays;
  - Razorpay checkout, webhooks, refunds, and payment links for WhatsApp orders;
  - **Shop rules** in Settings: one place for values such as the ₹39 COD fee, free delivery above ₹3,000
    and the 3-day return window;
  - build steps, and the owner's decisions (its section 10).
- **[docs/security-plan.md](docs/security-plan.md):**
  - what is already protected;
  - P1/P2/P3 items for the admin, APIs, database, server, payments and customer accounts;
  - checks and an incident runbook.

Suggested order:
1. Security items on the existing admin: two-step sign-in (**done**), separate database users
   (**done**), security alert emails (**done**), encrypted off-site backups (**done**; they run once you
   make a bucket), then the admin behind Cloudflare Access.
2. Shop rules settings and the COD fee line (**done**).
3. Razorpay payment links and refunds for admin orders (**done**; it needs your Razorpay test keys to
   try, see below).
4. The storefront steps (steps 1 to 8 **done**; next is step 9, the launch checklist).

The domain name isn't chosen yet. It's needed only for the launch step.

### Two-step sign-in for the admin (built 27 Nov 2026, evening)

Security plan item 3.1 is done. The owner turns it on in **Settings → Two-step sign-in**: password, then
scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, …), type its
first code, and save the 10 recovery codes (copy or download; shown once). After that, signing in asks
for the app's 6-digit code after the password, or "Use a recovery code instead". Each recovery code works
once; **New recovery codes** replaces them all; **Turn off** needs the password and a code. Turning it on
or off signs out every other device.

How it is protected (details in [architecture.md](docs/architecture.md#authentication--sessions)):
- Auth.js's own endpoint used to accept an email and password, so a code step only in the form could
  have been skipped. Now the `/login` server action checks the password and the code itself, and Auth.js
  accepts **only** a single-use login ticket (60 seconds) made after both passed. An e2e test posts an
  email and password straight to `/api/auth/callback/credentials` and checks it is refused.
- The half-done sign-in lives in an HttpOnly, SameSite=Strict cookie sent only to `/login` (5 minutes).
  The database keeps only SHA-256 hashes of step tokens and recovery codes; the authenticator secret is
  encrypted with `ADMIN_TOTP_KEY` (AES-256-GCM, bound to the admin row).
- No code is accepted twice, even from two requests at the same moment (tested). Limits: 5 codes per
  sign-in; wrong app codes 5 per 15 minutes and 20 per day, recovery codes 10 per 15 minutes, per known
  device or for all other browsers together, counted only after the right password.
- A password change, a password reset on the server, and turning two-step sign-in on or off all end
  half-done sign-ins.

**`ADMIN_TOTP_KEY`** (new, in `.env.example`):
- Required in production; generate it with
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
- A development key was added to your `.env` (not printed anywhere).
- The e2e suite uses its own fixed test key (`tests/e2e/support/env.ts`).
- Keep a copy with the database backups and never change it while two-step sign-in is on. If it is
  changed, app codes stop working but recovery codes still do ([operations.md](docs/operations.md#two-step-sign-in)).

**Lost phone and every recovery code:** `pnpm admin:init --disable-two-step` on the server turns it off
and signs out every device.

Code: `src/modules/auth/auth.service.ts` (sign-in steps), `second-factor.ts`, `two-factor.service.ts`,
`src/lib/auth/{totp,secret-box,login-challenge}.ts`, the routes under `src/app/api/v1/auth/two-factor/`,
`src/app/(auth)/login/`, and `src/app/(admin)/admin/settings/_components/two-factor-*.tsx`. Migration
`20261127160000_admin_two_factor`. Tests: `tests/unit/two-factor.test.ts` (RFC test values, sealing,
recovery codes), `tests/integration/two-factor.test.ts`, `tests/e2e/two-factor.spec.ts`.

**Checked** in a production build at 1440 and 390 px (`.local/ui-check-two-step.mjs` drives the whole flow
and takes screenshots): the Settings card, the set-up dialog with its QR code, the recovery codes, the
sign-in code step and turning it off. No console errors, failed requests or sideways scrolling. Two small
fixes came out of it: the key now wraps only between groups on phones, and switching to "Use a
recovery code instead" hides the message about the app code. The verification admin was left with
two-step sign-in off.

Alert emails to the owner followed the same night (see "Security alert emails" below).

### Database users (built 27 Nov 2026, night)

Security plan 3.3, the second security step the owner chose. The app no longer connects as the user
that owns the tables:

| User | Used by | Can |
| --- | --- | --- |
| `saree_owner` | migrations, restores, `pnpm db:grants` (`MIGRATION_DATABASE_URL`) | own the database and every table |
| `saree_app` | the running app and the code under test (`DATABASE_URL`) | read, add, change and delete rows; nothing else |
| `saree_backup` | `pnpm db:backup` (`BACKUP_DATABASE_URL`) | read everything |

- **What it stops:** someone who takes over the app can no longer change or drop tables, switch off
  the triggers that keep the stock ledger, audit log, refunds and order history unchangeable, empty
  tables (TRUNCATE) or read the migration history. The app user has no right at all to change or
  delete those history rows, or to delete orders, products, customers, payments and invoices. These
  rights mirror the triggers, and a unit test keeps the two lists in step.
- **Passwords** are generated, stored as SCRAM-SHA-256 hashes and sent to the database already
  hashed, so they never appear in its logs.
- **Your local cluster was converted** with `pnpm db:local:init`, which you can re-run safely. All 15
  local databases now belong to `saree_owner`. `.env` gained `MIGRATION_DATABASE_URL` and
  `BACKUP_DATABASE_URL`; the app's password is unchanged, and your running dev server kept working
  (health check 200).
- **Scripts:**
  - `pnpm db:deploy` and `pnpm db:migrate` now migrate as the owner and then re-apply the rights;
  - `pnpm db:restore` restores as the owner and re-applies them;
  - `pnpm db:backup` uses the read-only user;
  - `pnpm db:roles` sets up a server (superuser URL in `DB_ADMIN_URL`) and writes the three URLs to an
    env file without printing them;
  - `pnpm db:grants` re-applies the rights by hand.
- **Startup check:** the app logs a warning (an error in production) if its database user owns the
  tables or is a superuser, and, in production, if it was given `MIGRATION_DATABASE_URL`.
- **Tests:**
  - the whole integration suite now runs its code as `saree_app`, which shows the app needs no more
    rights;
  - `tests/integration/database-users.test.ts` checks what the app and backup users may not do (and
    that tables created by later migrations get the same rights);
  - the test databases are prepared and reset as the owner;
  - the e2e server runs as `saree_app`.
- **Checked by hand:**
  - all five URLs log in;
  - `pnpm db:deploy` works, and a backup as `saree_backup` works;
  - a restore into a scratch database came back with the app user's limits in place;
  - on a throwaway PostgreSQL set up like a single-user production server, `pnpm db:roles` (run twice)
    moved everything to `saree_owner` and `pnpm db:deploy` worked as the owner.
- **Production:** follow [operations.md](docs/operations.md#database-users). Keep `MIGRATION_DATABASE_URL`
  in a deploy-only file, not in the running app's environment.
- **Bug found and fixed on the way** (`src/lib/errors/prisma.ts`, `getPgCode`):
  - It looked for PostgreSQL error codes anywhere in Prisma's message text before reading the error's
    own code field.
  - Prisma's messages quote the source code around the failing call, so a number there could win. For
    example, a "permission denied" error was read as "record is immutable".
  - It now reads the structured code first. `tests/unit/database-errors.test.ts` covers this.
- **Not done (next):** the `saree_store` user, which comes with the storefront.

### Security alert emails (built 27 Nov 2026, night)

Security plan 3.1, the third security step the owner chose. The owner gets an email at the admin's own
address (the one used to sign in) when:

| Alert | When |
| --- | --- |
| New sign-in | a browser that has not signed in before (no known-device cookie) signs in |
| Right password, wrong code | someone gets past the password but not the two-step code (at most once an hour) |
| Failed sign-ins | the sign-in limit is reached (at most once an hour) |
| Password changed / reset on the server | Settings → Security, or `pnpm admin:init --reset-password` |
| Two-step sign-in on / off / off on the server | Settings, or `pnpm admin:init --disable-two-step` |
| Recovery code used / new recovery codes | at sign-in or in Settings (with how many are left) |

- **What each email says:** when (in the shop's time zone), the browser in plain words ("Chrome on
  Windows"), the IP address, and what to do if it wasn't you. There are no links, on purpose.
- **Always on:** alerts can't be switched off. Settings → Two-step sign-in shows where they go. They
  appear in the Customer emails log as "Security alert" (they can't be sent again).
- **How they're sent:** through the customer-email outbox, written in the same transaction as the
  change, so an alert exists exactly when the change was saved. They go out right after the response,
  so a sign-in never waits for the mail server.
- **Needs SMTP:** like customer emails, nothing is sent until SMTP is set up in `.env`.
- **Code:** `src/modules/security-alerts/` (kinds, browser names, the email wording, queueing);
  `queueSecurityAlert` calls in `auth.service.ts` and `two-factor.service.ts`.
- **Migrations:** `20261127200000_security_alerts` (new email type) and
  `20261127200100_security_alerts_without_order` (alerts belong to no order). Both are applied to your
  local databases.
- **Tests:** `tests/unit/security-alerts.test.ts` (browser names, hourly keys, the wording of every kind,
  escaping) and `tests/integration/security-alerts.test.ts` (each flow, the hourly limit, nothing
  without SMTP, the log).
- **Checked by hand:** a password reset on the server with email switched on queued its alert.

### Encrypted off-site backups (built 28 Nov 2026)

Security plan 3.3, the fourth security step the owner chose. Everything is built and tested; it starts
running once you make the key pair and a bucket ([operations.md](docs/operations.md#off-site-backups)
has the five steps, about half an hour).

- **Encryption:** `age` (the open-source format; the reference JavaScript library by age's author,
  `age-encryption`, BSD licence), with post-quantum hybrid keys.
  - `pnpm db:backup:key` makes the pair on your computer. It writes the private key to a file and never
    prints it.
  - The server gets only the public key, in `BACKUP_PUBLIC_KEY`. A private key put there by mistake is
    refused.
  - `pg_dump` streams straight into the encryption, so no unencrypted copy reaches the server's disk.
- **Off-site:** any S3-compatible bucket (`BACKUP_S3_*`). Cloudflare R2 is recommended; Backblaze B2
  also works.
  - The job only ever adds files: `daily/` every night, and `monthly/` for the first backup of each
    month.
  - Each upload carries its SHA-256 and MD5. Failed uploads are tried again after 10 s and 60 s.
  - The bucket's own rules do the rest: lock rules stop deleting or replacing a copy for 30 or 365
    days, and lifecycle rules remove old ones.
  - The server keeps its newest 7 encrypted copies. A bucket without a public key is refused.
- **Watching:** `BACKUP_HEALTHCHECK_URL` (healthchecks.io, free) is pinged after every run, or `…/fail`
  when a run fails. It emails you about failed or missing backups.
- **Monthly restore test:** `pnpm db:backup:check -- <downloaded file>` on your computer.
  - It asks for the private key, which is not shown when pasted.
  - It restores the backup into a separate `<database>_restore_check` database, shows the orders,
    customers, products, invoices and the newest order, then removes that database.
- **Restore:** `pnpm db:restore` now also takes `.dump.age` files.
  - It decrypts into a private temporary folder, checking every part, and deletes that copy right after
    `pg_restore`.
  - A wrong key or a damaged file stops it before the database is touched.
- **Scheduling:** a systemd timer (or a cron line) with its own `/srv/saree/backup.env`, never in the
  app's environment. The units are in operations.md.
- **Code:**
  - `scripts/db/backup.mjs`: the job.
  - `scripts/db/backup-keys.mjs`: keys and encryption.
  - `scripts/db/offsite.mjs`: bucket settings, uploads, the monthly copy, local clean-up and the ping.
  - `scripts/db/restore-backup.mjs`, `restore.mjs` and `backup-check.mjs`: restoring.
  - `scripts/db/backup-key.mjs`: making the key pair.
- **One behaviour change in the scripts' settings:** a setting set to an empty value in the
  environment now means "off" and no longer falls back to `.env` (`readEnvValue` in
  `scripts/db/common.mjs`).
- **Tests:**
  - `tests/unit/backup-encryption.test.ts`: keys, wrong and damaged files, and refusing a private key.
  - `tests/unit/offsite-backup.test.ts`: settings, names, signed uploads re-checked against the
    signature, retries, clean-up and the ping.
  - `tests/integration/offsite-backup.test.ts`: the real scripts against the test database, with a
    stand-in bucket on this computer.
- **Checked by hand:** an encrypted backup of the test database passed `pnpm db:backup:check`. A wrong
  key, a public key given instead of the private key, and a damaged file were each refused with a
  plain message, and no temporary copy was left behind.
- **Not done:**
  - It hasn't run against a real bucket yet; that needs your R2 or B2 account.
  - Image files aren't part of the database backups. With R2 or S3 image storage they are already off
    the server; for local storage, back up `STORAGE_LOCAL_DIR` separately.

### Shop rules and the COD fee (built 28 Nov 2026)

Storefront plan step 1, which the owner chose next. **Settings → Shop rules** is one place for the
values the owner decided (storefront-plan section 10). New orders follow it, and orders already placed
keep their own charges.

| Rule | Now | Used by |
| --- | --- | --- |
| Shipping charge | your usual charge (was "Default shipping charge") | admin orders |
| Free shipping from | ₹3,000 (switch off = never free) | admin orders |
| Offer cash on delivery | on | admin orders (off: new orders must be prepaid) |
| Cash on delivery fee | ₹39 (₹0–₹500) | every COD order, as its own line |
| COD up to · open COD orders · unpaid hold · unpaid orders · "Only a few left" · return window · automatic invoices | ₹10,000 · 2 · 30 min · 2 · 3 · 3 days · on | the shop website (stored and shown now, not used yet) |

- **Free shipping** applies when the items, after discounts, come to ₹3,000 **or more**. The plan says
  "above ₹3,000"; set ₹3,001 if you mean strictly above.
- **On the order form:**
  - A new order's shipping charge follows the rules, and turns free as soon as the items reach the
    amount, until you type a charge yourself. Then the form offers "Use free shipping" instead.
  - Choosing cash on delivery shows a "Cash on delivery fee" field with the rule's fee. You can change
    it, or enter 0 to waive it.
  - Existing orders keep their stored charges.
- **The COD fee** is its own line everywhere: the order page, the order form total, invoices (PDF:
  "Cash on delivery fee") and customer emails. The courier collects it with the rest, since it is part
  of the grand total.
  - It carries no GST, like the shipping charge. Check with your CA whether either should be taxed.
  - Invoices issued before today read as having no fee.
- **Safety:**
  - The database checks every rule's limits (`business_settings_shop_rules_chk`) and allows a COD fee
    only on COD orders (`orders_cod_fee_chk`). The grand-total checks of orders and invoices include
    the fee.
  - A rule change has its own audit entry (`settings.shop_rules_updated`) with old and new values.
- **Code:**
  - `src/modules/settings/shop-rules.ts` (rules, limits, defaults) and `getShopRules()`.
  - `priceWithShopRules` in `orders.lines.ts`.
  - Settings: `shop-rules-section.tsx`.
  - Order form: `use-shop-rule-defaults.ts` and the COD fee field.
  - Migration `20261128090000_shop_rules`, applied to `saree_dev` and `saree_ui_shared` (the test
    databases migrate themselves).
- **Tests:**
  - `tests/unit/shop-rules.test.ts`: rules, defaults and limits matched against the migration,
    schemas, emails, the order and settings forms.
  - `tests/integration/shop-rules.test.ts`: settings and audit, database checks, quotes, new and
    edited orders, COD switched off, invoice and courier amount.
  - `ensureSettings()` in the test factories starts with no COD fee and no free shipping, so older
    tests price orders as before.
- **Checked by hand** (verification server, desktop and phone):
  - the Settings section, and a rule saved and read back;
  - an out-of-range value explained;
  - the order form going from ₹99 shipping to free at two units, the COD fee line, and "Use free
    shipping" after a typed charge.
- **Not done:** the website side of the rules (checkout limits, return requests, automatic invoices)
  comes with the storefront steps.

### Razorpay payment links and refunds (built 28 Nov 2026)

Storefront plan step 2, which the owner chose next. WhatsApp and Instagram customers can now pay
online before the website exists:
1. On a prepaid order that owes money, **Payments → Create payment link** makes a Razorpay link for the
   balance due, valid for 7 days.
2. **Send on WhatsApp** opens a chat with the customer and a ready message (or **Copy message**).
3. When the customer pays (UPI, card, netbanking), the payment appears on the order by itself, with how
   they paid and Razorpay's fee, and they get the "payment received" email ("Paid by: UPI (online)").
4. **Refund** on a Razorpay payment sends money back through Razorpay, after your two-step code (or
   your password while two-step sign-in is off). You get an email about every such refund.

**To try it:** put Razorpay **test** keys in `.env` (Settings → Online payments shows the steps) and
restart. Test links take no real money: pay with the UPI id `success@razorpay`. On this computer
Razorpay cannot send webhooks, so press **Check payment** (the shop also checks open links every 10
minutes). The webhook is for the deployed shop: [operations.md](docs/operations.md#online-payments-razorpay).

- **Safety:**
  - Every payment is checked with Razorpay's own API before it counts, and is recorded once, however
    many webhooks arrive.
  - Webhook signatures are checked on the exact bytes, in constant time, before anything is stored.
  - Live keys are refused outside production.
  - Refunds can never exceed what is left, counting refunds still on their way; each carries an
    idempotency key, so a retry or a lost answer never refunds twice.
  - A Razorpay payment can never be voided (database check).
  - While a link is open, the order's total and payment mode can't change, it can't be cancelled and no
    payment can be recorded by hand, so the customer can't pay a wrong amount or pay twice. Cancelling
    the order from its menu cancels the link first.
  - The owner is emailed about payments for cancelled orders, payments more than the order owes,
    failed refunds and webhooks given up after a day of retries.
- **Choices made for you:**
  - Links are for prepaid orders only (the courier collects COD).
  - One link at a time, for the whole balance, 7 days.
  - Razorpay does not send the link itself (no SMS or email from Razorpay); you send it on WhatsApp.
  - Refunds use normal speed: free, but Razorpay keeps its fee on the original payment, the money
    comes from your Razorpay balance, and it reaches the customer in about 5–7 working days. Instant
    refunds cost ₹7.99 to ₹14.99 each and are not offered.
- **No Razorpay SDK:** the official one (2.9.8) needs axios, sets no timeout, cannot send the refund
  idempotency key and compares signatures with `===`. `src/lib/payments/razorpay.ts` uses `fetch`
  instead, and every answer is checked field by field.
- **Code:**
  - `src/lib/payments/razorpay.ts` (the API).
  - `src/modules/razorpay/` (links, refunds, webhooks, worker, rules).
  - `src/app/api/webhooks/razorpay/route.ts`.
  - The order page's `payment-link-section.tsx` and `razorpay-refund-dialog.tsx`.
  - Settings' `online-payments-card.tsx`.
  - `confirmDangerousAction` in `two-factor.service.ts`.
  - Migration `20261128120000_razorpay`: `payment_links`, `gateway_refunds`, `webhook_events`, the
    `RAZORPAY` payment method and its columns, with checks and triggers.
- **Tests:**
  - `tests/unit/razorpay.test.ts`: signatures, webhook reading, rules, key checks, client errors,
    emails.
  - `tests/integration/razorpay.test.ts`, against a fake Razorpay (`tests/helpers/fake-razorpay.ts`)
    that loses answers and fails on purpose: links, webhooks, refunds, the guards and the background
    check.
- **Checked by hand** (production build on the verification server, a fake Razorpay, emails caught
  locally; desktop and phone):
  - Settings → Online payments;
  - a link made, copied and shared; "Record payment" blocked while it is open;
  - the payment arriving by a signed webhook (a wrongly signed one refused);
  - a wrong password refused, then a ₹100 refund sent;
  - cancelling an order that has an open link.

  The emails were caught locally: "payment received" ("Paid by: UPI (online)"), "refund issued", and the
  owner's refund alert.
- **Not done:**
  - Never run against a real Razorpay account (the owner has no keys yet). Try one test link and one
    test refund first.
  - Checkout on the website comes with storefront step 6.

### Daily reconciliation with Razorpay (built 28 Nov 2026)

Security plan 3.5 (P2), which the owner chose next. Every night from 2 am (shop time), the admin app
compares **yesterday's** Razorpay payments and refunds with its own records:
1. Anything a lost webhook would have recorded is recorded now, through the same code as the webhook:
   payments of the shop's links, refunds of the shop's payments (Dashboard refunds too).
2. What still differs is listed:
   - a captured payment the shop has not recorded (for example one taken with another Razorpay
     product);
   - a shop payment Razorpay doesn't show as paid;
   - different amounts;
   - a processed refund the shop hasn't recorded, or the other way round;
   - a refund through Razorpay still waiting after a day.
3. **The owner gets one email that day** when something differs, listing it. If Razorpay can't be
   reached, the check retries every 30 minutes and emails after 16 failed tries (about 8 hours).

- **Settings → Online payments → Daily check with Razorpay** shows the latest day (what differs, what
  the check recorded itself), the days before, and **Check yesterday now**.
- The API can re-check any of the last 60 days: `POST /api/v1/payments/razorpay/reconciliations` with
  `{ "day": "YYYY-MM-DD" }`.
- **Code:**
  - `reconciliation.service.ts`, `reconciliation.rules.ts` and `reconciliation-panel.tsx`.
  - `listPayments` / `listRefunds` in `src/lib/payments/razorpay.ts` (Razorpay's fetch-all endpoints,
    100 per page).
  - Migration `20261128160000_razorpay_reconciliation` (`reconciliation_runs`), applied to `saree_dev`
    and `saree_ui_shared`.
- **Tests:** `tests/integration/razorpay-reconciliation.test.ts`, plus the rules, paging and emails in
  `tests/unit/razorpay.test.ts`.
- **Checked by hand** (verification server, fake Razorpay): the panel before any check; then "Check
  yesterday now" with a payment from yesterday that no link knows. It was listed as the one difference,
  and the owner's email ("Razorpay and the shop differ for 27 Nov 2026") was caught locally.
- **Not done:** as with the rest of Razorpay, never run against a real account.

### Storefront groundwork (built 28 Nov 2026)

Storefront plan step 3. The same build can now run as **two apps**, the way the website will go live
([operations.md](docs/operations.md#running-the-shop-and-the-admin-as-two-apps)):
- **The shop app** (`APP_SURFACE=store`, `www.`): the website and the webhooks.
  - It answers 404 for every admin page and API, however the path is spelt (`/%61dmin` too).
  - The router's prefetch requests too. The proxy used to skip them (its matcher), and the shop app
    then answered them with the admin's page skeleton (no data). The proxy now runs for every page
    request and treats prefetches like page loads (door, CSP nonce, sign-in redirect). The admin and
    sign-in layouts refuse the shop app as well.
  - It refuses to start in production with any admin secret: `AUTH_SECRET`, `ADMIN_TOTP_KEY`,
    `SMTP_PASSWORD`, `DELHIVERY_API_TOKEN`, `MIGRATION_DATABASE_URL`.
  - It runs no background work.
  - It connects as the new database user **`saree_store`**. That user may only store webhooks (it can't
    even read them back) and use the rate limits. Each website step adds what it needs.
- **The admin app** (`APP_SURFACE=admin`, `admin.`): everything else, plus all the background work. It
  answers 404 for the webhooks.
- **Unset (`all`):** one app for both, as until now. Development, the tests, and a single server before
  the website launches all run this way.
- Each app accepts changes only from its own address: `APP_URL` for the admin, the new `STORE_URL` for
  the shop.

What else changed:
- **The admin app is woken at once** through PostgreSQL (`NOTIFY`/`LISTEN`, `src/lib/work-signal.ts`).
  Queuing an email or storing a webhook signals it when the transaction commits, so the shop app never
  sends anything itself. The listener reconnects by itself, and the timers stay as the safety net.
- **The courier webhook moved** from `/api/v1/shipping/webhooks/delhivery` to
  **`/api/webhooks/courier/delhivery`**. Like Razorpay's, it is now stored first and applied by the
  worker. Give Delhivery the new address when Scan Push is set up.
  - It needs only `DELHIVERY_WEBHOOK_SECRET`. Before, it also needed the courier's API token, which the
    shop app never has: every courier webhook would have been refused there (found and fixed while
    building this).
- **One webhook worker for every provider** (`src/modules/webhooks`). It also removes handled events
  after 30 days. Before, only the Razorpay checker did that, so courier events would have piled up while
  Razorpay is off.
- **Settings → Online payments** shows the Razorpay webhook address on the shop's address
  (`STORE_URL`), or on the one app's address while there is one.
- **The layouts:** the noindex tag and the per-request rendering moved from the root layout to the admin
  and sign-in layouts, so the website's pages can be indexed and cached. The 404 page is neutral and no
  longer mentions the admin.
- **Category slugs stay the same** when a category is renamed, as product slugs already did. Clearing
  the field makes a new one, and the edit form says so.
- **Database:** migration `20261128180000_courier_webhook_events` (the courier as a webhook provider),
  applied to `saree_dev` and `saree_ui_shared`. `pnpm db:local:init` ran again: it created `saree_store`
  on the local cluster and added `STORE_DATABASE_URL` to `.env` (the other passwords were kept).
- **Tests:**
  - `tests/unit/surface.test.ts` and `tests/unit/proxy.test.ts`: the doors, prefetches included.
  - `tests/e2e/pages-smoke.spec.ts` now runs one test per screen width (see §6 on trace sizes).
  - `tests/unit/security-hardening.test.ts`: the shop app's settings and the allowed origins.
  - `tests/integration/two-apps.test.ts`: the doors in the route handlers, the courier webhook without
    the API token, and the signals (only for committed work, once per stored webhook, for queued
    emails, after the listener's connection is cut).
  - `tests/integration/database-users.test.ts`: the `saree_store` checks, run through the app's own code.
- **Checked by hand** with `node .local/two-apps-check.mjs` (after `pnpm build`; sends no email). It
  starts the build twice against `saree_ui_shared`: as the shop app (port 3310, `saree_store`, no admin
  secret) and as the admin app (port 3311). All 32 checks passed:
  - The shop app answers 404 for `/`, `/admin`, `/login`, `/api/v1`, `/api/auth` and disguised spellings,
    prefetches included.
  - The admin app answers 404 for a shop page and the webhooks.
  - A courier webhook sent to the shop app is stored once. The admin app's worker handled it 0.6 s
    later, woken by the signal (its own timer would have taken up to a minute).
  - Only the admin app started background work.
- **Screens checked** with `node .local/ui-check-groundwork.mjs` (desktop and phone, no console errors):
  the category edit dialog's new hint, the neutral 404 page, and the sign-in page (noindex in its header
  and its page).
- **Moved to later steps:** the public mappers and the catalog queries (step 4); customer sign-in in
  `apiHandler` and the customer actor (step 5).

### Public catalog for the website (built 28 Nov 2026)

Storefront plan step 4: the part the shop's pages will read from (`/api/public/...`, no sign-in; on
the shop app only). The pages themselves come in step 8.
- **Seven addresses** ([api.md](docs/api.md#public-catalog-no-sign-in)):
  - shop details and rules;
  - categories;
  - the product list (24 a page; filters for category, fabric, colour, saree type, occasion, price,
    featured and in stock; newest first or by price);
  - one product by its web address;
  - the values each filter can take (an addition, for the filter menus);
  - the PIN-code check;
  - the cart quote.
- **What the website shows:** active products in an active category with at least one active variant.
  Stock shows only as "In stock", "Only a few left" (3 or fewer, a shop rule) or "Sold out".
- **Two locks against leaks:**
  - every answer is built field by field (`src/modules/catalog/catalog.mappers.ts`);
  - the shop app's database user can read only the catalog's listed columns (`STORE_COLUMN_READS` in
    `scripts/db/roles.mjs`), so a cost price, a SKU, a product code or a stock count cannot even be
    selected.
- **Caching, changed from the plan:** `revalidateTag` could not have worked, because it clears only its
  own app's cache and the admin is another app.
  - The shop app keeps answers in memory, keyed by a **catalog version**.
  - Database triggers bump that version whenever a product, variant, photo, category or the shop
    settings change, as the change commits, so an edit in the admin shows with the next request.
  - The first version of the triggers bumped it mid-transaction, which made concurrent product saves
    wait for each other (the full test run caught it); the second migration bumps once per transaction,
    at commit.
  - Stock statuses are at most a minute old. The cart quote reads stock live.
- **PIN-code check:** answers from the shop rules ("we deliver across India"). A courier's own check
  needs its API token, which only the admin app holds; checkout (step 6) will ask it through the admin
  app.
- **The shop app needs no S3 write keys:** image addresses come from `S3_PUBLIC_BASE_URL` alone, and in
  production the shop app now refuses `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` like the other
  admin secrets.
- **Rate limits:** the PIN-code check (30 a minute) and the cart quote (60 a minute) use the limiter
  shared by all copies of the shop app; the cached reads use the general per-copy one.
- **Database:** migrations `20261128200000_catalog_version` (`catalog_state` and its triggers) and
  `20261128210000_catalog_version_at_commit` (the triggers moved to commit time), applied
  to `saree_dev` and `saree_ui_shared`, with the new column rights for `saree_store`.
- **Tests:**
  - `tests/unit/catalog.test.ts`: rules, request checks, and mappers fed rows with every internal field;
  - `tests/integration/catalog.test.ts`: visibility, filters, sorting and pages, the product page,
    categories, filter values, shop details, the cart quote, freshness, and the routes;
  - `tests/integration/database-users.test.ts`: the catalog run as `saree_store`, and its hidden
    columns refused;
  - `tests/e2e/security.spec.ts`: the public answers over HTTP, without a session.
- **Index check** (`EXPLAIN`): the list uses the existing indexes, under a millisecond at the shop's
  size; the plan notes the expression indexes to add beyond about 10,000 products.
- **Checked by hand** with `node .local/two-apps-check.mjs` (now 42 checks, all passed): on the shop app,
  as `saree_store`, every public address answers with nothing internal and the cart quote works; the
  admin app answers 404 for them; a product taken off sale in the database disappears from the shop's
  cached list with the next request, and comes back when it is on sale again.

### Customer sign-in for the website (built 28 Nov 2026)

Storefront plan step 5: customers can sign in, keep their name and phone, and save addresses (the
pages come in step 8; orders in steps 6 and 7).
- **Better Auth 1.7.28** (open source, free), on the shop app only, at `/api/customer/auth/...`, and
  only once `BETTER_AUTH_SECRET` is set (404 otherwise). Separate from the admin's sign-in in every
  way: its own secret, five `customer_*` tables, and `saree-customer.*` cookies.
- **Two ways in:** Google (when its keys are set) and a 6-digit email code. Codes are stored as hashes,
  work for 5 minutes and 3 tries; at most one a minute and ten a day to one address, fifty a day from
  one network; the same answer whether or not an account exists. Cloudflare Turnstile checks for a
  person before a code is sent or a Google sign-in starts (required in production).
- **The shop app never sends email.** It queues the code as a "Customer sign-in code" email; the admin
  app sends it within seconds and wipes the code from the outbox. Code emails cannot be previewed or
  sent again from Customer emails, and an expired code is not sent at all. Asking for a code while email
  is not set up answers "cannot be sent right now".
- **Sessions:** 7 days, renewed daily, kept in the database so "sign out everywhere" works at once.
- **A new email address** needs a code to the current address and one to the new one (stricter than the
  plan, which asked only for the new one), so a stolen session cannot move the account.
- **Linking with your customers:** an account whose verified email matches exactly one customer without
  an account is linked to it (their earlier orders will show under "My orders"). Otherwise the customer
  is created when the person first saves a name and phone. The phone is not checked by a code yet.
- **Customer API** ([api.md](docs/api.md#customer-sign-in-and-account-website)): `/api/customer/me`
  (read and save the name and phone) and `/api/customer/addresses` (list, add, change, delete). Another
  customer's address answers 404. `apiHandler` gained a customer mode: rate limits and idempotency keys
  per customer, and the customer is the actor in the audit log (`audit_logs.customer_id`).
- **Database:** migrations `20261128220000_customer_code_email` (the new email type),
  `20261128220100_customer_accounts` (the tables, the audit actor, the outbox check) and
  `20261128220200_shop_insert_guards` (triggers: the shop app's user may queue only sign-in code emails
  and write audit entries only as a customer), applied to `saree_dev` and `saree_ui_shared`. `saree_store`
  got the sign-in tables, the addresses, and column rights on customers (name, phone, email: never the
  admin's notes), audit entries and the outbox (adding only: it cannot read them).
- **Clean-up:** the admin app deletes expired sessions and codes and old counters every hour.
- **Settings:** `BETTER_AUTH_SECRET`, `TURNSTILE_SECRET_KEY`, `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` (in `.env.example`; how to get them:
  [operations.md](docs/operations.md#customer-sign-in-website)). The admin app refuses the three secrets
  in production. A development `BETTER_AUTH_SECRET` was added to your `.env`, so sign-in also works on
  `pnpm dev` (codes go out through your `.env` mail settings).
- **Found and fixed on the way:** Prisma 7 names every column with a default when it adds rows, so the
  outbox right had to include `attempts`; without the guard triggers, the shop app could have queued a
  fake security alert or written audit entries in the admin's name.
- **Tests:**
  - `tests/integration/customer-accounts.test.ts` (16): codes (hashed, three tries, one a minute, the
    same answer for any address, 503 without email), sign-in and the session, sign out everywhere, the
    doors, the code email (sent, wiped, never shown or resent, skipped when expired), the profile and
    linking (with the customer as the audit actor; no link with two matches), the email change (both
    codes needed), the address book (another customer's address is a 404), cross-site requests, the
    clean-up;
  - `tests/integration/database-users.test.ts`: the whole sign-in, profile and address flow run as
    `saree_store`, and the guards refusing a fake alert and an admin-attributed audit entry;
  - unit tests for the code email, the settings rules and the new database rights.
- **Checked by hand** with `node .local/two-apps-check.mjs` (now 55 checks, all passed; codes go only to
  the local mail sink on port 2526, and the bot check uses Cloudflare's public test secret, so it needs
  the internet): a code request without the bot check is refused; with it, the shop app queues the code
  and the admin app sends it within a second and wipes it; signing in sets an HttpOnly, SameSite=Lax,
  host-only cookie; the profile and an address are saved as `saree_store`; the audit log names the
  customer; the admin app answers 404; "sign out everywhere" ends the session at once.
- **Your running `pnpm dev` needs a restart** to serve the new customer routes: it still holds the
  database client from before the new tables (they answer 500 until then; everything else works).
- **Still open for later steps:** COD needs a verified phone (decision 4), and phone codes need a paid
  SMS or WhatsApp service (see section 3); account deletion came with "My orders" (step 7); the
  website's sign-in pages, with Turnstile's site key, come with step 8.

### Website checkout (built 28 Nov 2026)

Storefront plan step 6: customers can order with cash on delivery or by paying online (the pages come
in step 8; "My orders", cancelling and returns in step 7).
- **The shop app never writes an order.** Placing one needs cost prices, tax details and stock counts,
  which its database user cannot read. It files the order in `order_requests` and wakes the admin app,
  which places it in one transaction and answers, usually well under a second. Nobody started it within
  20 seconds: it is given up (the customer is told nothing was ordered), so a late order never appears.
- **Cash on delivery, as you chose:** confirmed at once (stock reserved, "order confirmed" email) and
  marked **Call first**. On the order page, call or WhatsApp the customer, then press **Phone checked**;
  until then the order cannot be packed, shipped or booked with a courier (the app and a database check
  both refuse it). The bot check (Turnstile) runs before a COD order is placed, and the shop rules hold
  (on or off, up to ₹10,000, at most 2 open COD orders, the ₹39 fee).
- **Online payment:** the order waits as **Awaiting payment** with its stock held for the unpaid-hold
  time (30 minutes); the admin app makes a Razorpay order for exactly its total, and the customer pays
  in Razorpay Checkout. Whichever comes first, the verify call (its signature checked by the shop app)
  or the `order.paid` webhook, the admin app reads the payment from Razorpay, records it and confirms
  the order ("order confirmed" and "payment received"). Not paid in time: Razorpay is asked first, then
  the order is cancelled without an email and the stock released. Paid after that (a window left open):
  refunded automatically, with an alert to you and the refund email to the customer.
- **Your lists stay clean:** orders awaiting payment, and those cancelled for not being paid, are left
  out of the orders list and the dashboard (choose their status in the list to see them).
- **Only what the website shows can be ordered** (active products of active categories), and a problem
  says which item and why, never how many are left.
- **Database:** migrations `20261128230000_awaiting_payment_status` (the new status) and
  `20261128230100_website_checkout` (the checkout and phone-check columns with their checks, the status
  machine, `order_requests` with its guards), applied to `saree_dev` and `saree_ui_shared`. `saree_store`
  got order requests (file; give up on one nobody started) and the customer's view of orders and items
  (never costs, SKUs, tax detail, internal notes or the phone check).
- **Also built:** the shared "record a Razorpay payment" core (payment links use it too), Razorpay's
  Orders API and Checkout signatures in the adapter, automatic refunds without an admin, the owner
  alert "late payment refunded", the reconciliation settling checkout payments a lost webhook missed,
  and the admin's phone-check action and notices.
- **Tests:** `tests/integration/checkout.test.ts` (16: COD with the phone check and the shop rules, the
  same key twice, what cannot be ordered, the bot check, online payment verified or by webhook, only
  authorized, expiry, a late payment refunded, paid just in time, Razorpay unreachable or its answer
  lost, the unpaid limit, keys off, requests given up, the database guards); `database-users.test.ts`
  (the whole flow with the shop app as `saree_store`, and what it still cannot read or write);
  `tests/unit/checkout.test.ts`; the fake Razorpay now has orders, Checkout payments and signatures.
- **Checked by hand:**
  - `node .local/two-apps-check.mjs` (now 63 checks, all passed; Razorpay is the tests' fake, run by the
    script). On the shop app as `saree_store`, a COD order was placed in 0.5 s (filed by the shop app and
    placed by the admin app, woken at once) and marked for the phone check; an online order waited for
    its payment with the Razorpay order the admin app made; a forged signature was refused; the verified
    payment confirmed the order in 0.3 s. The script leaves its test orders in `saree_ui_shared`.
  - `node .local/ui-check-checkout.mjs` (headless browser, desktop and phone): the orders list shows
    "Call first"; the order page shows the notice with the customer's name and number and no "Mark as
    packed" or "Create shipment" until "Phone checked" is pressed; then the notice goes and packing is
    offered.
- **Your running `pnpm dev` must be restarted:** it still holds the database client from before these
  tables and columns existed, so its customer routes and now its order pages fail until then.
- **Not built yet:** the pages are step 8 ("My orders", with cancelling, returns, invoice download and
  automatic invoices, came next: see below). Row-level security for the shop app's reads is a follow-up (security
  plan 3.2).

### "My orders" (built 29 Nov 2026)

Storefront plan step 7: customers can follow their orders, cancel one, ask for a return and download
the invoice (the pages come in step 8). Automatic invoices and account deletion came with it.
- **My orders** lists the customer's orders, newest first (WhatsApp orders too, once the account is
  linked), leaving out website orders never paid in time. An order shows its steps (from the order's
  own dates, never your notes), the courier and tracking link, the invoice, returns and return
  requests, and what the customer can do now.
- **Cancelling** is for website orders (for others the customer is told to contact you): while unpaid,
  or confirmed and not yet packed. The admin app carries it out from the customer's request, like
  placing an order: the stock goes back on sale, every Razorpay payment is refunded in full by itself,
  and you get an email for every cancellation. Money paid another way is yours to refund, and an invoice
  already issued (online payments get theirs within a minute) is yours to cancel on the order page: the
  email says so. Packed orders cannot be cancelled online.
- **Return requests** (delivered website orders, within the return window in Settings → Shop rules,
  3 days by default): the items, a reason, a note and up to 4 photos. The photos are re-encoded (hidden
  data such as location is removed) and kept in the database, since the shop app holds no file-storage
  keys. One waiting request per order. You get an email within a minute and the order shows **Return
  requested** in the list. On the order page you see the photos, then **Accept return** (the customer
  return is recorded; pickup, receiving and the refund go on as before) or **Decline** with a reason,
  which the customer gets by email (a new email, "Return declined", with its switch in Emails).
- **Invoices:** with "issue invoices automatically" on (Settings → Shop rules), the admin app issues a
  website order's invoice within a minute of it being paid online, or of a COD delivery, and the
  invoice email goes as usual. An order that ever had an invoice (even a cancelled one) is left alone.
  If issuing fails (business details missing, for example), you get one email and can issue it from
  the order page. Customers download the PDF, made from the invoice's stored copy.
- **Deleting an account** needs a sign-in within the last 10 minutes and no open order or waiting
  return request. The account, its sessions, addresses and return photos are deleted, and the customer
  record becomes "Deleted customer" (no name, phone, email or address). Your notes on that customer are
  cleared too (your choice, 30 Nov 2026), and the customer's page says when the account was deleted;
  notes you write afterwards stay. Orders and invoices keep their own copy, as tax law requires. Every
  deletion is in the audit log.
- **Database:** migrations `20261129100000_customer_cancel_and_return_email` (the cancel request and the
  new email) and `20261129100100_return_requests` (the requests and their photos, with checks and
  guards: a decided request never changes, a request only for the customer's own order, at most 4
  photos), applied to `saree_dev` and `saree_ui_shared`. `saree_store` can file return requests and
  their photos (not decide them) and read the customer's returns, shipment tracking, invoices and
  refunds on their way. Then `20261130090000_customer_account_deleted`: the shop app marks a deleted
  account (`customers.account_deleted_at`, set once, only for a website customer) and a database trigger
  clears your notes in the same update, so the shop app still can neither read nor write them.
- **Tests:** `tests/integration/my-orders.test.ts` (10: the list and what can be done; cancelling a COD
  order, a paid one (refunded) and an unpaid one, and what cannot be cancelled; return requests with
  photos, accepted or declined, and after the window; automatic invoices and the download; account
  deletion and the recent sign-in); `database-users.test.ts` (all of it as `saree_store`, which cannot
  decide a return request); `tests/unit/my-orders.test.ts`.
- **Checked by hand:**
  - `node .local/two-apps-check.mjs`: 63 checks, all passed (nothing from the earlier steps broke).
  - `node .local/my-orders-check.mjs` (new; 35 checks, all passed): the two apps as they will run live,
    Razorpay the tests' fake, email only to the local sink, and your part in a headless browser at 1440
    and 390 px. A customer's COD and online orders showed in My orders with nothing internal, and
    deleting the account was refused while they were open. The online order's invoice was issued by
    itself within a minute and downloaded as a PDF. Cancelling that order took 0.3 s, Razorpay was asked
    to refund the whole amount, and your email named the invoice to cancel. After the phone check and
    delivery, the COD order's invoice followed. A return request with a 2,400 px photo carrying a hidden
    note was stored as a 1,600 px WebP without the note. Your email came within a minute, the orders
    list showed "Return requested", and the order page showed the request with its photo. Declining
    emailed the customer the reason; a new request was accepted and recorded as a customer return.
    Deleting the account (after a fresh sign-in) ended every session and removed the account, address,
    photo and the note you had written on the customer. The customer record now reads "Deleted customer", and both orders keep their own copy.
    Screenshots are in `.local/ui-check-my-orders/`; the script leaves its test orders in
    `saree_ui_shared`.
- **Your running `pnpm dev` must be restarted:** its database client is from before these tables, so
  the new routes and the order page fail until then.
- **Not built yet:** the shop's pages came next (step 8, below); then the launch checklist (step 9).

### The shop's pages (built 30 Nov 2026)

Storefront plan step 8: the website itself, on the APIs of steps 4 to 7.
- **The look:** your admin's deep maroon and warm neutrals, with an elegant serif (Cormorant Garamond,
  free, served by the shop itself) for headings. Built phone first, and checked at 1440 and 390 px.
- **Pages:** the home page (welcome, your shop rules as promises, categories, featured sarees, new
  arrivals, a WhatsApp band), all sarees and each category (filters: price band, fabric, colour, saree
  type, occasion, in stock; sorting; page links), search, each saree's page (photos per colour or
  design, add to cart, buy now, PIN code delivery check, details, similar sarees), the cart, sign-in,
  checkout, My orders and each order, the account page, and help pages: delivery and cash on delivery,
  cancellations and returns, contact, privacy policy, terms of sale. The help pages take their amounts
  and days from your shop rules.
- **Buying:** the cart lives in the customer's browser (only which sarees and how many; prices and stock
  come fresh from the shop each time), so it works before signing in. Checkout asks for a sign-in (an
  emailed code or Google, with Cloudflare's bot check), the name and mobile number once, and an address;
  then Razorpay's payment window or cash on delivery (bot check again). An unpaid order can be paid
  later from its page; an order can be cancelled before packing; a return can be asked for with photos
  (shrunk in the browser first).
- **Search engines:** titles, descriptions and Google-readable product details (price, stock),
  `/sitemap.xml` and a `robots.txt` per app (the admin's keeps everyone out); cart, checkout, sign-in and
  account pages are not indexed. **Search** (new in the public API: `q`) matches the name, fabric,
  colour, saree type or category, every word.
- **Safety:** shop pages may load Razorpay's window and Cloudflare's bot check, nothing else from
  outside (scripts still need each page's one-time key); admin pages allow neither. Customers come back
  after signing in only to a page of the shop (never another site or an admin page). New setting
  `TURNSTILE_SITE_KEY` (public), required with `TURNSTILE_SECRET_KEY`.
- **"/" changed:** on one app for both (your `pnpm dev`), `/` is now the shop's home page and the admin
  is at `/admin`. The admin app on its own still opens the dashboard at `/`.
- **Tests:** `tests/e2e/storefront.spec.ts` (every shop page at both widths without errors or sideways
  scrolling, cart to sign-in, robots and sitemap, the shop's not-found page, the CSP per app);
  `tests/unit/store-pages.test.ts` (the address to come back to after sign-in, the cart, the list's
  address, formatting) and proxy tests; search and the sitemap in `catalog.test.ts`.
- **Checked by hand:**
  - `node .local/ui-check-store-flow.mjs` (new; 13 checks, all passed): the two apps as they will run live,
    a headless browser as the customer, Razorpay's window played by a stand-in that pays through the
    tests' fake, Cloudflare's test keys. Browse, add to cart, checkout asks to sign in, the emailed code
    signs them in and brings them back, name and address saved, a cash on delivery order placed (the
    admin app placed it, marked for your phone check), cancelled from its page, then another saree
    bought online and confirmed; My orders, the account page, signing out; no console errors, no
    sideways scrolling, nothing logged as an error by either app. Screenshots in
    `.local/ui-check-store-flow/`, desktop and phone.
  - `node .local/ui-check-store.mjs` (new): every catalog and help page at 1440 and 390 px on the
    verification server, screenshots in `.local/ui-check-store/`; only the deliberately missing saree
    answers 404.
  - `node .local/two-apps-check.mjs` (64 checks: `/` is now the shop's home page on the shop app and the
    dashboard on the admin app) and `node .local/my-orders-check.mjs` (35): all passed.
- **Before launch (for you):** have the privacy policy and terms of sale read by someone qualified; check
  the return conditions on the returns page; add your logo, category photos, good saree photos and
  descriptions, and mark some sarees as featured (operations.md, "The website").
- **Not built:** smaller ideas for later: a wishlist, product reviews, a size or blouse guide, and
  sending abandoned-cart reminders. (The launch checklist followed: step 9 below.)

### The launch review and checklist (built 30 Nov 2026)

Storefront plan step 9. Everything that can be done without your accounts is done; the rest is your
go-live checklist.
- **[docs/launch.md](docs/launch.md)** (new): the go-live steps in order, for you: the accounts you need
  (with two-step sign-in on each), email that does not land in spam, Cloudflare, the tunnel, Cloudflare
  Access for the admin, Razorpay first in test mode, trying every way of paying on the real address,
  backups and monitoring, then live keys. **[deploy/README.md](deploy/README.md)** (new): the server,
  for whoever runs it: Ubuntu, Node.js 24, PostgreSQL 18, three system users, root-only settings files,
  migrations, the two apps as systemd services, Cloudflare Tunnel, updates. Templates in `deploy/`:
  both apps' settings, both services (sandboxed), the tunnel.
- **The review:** `pnpm audit` (one moderate advisory in a database tool's library, patched: no known
  vulnerabilities now), an OWASP ASVS level 2 review area by area (admin sign-in, payments and orders,
  the database, customer accounts, the server), and an OWASP ZAP scan (free, open source; downloaded
  with your OK into `.local/zap`) of production builds of both apps. What was found is fixed, or written
  down with its reason in [security-plan.md §7](docs/security-plan.md#7-the-launch-review-30-nov-2026).
- **The main fixes, in plain words:**
  - The website app no longer holds Razorpay's key secret (it can refund money); the admin app checks
    each payment's signature instead. An unpaid order cannot be confirmed by hand. Old Razorpay messages
    replayed later change nothing.
  - A courier message only makes the shop ask the courier; it can no longer mark an order delivered (or
    its cash collected) on its own word.
  - Every website order passes the bot check (online ones too), and a customer whose unpaid orders ran
    out three times in a day cannot hold sarees with more online orders for a while.
  - Sign-in codes: a limit for the whole shop, and the admin app's sender keeps its own count, with an
    alert to you if it ever holds codes back. Unused sign-in endpoints are switched off; sessions last at
    most 30 days; the "back to where you were" link can no longer lead to another website.
  - The database itself stops a tampered-with website app from touching your sign-in limits, planting
    webhooks, or linking or changing customers it should not; and the website app refuses to start unless
    it uses its own restricted database user.
  - Email is always sent encrypted; backups refuse to run unencrypted (`--plain` on purpose only); the
    server password reset always asks for the new password; at most 20 saved addresses per customer;
    huge return photos are refused before they are opened; code emails are forgotten after 30 days.
  - The admin app can check Cloudflare Access's signed token itself (`CF_ACCESS_TEAM_DOMAIN`,
    `CF_ACCESS_AUD`): the admin stays shut even if the Access rule is ever removed by mistake.
  - Stricter browser headers: admin pages isolated from other windows; shop pages allow only Razorpay's
    payment windows.
- **New settings and refusals:** `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` (admin app, both or
  neither); the shop app now refuses `RAZORPAY_KEY_SECRET` in production; no running app accepts
  `ADMIN_PASSWORD`, `DB_ADMIN_URL` or `BACKUP_PRIVATE_KEY_FILE` (the shop app not the backup job's
  logins either); one app for both may not also have a separate shop address; S3 addresses must be
  https. **New migrations** `20261130090000` (from step 8) and `20261130120000_security_review_guards`:
  applied to `saree_dev` and `saree_ui_shared`.
- **Tests:** 796 unit (56 files, new: `cloudflare-access.test.ts`, the Access token and the admin's
  door) and 578 integration tests, 22 end-to-end; `pnpm verify` passes (1,374 tests and the build).
  New cases cover each fix: the settings refusals, the shop's Razorpay settings, the Access check in
  the proxy, the admin API and the admin sign-in, held-back code emails and their alert, the 30-day
  clean-up, the 20-address limit, oversized photos, unencrypted backups, the shop app's database user at
  start-up, signatures checked by the admin app's worker (a payment without one is never asked about),
  the mail relay rule.
- **Checked by hand:** with both apps running as they will live (production builds, the shop app as
  `saree_store` without the Razorpay key secret): `node .local/two-apps-check.mjs` 64 passed (a real
  payment confirms in 0.3 s; a forged signature changes nothing), `node .local/my-orders-check.mjs` 35
  passed, `node .local/ui-check-store-flow.mjs` 13 passed (a headless browser as the customer: COD
  order, cancel, an online payment, now through the bot check too). The ZAP scan again after the fixes
  (`node .local/zap-scan.mjs`, report in `.local/zap/reports/`): no high alerts, and no medium ones beyond
  the three accepted in security-plan.md §7; the rest are notes (redirects without a body, search words
  shown back in a form field, which React escapes). Neither app logged an error during the scan.
- **Your part:** everything in [docs/launch.md](docs/launch.md) (it needs your accounts). Restart your
  `pnpm dev` once (new database rules and settings).

### The shop's own look, and the demo catalogue (built 1 Dec 2026)

You first asked for the website to look like libas.in, then for an identity of its own: premium, calm,
nothing that reads as a copy of theirs or as a template. The Libas-like version was replaced the same day.
- **The identity:** a warm ivory page like handmade paper, ink-dark text, the shop's maroon (the admin's
  colour) for buttons, links and the few things that must stand out (savings, a chosen filter), brass
  only for fine lines; Newsreader (a serif drawn for reading on screens, with optical sizes) for titles,
  Hanken Grotesk for text; square buttons and fields, hairline rules instead of boxes and shadows. Both
  fonts are free and served by the shop itself. (The first title font, Bodoni Moda, was hard to read at
  large sizes, so it was replaced; the buttons went back from ink to the maroon.) Nothing is set in
  italics: you did not want the slanted serif, so it is not even downloaded. The shared
  pieces are in `src/components/store/ui.ts` (buttons, links, labels) and the colours in the
  `.store-root` block of `src/app/globals.css`.
- **Header and menus:** one quiet line with your shop rules, then the shop's name on the left, New in,
  Sarees, Occasions and The heirloom edit in the middle, Search, account and Cart (with the count) on the
  right. Sarees opens a full-width panel (collections, weaves, fabric, price, colours, a photo);
  Occasions opens the wedding week and every other celebration in large type. On phones, Menu opens a
  whole page of large links that open in place, then account and help. Search is one large line with
  weaves and occasions to start from. The footer is ink-dark: your name, contacts, Shop, Help, Our promise
  and About.
- **Home page:** your banners as an editorial spread (the words on the left, the photo on the right, a
  counter, a thin maroon progress line, a slow crossfade; never when a visitor prefers less motion; it
  keeps one height whatever each banner's title and line, so the page never jumps as it turns); "Woven
  across India", the collections as a numbered index with where each is woven and a large photo that
  follows the pointer; "Just off the loom" (new in); **Shop by occasion as a guide**: the wedding week
  in the order it happens (haldi, mehendi, cocktail, wedding, reception), then the year's celebrations,
  each with a line of advice and three sarees for it; the heirloom edit on ink with three featured pieces
  set off against each other; "For the other three hundred and sixty days" (everyday sarees as a short
  list beside a large photo); and "a second opinion" on WhatsApp.
- **Lists:** the collection's name large, with where it is woven above it and its description beside it;
  the collections as tabs; a slim bar that stays in view with Filter, the chosen filters (each removable)
  and Sort. **Filter** opens a panel on every screen: colours as swatches, price, weave, fabric, occasion,
  in stock; it stays open while several values are ticked (`?fabric=Organza&fabric=Linen`: either) and
  the list changes behind it. Cards: tall photos that fade to the close-up under the pointer, one word
  when it matters (New, Last few, Sold out), the price with the MRP and the saving, colour swatches.
- **Saree page:** the chosen photo large with the others as a strip beside it (swiped on phones, with a
  counter), full screen with arrows and the keyboard; beside it, staying in view: the name, price, colour
  tiles (a colour with its own photos shows only those), quantity, add to cart, buy now, the PIN code
  check, the key facts and your promises. Below, "The details" reads like a textile label: the weave,
  border and pallu, size, care and origin, and the occasions to wear it to. Then "You may also like"
  and "Recently viewed" (kept in the customer's own browser).
- **Every other page** (cart, checkout, sign-in, account, orders, help, not found) follows the same
  colours, type, buttons and fields.
- **Photos:** all 60 model photos were made again with only the background changed, to one warm ivory
  studio backdrop that matches the page (`generate-photos.mjs --restyle`; the originals are kept), so
  the lists look like one shoot; the location photos stay in the banners. Product photos are shown at
  their own 2:3 shape everywhere, framed from the top so faces and borders are never cut.
- **New in the admin: Home page banners** (sidebar, below Customer emails). Up to 8 wide pictures with a
  title, a line under it, the page the button opens (one-click choices: all sarees, new arrivals, the
  heirloom edit, a category…) and the button's words; show, hide, move up or down, edit, delete. Stored in
  the new `home_banners` table (a new upload type `banner`); a change shows on the website with the next
  request. Only pages of your own shop can be linked (checked by the database too).
- **The demo catalogue:** `pnpm demo:load` adds 60 sarees across your 11 categories (Kanjivaram,
  Banarasi, silk, bridal, organza, georgette, chiffon, cotton, handloom, linen, printed): every price band
  from ₹899 to ₹89,999, 26 colours, 20 saree types, 11 fabrics, 10 occasions, 12 featured, 10 sarees in
  2 or 3 colours, some "only a few left" and some sold out, full descriptions and details, a cover photo
  and description for each category, and the 4 home banners. It goes through the shop's own services
  (the same checks as the admin screens; the audit log shows "demo-catalogue"); their SKUs start with
  `DEMO-`. `pnpm demo:remove` takes it off the website again (archives the sarees: products are never
  deleted; deletes the banners).
- **The photos** were made with OpenAI Codex (the desktop app's own `codex`, signed in with your ChatGPT
  plan: no API key, no extra charge) by `.local/demo/generate-photos.mjs`: for each saree a model wearing
  it and a matching close-up of its weave, plus each extra colour and the 4 banners; the loader adds two
  closer crops, so most sarees show 4 photos. The originals are in `.local/demo-photos/out/` and the
  studio versions in `.local/demo-photos/studio/` (not committed: about 540 MB). The script picks up where
  it stopped if your plan's usage limit interrupts it. `pnpm demo:load -- --replace-photos` puts the
  current photos on every demo saree again.
- **The demo on another computer (2 Dec 2026):** the 141 photos the demo uses are also kept in the
  repository, compressed (`scripts/demo/photos/`, WebP at full size, 38 MB). The loader uses the
  originals when this computer has them, otherwise those copies, so after a pull the usual setup
  (operations.md, Local development) and `pnpm demo:load` show the same shop with every photo, banner and
  collection cover; checked by loading a blank database with the originals moved aside. After making new
  photos, run `node scripts/demo/export-photos.mjs` (and commit). `tests/unit/demo-photos.test.ts` keeps
  the copies complete. Your own sarees, edits and orders are in your database, never on GitHub: to move
  them, use a backup (`pnpm db:backup -- --plain`, then `pnpm db:restore`) and copy the `storage` folder.
- **Tests:** new `tests/unit/home-banners.test.ts` and `tests/integration/home-banners.test.ts` (add, edit
  with the old picture deleted, delete, order, the limit of 8, only shown banners on the website, links
  only to the shop: the database refuses others too); several values per filter, the hover photo, NEW and
  the colour dots in `catalog.test.ts` (unit and integration); the list's address in
  `store-pages.test.ts`; the weave lines, the wedding-week order and the swatches in
  `store-weaves.test.ts`; the new admin page and two more shop lists in the end-to-end tests. 813 unit
  (60 files), 596 integration (45 files) and 22 end-to-end tests pass; lint, types and formatting are
  clean; the build passes.
- **Checked by hand:** `node .local/ui-check-storefront.mjs .local/ui-check-redesign` (37 checks, all
  pass: the home page and its occasion guide, the Sarees and Occasions panels, search, a list with two
  fabrics and the filter panel staying open while a third is ticked, a saree in three colours, its photo
  viewer and details, phone 390, tablet 820, laptop 1280 and wide 1680 px without sideways scrolling, the
  admin's banners; screenshots in `.local/ui-check-redesign/`), `node .local/demo/phone-widths.mjs 360`
  (every shop page fits a 360 px phone, measured as a phone browser would zoom out) and
  `node .local/ui-check-store.mjs` (every shop page at 1440 and 390 px).
- **Your part:** restart your `pnpm dev` once (the new table). The demo is for trying the website out:
  never run `pnpm demo:load` on the live shop (it starts from its own empty database).

### Accessibility (WCAG 2.2 AA) and every screen size (checked 2 Dec 2026)

You asked for the website to pass the accessibility guidelines fully and to work on every screen.
- **The standard:** WCAG 2.2 at levels A and AA, which is what laws and large buyers ask for (level AAA
  is not meant for whole websites). The shop's pages were checked; the admin panel was not part of it.
- **How:** `node .local/a11y/wcag-audit.mjs` runs both apps from one build and goes through the whole
  shop as a visitor would: every page and state (the menus, search, filters, the photo viewer, the cart,
  signing in with an emailed code, each checkout step and its error messages, the order page and its
  cancel window, the account) at 1440 and 390 px. On each: axe-core 4.14 with every WCAG 2.0–2.2 A/AA
  rule, and the checks axe cannot do: keyboard walks forwards and backwards (a visible outline at 3:1 on
  every stop, never hidden behind the sticky header), 24 px tap targets, field edges at 3:1, autofill on
  personal fields, reflow at 320 px and at 400% zoom, WCAG's text spacing, cut-off text, the hover menus,
  the slideshow's pause, sorting keeping focus, windows closing with Escape and giving focus back, and
  the colour of every text axe could not decide, measured directly.
- **Fixed:**
  - the home slideshow moved by itself with no way to stop it: it has a pause button now;
  - a solid keyboard outline everywhere, maroon on the page and brass on the dark footer and heirloom band
    (the old one was a faint ring at 2.5:1, almost invisible on dark; product cards in rows had none);
    the header menu draws it round its words, and a control whose box or words carry the outline never
    shows the browser's own ring as well;
  - the Sarees and Occasions panels follow their button, so Tab goes straight into them; the photo viewer
    gives focus back to the photo when it closes;
  - field and tick-box edges darkened to 3:1 or more; the PIN code and search fields are outlined while
    typing, and their example words are readable;
  - contrast: the heirloom label on ink, the "Added to your cart" message (4.25:1, now 6:1), the red error
    boxes; every link inside a sentence is underlined;
  - targets of 24 px or more: menu, footer, search suggestion, breadcrumb and phone menu links, "Show
    more", "Clear all", the account icon, the messages' close button;
  - nothing is cut short with "…" any more (saree names on cards, in the cart and at checkout, collection
    descriptions, the breadcrumb, the shop's name on a 320 px phone);
  - screen readers hear the new count while filtering, the cart's quantity changes, and "15 sarees"
    instead of a bare number; the order totals' list is valid; focus stays clear of the sticky header and
    the filter bar;
  - on a phone held sideways (a short screen) the slideshow photo is shorter, so the title shows.
- **Result of the last run (the final build):** no axe violations on 64 page states; all 14 behaviour
  checks pass; 16 keyboard walks (733 stops) with a visible 3:1 outline at every stop and nothing hidden
  behind the header (some stops sit partly under it, which AA allows); no target under 24 px, no field
  edge under 3:1, no cut-off text, no sideways scrolling; 16 text-spacing checks with nothing cut off;
  454 colours axe could not decide, measured, none below the minimum. The report is in
  `.local/a11y/report-6/` (`summary.md`, screenshots).
- **Every screen size:** `node .local/a11y/responsive-sweep.mjs` checks the main pages at 19 sizes (320
  to 2560 px wide, and a phone on its side): no sideways scrolling, the header's parts never overlap,
  nothing sticks out, every photo loads. All pass. A phone on its side now sees the slideshow's title.
- **What a person must do:** a program cannot listen like a screen reader user. Before launch, try the
  shop once with NVDA (free, Windows) or TalkBack (Android): browse, sign in, buy, cancel. Cloudflare's
  bot check and Razorpay's payment window belong to them. When you add sarees, keep each photo's
  description meaningful: it is what a blind visitor hears.
- **For whoever continues:** the rules live in `src/app/globals.css` (`.store-root :focus-visible`,
  `.store-on-dark`, `scroll-padding-top`, the message colours). A control whose box shows the outline
  has `store-focus-parent`; dark sections have `store-on-dark`; labels on dark use `eyebrowOnDark`; text
  is never truncated; links in text are underlined; targets are 24 px or more. Run the audit again after
  changing the shop's look.

## 3. Decisions for the owner

All settled on 30 Nov 2026 (each the suggested option):
1. **Paused items in stock figures: settled.** Stock value and the unit totals count everything still
   on the shelf (not archived, paused items included); the low-stock and out-of-stock counts and lists
   count only items on sale (an active product and variant). Stock overview, the dashboard and the stock
   list's filters share one definition (`src/modules/inventory/inventory.scope.ts`), so "Show these
   items" lists exactly the counted ones.
2. **Turning GST registration off: settled.** The GSTIN is kept (emptying the field removes it). Tax
   invoices (orders placed with GST) always show it; plain invoices only while the business is
   registered. Worth a quick check with your CA.
3. **Restoring archived items: settled, kept as it is.** A restored saree comes back paused (check it
   before it goes on sale); a restored category comes back active and shows on the website only once it
   holds a saree on sale.
4. **COD amount after an advance: settled.** The payment window warns when the courier would still
   collect more than is due (it shows both amounts and what to do: ask the courier to change it, or
   refund the extra after delivery).
5. **The small gaps: settled.** The server now refuses what the screens deliberately do not offer:
   changing an archived saree's photos, booking a pickup for a parcel sent without a connected courier,
   and recording a payment (a failed try too) where "Record payment" is not offered.

Checked on screen with `node .local/ui-check-decisions.mjs` (7 passed: the GSTIN field with GST off and
kept on saving, the stock value counting paused items, the COD warning in Record payment; the settings
put back and the throwaway order cancelled afterwards).
6. **Cash on delivery on the website: settled on 28 Nov 2026.** You chose to call the customer before
   packing until phone codes exist (see Website checkout above). Choosing an SMS or WhatsApp code service
   later would let verified phones skip the call.
7. **Accounts to create before launch** (all free): a Cloudflare Turnstile widget for the shop's domain
   (required), and a Google Cloud OAuth client if you want "Sign in with Google"
   ([operations.md](docs/operations.md#customer-sign-in-website)). Both need the domain.
8. **Your notes on a customer who deletes their account: settled on 30 Nov 2026.** You chose to clear
   them with the rest of the customer's details (see "My orders" above).
9. **How long the admin stays signed in: settled on 30 Nov 2026.** Signed out 12 hours after signing
   in, however active (and after 12 hours without use): you sign in once each working day. It was 7 days.
10. **The courier: settled on 2 Dec 2026.** You chose **Delhivery**, signed up directly through
    Delhivery One, as the shop's courier: the admin already books with it (PIN code check, booking and
    label, pickup request, tracking updates and customer emails), it has the widest single network
    (Ecom Express joined it in 2025), and it pays cash on delivery quickly. **Shiprocket's free plan** is
    the backup (other couriers for PIN codes Delhivery does not reach, or Blue Dart for an expensive
    saree; booked on Shiprocket's site and entered as Manual), and **India Post Speed Post** reaches
    every PIN code. Once Delhivery is set up, a new shipment in the admin starts with it.
    - **Before the first parcel:** ask Delhivery for your rate card from your pickup PIN code (0.5 and
      1 kg, to your city, your state, a metro and the north-east) and confirm the volumetric rule (L × W ×
      H ÷ 5000, or ÷ 4000 on surface), the COD fee, how many days until COD money is paid, the cover for
      lost or damaged parcels (ask about expensive sarees), and the daily pickup cut-off. The steps are in
      [docs/launch.md](docs/launch.md) section 8a.
    - **You pack every parcel** (couriers only collect packed, labelled parcels): the saree folded in
      tissue (a silica gel sachet with silk or zari, zari borders folded along the work), a poly bag or
      cloth cover, then a tamper-proof courier bag (everyday sarees; Delhivery charges bags by their
      actual weight up to 1 kg) or a slim box (silk and bridal). **Box size is money:** a 35 × 25 × 5 cm
      box is billed as about 1 kg even for a 600 g saree; 30 × 20 × 4 cm stays in the 0.5 kg band
      (Delhivery's slower surface service divides by 4000: 27 × 18 × 4 cm). Weigh each parcel and
      photograph it on the scale with its label (and film the packing of an expensive saree): your proof
      against wrong weight charges and "empty parcel" claims.
    - **Settings → Parcels (built 2 Dec 2026):** once you have chosen your packaging, enter what one
      packed saree weighs and its box (length, width, height). The shipment form starts from it (each
      extra saree adds its weight and 3 cm), and the section shows what a courier bills such a parcel as,
      so a box that is too big shows at once. Until you change it: 500 g and 35 × 25 × 5 cm, as before.
      New columns on the settings row (migration `20261202090000_parcel_defaults`, admin only, held by
      `business_settings_parcel_chk`); `src/modules/settings/parcel.ts`; tests in
      `tests/unit/parcel.test.ts`, `ui-settings-form.test.ts` and `tests/integration/shop-rules.test.ts`;
      screen check `node .local/ui-check-parcels.mjs` (7 checks). **Your part:** restart your `pnpm dev`
      once (new columns).

## 4. Before going live (deployment checklist)

**Follow [docs/launch.md](docs/launch.md)** (the steps in order) with
[deploy/README.md](deploy/README.md) (the server). The notes below are the older summary, kept for
whoever runs a different set-up (a reverse proxy instead of Cloudflare Tunnel):
- HTTPS reverse proxy in front of `next start -H 127.0.0.1`; `APP_URL` = `AUTH_URL` = the public https
  address; `TRUSTED_PROXY_HOPS` matching the proxies (one nginx = 1); body size cap and request rate
  limits on `/login`, `/api/auth/` and `/api/webhooks/`.
- S3: deny public access to the `private/` prefix (shipping labels) and to bucket listing.
- The database users (`pnpm db:roles`, see operations.md); `MIGRATION_DATABASE_URL` only in a
  deploy-only file; `STORE_DATABASE_URL` only for the shop app, once there are two apps.
- A production `ADMIN_TOTP_KEY` (32 random bytes; the app will not start without it), kept with the
  backups. Then turn on two-step sign-in in Settings and store the recovery codes away from the phone.
- Online payments (optional): Razorpay live keys and the live webhook, and two-step login on the
  Razorpay Dashboard ([operations.md](docs/operations.md#online-payments-razorpay)). While one app
  serves both behind Cloudflare Access, bypass `/api/webhooks/` (Razorpay's and the courier's webhooks);
  the shop app of the two-app setup needs no bypass.
- Backups: the key pair, the bucket, the nightly job and the health check
  ([operations.md](docs/operations.md#off-site-backups)). Run `pnpm db:backup:check` once a month.
- Website checkout: the Razorpay keys on both apps and `order.paid` ticked in the Razorpay webhook; the
  admin app must be running for the website to take orders.
- Customer sign-in (shop app only): a new `BETTER_AUTH_SECRET` (never the development one),
  `TURNSTILE_SECRET_KEY`, the Google keys if wanted, and `SMTP_HOST` with `EMAIL_FROM` but no mail
  password ([operations.md](docs/operations.md#customer-sign-in-website)).
- Never deploy `.local/` (it holds development-only credentials).
- Work through the **P1 items** in [docs/security-plan.md](docs/security-plan.md) before the customer
  website or online payments go live.

## 5. Known limitations and follow-ups

Still open: the Delhivery adapter is not verified against a real account
([courier-integration.md](docs/courier-integration.md)); PDFs print Indian scripts other than Hindi as
"?" (add each script's Noto font to `assets/fonts` to change that).

**Done on 1 Dec 2026** (the owner asked to finish every pending item; their choices: cancelled orders
cancel their invoice, received returns leave sales, and the Noto fonts were downloaded with their OK):
- Unused uploads: every upload is recorded (`pending_uploads`); the admin app deletes the files of those
  still unattached after 24 hours, every hour (`src/modules/uploads`).
- Courier bookings: a repeated request answers with the shipment as it is now (booked 201, uncertain or
  still booking 202, or the same refusal).
- A PDF that cannot be produced, opened in a tab, shows a short page in plain words instead of JSON.
- Screens: focus goes somewhere sensible when a confirm window removes the button that opened it;
  Cancel looks disabled while a photo uploads; archived categories no longer look clickable.
- Invoices: a new **Orders → Invoices** page lists every invoice a page at a time (month, status,
  search, PDF links), and cancelling an order cancels its issued invoice (audited; the owner's email and
  the order page say so).
- Sales figures leave out the items of received returns (total sales, sales by day, gross profit, best
  sellers), and each COD remittance is dated on its own day (`cod_remittances`, append-only).
- PDFs embed the free Noto fonts (`assets/fonts`, SIL Open Font License): ₹ and Hindi print.
- Checked: `pnpm verify` (1,390 tests and the build), 22 end-to-end tests (the page check now visits
  Orders → Invoices), `node .local/ui-check-pending.mjs` (11 passed: the Invoices page on desktop and
  phone, a PDF and the error page, the archived row, the focus after deleting a photo, Cancel while
  uploading), and the two-apps (64), My orders (35) and store-flow (13) checks.
- New migrations `20261201090000_pending_uploads` and `20261201100000_cod_remittances` (applied to
  `saree_dev` and `saree_ui_shared`; the second also writes each past remittance as one instalment).

Notes:
- `pg` prints "client.query() when the client is already executing a query is deprecated" — it comes
  from Prisma's `@prisma/adapter-pg` transaction code (traced), not from this app; harmless on pg 8,
  check it before upgrading to pg 9.
- `x-request-id` from clients is accepted for log correlation (format-checked); ignore it if you never
  set it at the proxy.

## 6. Notes for whoever continues (including Claude)

- **Windows + Vitest**: run from a shell whose working directory uses an upper-case drive letter
  (`cd "D:/my-work/saree"`). With `d:\…` Vitest loads twice and every file fails with
  `Cannot read properties of undefined (reading 'config')`. `pnpm` exists in Git Bash, not PowerShell.
- **Claude's Bash tool collapses `\\` into `\`, even inside quoted heredocs.** Write any file content that
  contains backslashes (regexes, escapes) with the Write/Edit tools, never through the shell.
- **Memory is tight** on this machine: stop `next dev` before `pnpm build` / `pnpm test:e2e`; only one
  `next dev` can run per project folder (Next 16 lockfile). A stopped background `next dev` can leave its
  `node` process listening on the port — check with `netstat -ano`.
- **Next.js loads server modules twice** — once for `instrumentation.ts` (the email sender started at
  boot) and once for the routes. Objects shared through `globalThis` (Prisma client, SMTP transport) can
  come from the other copy, so a plain `instanceof` of an app class fails across them (Prisma's own
  error classes are fine: `@prisma/client` is an external package). Unit and integration tests load
  everything once and cannot see this; check such code in the running app (`pnpm build`, then
  `next start -p <spare port>` against `saree_ui_shared`, or the verification server).
- **Next.js removes the router's own headers** (`RSC`, `Next-Router-Prefetch`, `Next-Router-Segment-Prefetch`,
  …) and the `_rsc` parameter before `proxy.ts` runs, so the proxy cannot tell a prefetch from a page
  load; only the matcher's `missing` rules could, and those skipped the door (fixed 28 Nov 2026).
- **A full `pnpm test` shares one environment between the projects:** the integration project's global
  setup (`configureTestEnvironment`) writes its settings into `process.env` before any worker starts, so
  the unit tests inherit them. `tests/helpers/unit-setup.ts` therefore clears the customer sign-in
  settings; a unit test that passes alone (`--project unit`) can still fail in the full run if it relies
  on a setting the integration setup changes.
- **Playwright starts the e2e server before its global setup migrates `saree_e2e`.** After a schema
  change, the admin app's first worker run (15 seconds after boot) may log "table … does not exist" once;
  the next run, a minute later, is fine, and the tests are unaffected.
- **Playwright traces get slow to save on this machine** as they grow: one trace of about 1,200
  requests took three minutes to save while memory was tight (21 seconds for half as many). That is
  why the smoke test runs one test per screen width.
- **Claude's built-in browser pane must be visible** for page checks: while it is hidden,
  `requestAnimationFrame` never fires, so streamed pages stay on their loading skeleton.
- **Dropping databases from scripts and tests** (found while building the backups):
  - Use a plain `DROP DATABASE`, not `WITH (FORCE)`. As a non-superuser, FORCE is refused ("permission
    denied to terminate process") when the database's own clean-up worker (autovacuum) or a closing
    session of another user is connected. A plain DROP stops that worker itself and waits up to 5 s
    for closing sessions.
  - On Windows, `DROP DATABASE` waits for a checkpoint. Right after the full test suite, a scheduled
    checkpoint once took 55 s, so tests that drop databases get a long timeout.
- **Child processes in `scripts/db`** use `runTool` (async, output forwarded through pipes) rather than
  `spawnSync` with inherited output. With `spawnSync`, the restore check's Node process once died
  silently on Windows (exit code 0xC0000409), in about 1 of 60 runs; it did not happen again in later
  runs after the change.
- **Databases** (port 5433): `saree_dev` (real development), `saree_test` (default test DB),
  `saree_test_<area>` (parallel test runs with `TEST_DB_NAME=<area>`), `saree_e2e` (Playwright),
  `saree_ui_shared` (verification server), `saree_test_ui` (older UI check database).
- **Snapshots** (outside the repo): `C:/Users/singhritik/.saree-snapshots/phase0` (before the backend
  review), `phase1` (before the page builders), `phase2` (before this session's review and fixes).
- **Specs and version notes**: `.local/notes/` (`build-briefs-wave-a.js`, `page-briefs-wave-b.md`,
  `nextjs-16.md`, `prisma-7.md`, `authjs-v5.md`, `ui-stack.md`, `testing-tooling.md`, `delhivery-api.md`).
- **Coding conventions**: [docs/development-guide.md](docs/development-guide.md).
