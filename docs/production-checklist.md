# Production checklist (Railway)

Where the live setup stands and everything left before real customers. Last checked: **3 Dec 2026**.
Tick items as they are done. To pick this up again, ask Claude to "continue the production checklist in
docs/production-checklist.md".

The general launch guide is [launch.md](launch.md) (written for one server of your own); this page is
the same list for the Railway setup actually in use.

## Where everything runs

| What | Where |
| --- | --- |
| Hosting | Railway project **nam-fas**, region Southeast Asia (Singapore), environment `production` |
| Website (shop app) | service `shop`, temporary address https://shop-production-8011cdd2.up.railway.app |
| Admin | service `admin`, temporary address https://admin-production-77ea639a.up.railway.app |
| Database | service `Postgres-HRKt` (PostgreSQL 18), private network only (`postgres-hrkt.railway.internal`) |
| Database changes | service `migrate`: runs `pnpm db:deploy` after a push that changes `prisma/` or `scripts/db/`, then sleeps |
| Backups | service `backup`: cron `30 21 * * *` (03:00 India time), image `deploy/railway/backup.Dockerfile` |
| Photos | Cloudflare R2 bucket `nam-fas-media` (Asia-Pacific), public for now at `https://pub-3d417d7a017e4049ae81a47b9c1e9347.r2.dev` |
| Backup copies | Cloudflare R2 bucket `nam-fas-backups` (private; lock rules: `daily/` 30 days, `monthly/` 365 days) |
| Bot check | Cloudflare Turnstile widget "nam-fas website" |
| Code | GitHub `rtksng/nam-fas` (private), branch `main`: every push deploys (while a Railway plan is active) |

Railway and Cloudflare names avoid the shop's product word on purpose: keep new resources named
`nam-fas…`.

**Where the secrets are:** in each Railway service's variables, and in the owner's password manager (the
admin's `ADMIN_TOTP_KEY`, the four database addresses from `roles.env`, and the backup **private** key
`AGE-SECRET-KEY-PQ-1…`). Never in this repository or a chat.

## Done and checked

- [x] Website, admin and database running in Singapore; both apps answer `/api/health` with the database
      reachable; the website refuses admin pages; security headers (CSP, HSTS) on; admin pages `noindex`.
- [x] Database private: its internet entrance was closed after setup; the four database users
      (`docs/operations.md#database-users`) and every migration are in place.
- [x] Photos stored in R2; the 60-saree demo catalogue and 4 banners loaded (SKUs `DEMO-…`).
- [x] Nightly encrypted backup: first run copied `daily/` and `monthly/`, and `pnpm db:backup:check`
      restored it on the owner's computer.
- [x] Razorpay **test** keys on both apps (admin: key id, secret, webhook secret; shop: key id, webhook
      secret); the admin's calls to Razorpay succeed. Webhook created in Razorpay pointing at
      `/api/webhooks/razorpay` on the website.
- [x] Admin login created; two-step sign-in turned on.
- [x] Email settings (Gmail) are on the admin; they start working once Railway allows email (Pro).

## 1. Blocking now

- [ ] **Choose a Railway plan.** The trial expired on 3 Dec 2026: new pushes do not deploy, and Railway
      may stop the apps. The owner plans **Pro** ($20 a month, which includes $20 of usage).
- [ ] **Email works only on Railway Pro** (lower plans block outgoing SMTP). Until then: no sign-in codes
      (customers cannot sign in or check out), no order emails, no admin security alerts. After Pro:
      redeploy `admin` and `shop`, then try a sign-in code.

## 2. Needs a domain (before real customers)

- [ ] Buy a domain and add it to Cloudflare.
- [ ] Custom domains on Railway: `www.` → `shop` (DNS only), `admin.` → `admin` (proxied, SSL/TLS
      **Full**, not Full strict); update `APP_URL`, `AUTH_URL`, `STORE_URL` on both apps; add the domain to
      the Turnstile widget; move the Razorpay webhook to the new address.
- [ ] **Cloudflare Access in front of the admin** (Zero Trust, free): today the admin is on a public
      address with only the password and the two-step code, while
      [security-plan.md](security-plan.md) assumes Access in front. Then `CF_ACCESS_TEAM_DOMAIN`,
      `CF_ACCESS_AUD` and `TRUST_CF_CONNECTING_IP=true` on the admin.
- [ ] **Photos on your own address** (`images.<domain>` on the R2 bucket), turn the `r2.dev` address off,
      and add a Cloudflare rule blocking `/private/*`. **Must be done before shipping starts:** courier
      labels are stored under `private/labels/` in the same bucket, and the `r2.dev` address makes the
      whole bucket public.
