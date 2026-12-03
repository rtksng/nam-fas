# Going live: the launch checklist

Everything to do, in order, to open the shop to customers. Most steps are for you (the owner): they
need accounts in your name. The server steps are for whoever runs your server, in
[deploy/README.md](../deploy/README.md). Every tool here is free (or the free plan of a service).

> **The live setup runs on Railway** (since 3 Dec 2026): [production-checklist.md](production-checklist.md)
> says where it stands and what is left, step by step.

Tick each box. Nothing in step 9 should be skipped: it is where the real payment windows are tried.

## 0. The accounts you need (in your own name)

Turn on two-step sign-in for **every one** of these: whoever gets into one of them could take your
domain, your money or your customers' details.

- [ ] **A domain** (e.g. `yourshop.in`) from any registrar.
- [ ] **Cloudflare** (free plan): your domain's DNS, the tunnel to the server, Cloudflare Access for the
      admin, and Turnstile (the bot check). Move the domain's name servers to Cloudflare.
- [ ] **Razorpay**, fully activated (KYC done) for live payments. Razorpay checks that the website has
      the contact, privacy, terms, delivery and returns pages: the shop has all of them.
- [ ] **A mail account on your domain** for sending (Zoho Mail, Google Workspace, or any provider that
      gives you SMTP), e.g. `orders@yourshop.in`.
- [ ] **Delhivery One**, the shop's courier (free to join): KYC, your pickup address registered as a
      warehouse, the wallet topped up. Optional backup: a free **Shiprocket** account. See section 8a.
