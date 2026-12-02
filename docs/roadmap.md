# Implementation roadmap

| Phase | Scope | Deliverables | Status |
| --- | --- | --- | --- |
| 1. Foundation | Next.js 16 app, TypeScript strict, Tailwind 4 + shadcn/ui, Prisma 7 + PostgreSQL, env validation, error handling, logging, API wrapper, Auth.js admin authentication, security headers | `prisma/schema.prisma`, initial + integrity migrations, `scripts/init-admin.ts`, `src/lib/*`, `src/proxy.ts`, login page | Done |
| 2. Products & inventory | Categories, products, variants, images (uploads + storage abstraction), inventory buckets, adjustments, movement ledger | `modules/{categories,products,inventory}`, `/api/v1/{categories,products,uploads,inventory}`, admin pages | Done |
| 3. Customers & orders | Customers + duplicate detection, manual order creation, order lifecycle with reservations, returns, payments (records, refunds, voids, status derivation) | `modules/{customers,orders,payments}`, `/api/v1/{customers,orders,payments}`, order pages | Done |
| 4. Shipping & billing | Provider interface, manual provider, Delhivery adapter (credential-gated), tracking events, webhooks, COD settlement, RTO handling, invoices, packing slips, labels | `modules/{shipping,invoices}`, `/api/v1/{shipping,invoices}`, order detail panels | Done |
| 5. Dashboard & settings | Metrics from live data, sales chart, low-stock alerts, best sellers, business settings, audit logging | `modules/{dashboard,settings,audit}`, dashboard + settings pages | Done |
| 6. Testing & readiness | Unit tests (pricing, totals, transitions, payment status, mapping), PostgreSQL integration tests (inventory concurrency, orders, payments, shipping/webhooks, invoices, auth), Playwright e2e, security review, lint/typecheck/build, documentation | `tests/**`, `docs/**`, README | Done |
| 7. Customer emails (added after the MVP) | Order emails through SMTP (Nodemailer): outbox in the same transaction, sent right after the response, background sender with retries, admin log, per-type switches and previews | `modules/notifications`, `lib/email`, `/api/v1/emails`, `/admin/emails` | Done (27 Nov 2026) |

All six phases are complete (27 Nov 2026). Before going live, work through the deployment checklist
in [operations.md](operations.md) and the open decisions in [NEXT_STEPS.md](../NEXT_STEPS.md).

## Next, after the MVP
- Verify the Delhivery adapter against a real account (see [courier-integration.md](courier-integration.md)).
- A scheduled clean-up of uploaded images that were never attached (cancelled dialogs, failed attaches).
- Courier bookings: make a replayed request return the shipment's real state (the UI already renews
  its request key after a rejection).
- PDF links: show a small HTML error page instead of JSON when a PDF cannot be produced.
- Shared UI polish: return focus after a confirm dialog removes its trigger, a disabled state for
  Cancel during uploads, non-clickable archived table rows.

## Definition of done (per module)
- Zod validation for every input; business rules in services; thin route handlers.
- All writes in transactions; critical POSTs idempotent; audit entries for critical actions.
- No mock data or placeholder endpoints; everything reads/writes PostgreSQL.
- Unit tests for pure rules; integration tests for transactional behaviour.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` pass.

## Out of scope (MVP)
Storefront, customer accounts, multiple admins/RBAC, multiple warehouses, suppliers/purchase
orders, coupons, loyalty, payment gateways, WhatsApp automation, accounting, automatic courier
selection, a general background-job system (only the customer-email sender and the Razorpay worker
exist).

## Next phase (planned 27 Nov 2026)
The customer website (public and customer APIs, customer sign-in with Better Auth), Razorpay payments
(website checkout, payment links for WhatsApp orders, refunds) and security hardening for the whole
system are planned in [storefront-plan.md](storefront-plan.md) and [security-plan.md](security-plan.md):
build steps, groundwork in the existing code, and the decisions the owner still has to make.

Done so far (28 Nov 2026): the shop rules with the COD fee line (step 1); Razorpay payment links and
refunds for admin orders (step 2), with its webhook and background worker; the groundwork for two apps
(step 3); the public catalog API (step 4); customer sign-in with the profile and address book
(step 5); and the website checkout: cash on delivery and online payment through Razorpay (step 6).

Done 29 Nov 2026: "My orders" (step 7): the customer's order list and details with tracking, cancelling
(online payments refunded by themselves), return requests with photos that the owner accepts or
declines, invoice download with automatic invoices, and account deletion.

Done 30 Nov 2026: the shop's pages (step 8): home, catalog with filters and search, product pages,
cart, sign-in, checkout (Razorpay or cash on delivery), My orders, the account page, and the help and
policy pages.

Done 30 Nov 2026: the launch review and checklist (step 9): a dependency audit, an OWASP ASVS level 2
review and a ZAP scan, with every finding fixed or written down
([security-plan.md §7](security-plan.md#7-the-launch-review-30-nov-2026)); the owner's go-live steps in
[launch.md](launch.md) and the server set-up in [deploy/README.md](../deploy/README.md). What is left
needs the owner's accounts (domain, Cloudflare, Razorpay live keys, mail, backup storage).