- [ ] Optional: email from your own address (`orders@<domain>`, with SPF, DKIM and DMARC records).

## 3. Payments (Razorpay)

- [ ] Admin → Settings → Online payments shows test keys and "webhook set up".
- [ ] Full test run (after email works): cash on delivery; UPI `success@razorpay`; card with OTP;
      netbanking; wallet; closing the window without paying ("Pay now" later, cancelled after the hold
      time); a refund from the admin.
- [ ] KYC done → **live** keys and a new **live** webhook (its own secret), on the domain's address.
      Optional with Pro: lock the keys to Railway's static outbound IP.

## 4. Shipping (Delhivery)

- [ ] Delhivery One account: KYC, pickup address registered as a warehouse, wallet topped up.
- [ ] Staging first ([courier-integration.md](courier-integration.md)): the adapter was built from
      Delhivery's documents and has never met a real account.
- [ ] Scan Push (tracking): email Delhivery `https://www.<domain>/api/webhooks/courier/delhivery` and the
      `x-delhivery-webhook-token` value.
- [ ] Production token and `DELHIVERY_BASE_URL=https://track.delhivery.com`.

## 5. Shop setup in the admin

- [ ] Settings → Business profile (name, logo, phone, WhatsApp, email), Addresses, Tax & invoices
      (GSTIN, state), Shop rules (cash on delivery limits, unpaid hold time, return window, delivery
      charges).
- [ ] Real products and photos; then remove the demo catalogue (a one-off Railway job running
      `pnpm demo:remove`).
- [ ] Privacy policy and terms read by someone qualified; ask a CA about GST registration.
- [ ] Optional: "Sign in with Google" (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` on the shop app;
      redirect `https://www.<domain>/api/customer/auth/callback/google`).

## 6. Monitoring

- [ ] healthchecks.io (free) for the nightly backup: `BACKUP_HEALTHCHECK_URL` on the `backup` service.
- [ ] UptimeRobot (free) on `https://www.<domain>/api/health` every 5 minutes.
- [ ] Monthly restore check: download a backup from `nam-fas-backups` and run `pnpm db:backup:check`.
- [ ] Optional with Pro: Railway's own database backups as a second layer.

## 7. Security housekeeping

- [ ] Two-step sign-in on Railway, Cloudflare, GitHub, Razorpay, Google (Gmail) and Delhivery.
- [ ] The admin's recovery codes kept on paper or in the password manager.
- [ ] Confirm the two remote shell (SSH) sessions into the `shop` service on 3 Dec 2026 at 14:16 India
      time were the owner's; if not, rotate the keys.

## 8. Launch day

- [ ] Cancel the test orders.
- [ ] Razorpay live, Delhivery production; one small real payment, then refund it.
- [ ] Google Search Console: add the site and submit `https://www.<domain>/sitemap.xml`.
- [ ] Open the shop.

## Settings still missing for production

| App | Add or change | When |
| --- | --- | --- |
| admin | `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `TRUST_CF_CONNECTING_IP=true` | Domain + Access |
| admin | `APP_URL`, `AUTH_URL`, `STORE_URL` → the domain | Domain |
| admin | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` → live | Launch |
| admin | `DELHIVERY_API_TOKEN`, `DELHIVERY_BASE_URL`, `DELHIVERY_PICKUP_LOCATION`, `DELHIVERY_WEBHOOK_SECRET` | Delhivery |
| admin | `S3_PUBLIC_BASE_URL` → `https://images.<domain>` | Domain |
| admin | Optional: `EMAIL_REPLY_TO`; domain email settings | Any time |
| shop | `STORE_URL`, `APP_URL` → the domain | Domain |
| shop | `RAZORPAY_KEY_ID`, `RAZORPAY_WEBHOOK_SECRET` → live | Launch |
| shop | `DELHIVERY_WEBHOOK_SECRET`, `S3_PUBLIC_BASE_URL` | Delhivery / domain |
| shop | Optional: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Any time |
| backup | Optional: `BACKUP_HEALTHCHECK_URL` | Any time |
| Outside the apps | Turnstile hostname; R2 custom domain and `/private/*` rule; Access app; DNS and SSL; Razorpay live webhook | Domain / launch |

## Expected monthly cost

Railway Pro $20 (includes $20 of usage); a domain about ₹500–1,200 a year; Cloudflare (R2, Turnstile,
Zero Trust), healthchecks.io and UptimeRobot on their free plans.

**Order that unblocks the most:** Railway plan → domain → Cloudflare Access and the photo address → full
test run → Razorpay live and Delhivery → launch.