- [ ] **A server** (Ubuntu 24.04, 2 CPUs, 4 GB) from any provider, ideally in Mumbai.
- [ ] **Backup storage**: Cloudflare R2 or Backblaze B2 ([docs/operations.md#off-site-backups](operations.md#off-site-backups)).
- [ ] **healthchecks.io** (tells you when backups stop) and an uptime monitor such as UptimeRobot (tells
      you when the website stops).
- [ ] Optional: **Google Cloud** for "Sign in with Google".

## 1. The server

- [ ] The person who runs your server follows [deploy/README.md](../deploy/README.md) steps 1–8: the
      server, the database and its users, the code, the two settings files, the first admin, and the
      two apps running. Both health checks answer `"ok"`.
- [ ] Give them the values for the settings files as you get them in the steps below (never by plain
      email or chat if you can avoid it: a password manager's sharing, or type them in yourself).

## 2. Email that arrives (not in spam)

- [ ] In your mail provider, get the **SMTP settings** (host, port 465 or 587, user, password or app
      password). The shop always encrypts the connection; a provider without encryption is refused.
- [ ] In Cloudflare DNS, add the records your mail provider gives you: **SPF**, **DKIM** and a **DMARC**
      record (start with `v=DMARC1; p=none; rua=mailto:<your email>`; later `p=quarantine`).
- [ ] The admin app's settings: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`,
      `EMAIL_FROM` (on your domain) and `EMAIL_REPLY_TO`. The shop app gets `SMTP_HOST` and `EMAIL_FROM`
      only (no password): it only queues sign-in codes.
- [ ] After the admin is online (step 5): Customer emails → **Send test email** to a Gmail address, and check it
      lands in the inbox.

## 3. Cloudflare basics

- [ ] SSL/TLS → Edge Certificates: **Always Use HTTPS** on, **Minimum TLS Version** 1.2.
- [ ] **Do not turn on Bot Fight Mode**: it challenges Razorpay's and the courier's webhooks, and
      payments would stop being confirmed automatically. The shop has its own bot check where it matters.
- [ ] **Never add a "Cache Everything" rule** for the website: pages carry a one-time security code and
      customers' own details. Cloudflare's normal caching (images, scripts) is right as it is.
- [ ] **Turnstile** → Add widget: domain `www.<domain>`, mode **Managed**. Put the site key in the shop
      app's `TURNSTILE_SITE_KEY` and the secret key in its `TURNSTILE_SECRET_KEY`.

## 4. Cloudflare Tunnel (no open ports)

- [ ] The person who runs your server follows [deploy/README.md](../deploy/README.md) step 9 **up to**
      "route dns": the tunnel exists, but the admin address is not routed yet.

## 5. Cloudflare Access: only you reach the admin

Do this **before** `admin.<domain>` is routed.

- [ ] Zero Trust (Cloudflare dashboard) → Access → Applications → **Add an application** → Self-hosted.
      Domain: `admin.<domain>` (the whole subdomain, no path). Session duration: 24 hours.
- [ ] Policy: **Allow**, Include → **Emails** → your own email address (add a second person only if they
      truly need the admin). Sign-in method: the one-time PIN by email, or Google.
- [ ] No "Bypass" rule of any kind on `admin.<domain>`: webhooks go to `www.`, never to the admin.
- [ ] Copy the application's **Audience (AUD) tag** and your **team domain**
      (`https://<team>.cloudflareaccess.com`, under Zero Trust → Settings). They go in the admin app's
      `CF_ACCESS_AUD` and `CF_ACCESS_TEAM_DOMAIN`: the admin app then also checks Cloudflare's signature
      on every request, so the admin stays shut even if this policy were ever removed by mistake.
- [ ] Now route both addresses (deploy/README.md step 9, the rest).
- [ ] Check: open `https://admin.<domain>` in a private window. Cloudflare's sign-in page must come
      first, and only then the shop's admin sign-in.

## 6. The admin, made safe

- [ ] Sign in to the admin, then Settings → **Two-step sign-in**: turn it on (an authenticator app) and
      keep the **recovery codes** on paper or in a password manager, away from the computer.
- [ ] Check that the security alert emails reach you (a sign-in from a new browser sends one).
- [ ] Settings → **Business profile** (name, logo, phone, WhatsApp and email: the website's footer and
      contact page show them), **Addresses**, and **Tax & invoices** (GSTIN and state: invoices need them).
- [ ] Settings → Shop rules: cash on delivery limits, how long an unpaid order is held, the return window,
      delivery charges. The website's help pages follow these rules by themselves.
- [ ] Have the **privacy policy** and **terms of sale** read by someone qualified (see
      [docs/operations.md#the-website-shop-pages](operations.md#the-website-shop-pages)).
- [ ] Products: photos, descriptions, prices, stock, the "featured" switch for the home page.

## 7. Customer sign-in

- [ ] The shop app's `BETTER_AUTH_SECRET` (48 random bytes; never the admin's secret).
- [ ] Optional, "Sign in with Google": in Google Cloud, an OAuth consent screen (your shop's name, your
      privacy policy link) and an OAuth client of type **Web application** with the redirect address
      `https://www.<domain>/api/customer/auth/callback/google`. Its id and secret go in the shop app's
      `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
      ([docs/operations.md#customer-sign-in-website](operations.md#customer-sign-in-website)).

## 8. Razorpay: first in test mode

Start with **test keys** (`rzp_test_…`) on the real website, so every way of paying can be tried
without real money.

- [ ] Razorpay Dashboard (test mode) → Account & Settings → API keys: the key id goes in **both** apps'
      `RAZORPAY_KEY_ID`; the key secret in the **admin app only** (`RAZORPAY_KEY_SECRET`: the shop app
      refuses to start with it, as it can refund money).
- [ ] Webhooks → Add: `https://www.<domain>/api/webhooks/razorpay`, a 32+ character secret (the same
      `RAZORPAY_WEBHOOK_SECRET` in both apps), and the events listed in
      [docs/operations.md#online-payments-razorpay](operations.md#online-payments-razorpay).
- [ ] Restart both apps. Admin → Settings → Online payments says Razorpay is connected with test keys,
      and that the webhook is set up.

## 8a. Delhivery: first on its test system

The admin's Delhivery connection was built from Delhivery's documents but has never met a real account,
so it is tried on Delhivery's test system (staging) first. Details: [courier-integration.md](courier-integration.md).

- [ ] Your rate card: from your pickup PIN code, 0.5 and 1 kg parcels to your city, your state, a metro
      and the north-east, prepaid and cash on delivery. Confirm the volumetric rule (÷ 5000, or ÷ 4000 on
      surface), the COD fee, the days until COD money is paid, the cover for lost or damaged parcels
      (expensive sarees), and the daily pickup cut-off.
- [ ] Ask Delhivery for **staging** API access. Delhivery One → Settings → API Setup gives the token. The
      admin app's settings: `DELHIVERY_API_TOKEN`, `DELHIVERY_BASE_URL=https://staging-express.delhivery.com`,
      `DELHIVERY_PICKUP_LOCATION` (the warehouse name **exactly** as registered) and a 32+ character
      `DELHIVERY_WEBHOOK_SECRET`. The token goes in the **admin app only**; never send it by chat or email.
- [ ] Restart the admin app and run the staging checklist at the end of
      [courier-integration.md](courier-integration.md): a prepaid and a COD test parcel, label, cancel,
      tracking.
- [ ] Tracking updates (Scan Push): email `lastmile-integration@delhivery.com` the address
      `https://www.<domain>/api/webhooks/courier/delhivery`, the header `x-delhivery-webhook-token` and its
      value (your `DELHIVERY_WEBHOOK_SECRET`). They take 5–6 working days and test with live parcels.

## 9. Try everything, as a customer would (phone and computer)

These matter most this time: the website's security settings for Razorpay's payment window changed in
the launch review, so each way of paying must be seen working on the real address.

- [ ] Browse, search, filter; add to cart; the PIN code delivery check.
- [ ] Sign in with an emailed code (check the email arrives within a minute), and with Google if set up.
- [ ] Add an address; order with **cash on delivery**; cancel it from My orders.
- [ ] Order and **pay online** with each of Razorpay's test methods: a **card with 3-D Secure** (the
      bank's OTP page must open and return to the shop), **netbanking** (the test bank's page),
      **UPI** (`success@razorpay`), and a **wallet**. Each order must turn "Confirmed" by itself and
      send its emails.
- [ ] Close Razorpay's window without paying: the order waits, "Pay now" in My orders works, and it is
      cancelled by itself when the hold time ends.
- [ ] In the admin: confirm the phone check of a COD order, pack, ship with Delhivery (book, print the
      label, request the pickup), deliver; the invoice downloads in My orders; a return request with a
      photo reaches you and can be accepted.
- [ ] Refund an online test order from the admin: the refund shows in Razorpay and on the order.
- [ ] Free outside checks: [securityheaders.com](https://securityheaders.com) for `www.` (grade A) and
      [SSL Labs](https://www.ssllabs.com/ssltest/) for both addresses (grade A).
- [ ] Optional: ZAP's **baseline** (passive) scan against `https://www.<domain>`. Never run an active
      scan against the live shop.

## 10. Backups and monitoring

- [ ] Encrypted off-site backups, set up and tried, **before the first real order**:
      [docs/operations.md#off-site-backups](operations.md#off-site-backups). The private key stays on
      your own computer and one more safe place, never on the server.
- [ ] One restore check on your computer (`pnpm db:backup:check`), then every month.
- [ ] Uptime monitor on `https://www.<domain>/api/health` every 5 minutes, emailing you.
- [ ] healthchecks.io for the nightly backup (it emails you when a backup fails or stops).

## 11. Go live

- [ ] Cancel the test orders from step 9 in the admin.
- [ ] Razorpay: switch to **live mode**, make the live key and the **live** webhook (live and test have
      separate webhooks and secrets), put them in the settings files as in step 8, restart both apps.
- [ ] Delhivery: the **production** token and `DELHIVERY_BASE_URL=https://track.delhivery.com` in the admin
      app's settings, restart it, and book your first real parcel.
      Admin → Settings → Online payments says Razorpay is connected with live keys.
- [ ] One real payment of a small amount with your own card or UPI, then refund it from the admin.
- [ ] Google Search Console: add `https://www.<domain>` and submit `https://www.<domain>/sitemap.xml`.
- [ ] Open the shop.

## After launch

- Read the security alert emails when they come; they never contain links, so sign in the usual way.
- Monthly: the restore check; look at Settings → Online payments for the daily Razorpay check.
- Keep the server updated (it installs security updates by itself; the person who runs it updates the
  shop as in deploy/README.md, "Updating to a new version").
- If someone who had access leaves: change the admin password (Settings → Security; that signs out
  every device), remove them from Cloudflare Access, and change any secret they could have seen.
