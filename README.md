# Saree Shop Admin

Admin panel, REST API and PostgreSQL database for a small saree business: products and categories,
inventory with an immutable stock ledger, manual multi-channel orders, customers, payments and COD
settlements, Razorpay payment links and refunds for WhatsApp orders, shipping (manual + Delhivery adapter), invoices and packing slips, customer order emails
(confirmation, shipping, delivery, payments, refunds, returns, invoice PDF), a dashboard and business
settings — for a single administrator, with optional two-step sign-in (authenticator app codes and
recovery codes) and security alert emails to the owner.

**Stack:** Next.js 16 (App Router) · React 19 · TypeScript (strict) · Tailwind CSS 4 + shadcn/ui ·
TanStack Query/Table · React Hook Form + Zod · Prisma 7 + PostgreSQL · Auth.js v5 (credentials,
Argon2id, TOTP two-step sign-in) · Nodemailer (SMTP) · Vitest · Playwright.

**Status:** the MVP is complete and verified (lint, typecheck, unit, PostgreSQL integration and
Playwright end-to-end tests, production build). See **[NEXT_STEPS.md](NEXT_STEPS.md)** for the handover:
what was checked, the decisions still open for the owner, and the deployment checklist.

## Quick start (local)

```bash
corepack enable pnpm           # once
pnpm install
pnpm db:local:init             # project-local PostgreSQL on :5433, its four database users + .env URLs
node -e "console.log('AUTH_SECRET=\"'+require('crypto').randomBytes(48).toString('base64url')+'\"')" >> .env
node -e "console.log('ADMIN_TOTP_KEY=\"'+require('crypto').randomBytes(32).toString('base64url')+'\"')" >> .env
pnpm db:deploy && pnpm db:seed
pnpm admin:init                # create the administrator
pnpm dev                       # → http://localhost:3000 (the shop; the admin is at /admin)
```

Using your own PostgreSQL instead? Copy `.env.example` to `.env` and set `DATABASE_URL`,
`TEST_DATABASE_URL` and `E2E_DATABASE_URL`, or create the separate database users with `pnpm db:roles`
(see [operations.md](docs/operations.md#database-users)).

## Scripts

| Command | Purpose |
| --- | --- |
| `pnpm dev` / `pnpm build` / `pnpm start` | Run / build / serve the app |
| `pnpm lint`, `pnpm typecheck`, `pnpm format` | Quality checks |
| `pnpm test` (`test:unit`, `test:integration`) | Vitest (integration tests use the PostgreSQL test database) |
| `pnpm test:e2e` | Playwright end-to-end tests (uses `E2E_DATABASE_URL`) |
| `pnpm verify` | lint + typecheck + tests + production build |
| `pnpm db:deploy` / `db:migrate` / `db:seed` / `db:studio` | Prisma migrations (as the table owner, then the rights), seed, studio |
| `pnpm db:roles` / `db:grants` | Create the four database users on a server / re-apply their rights |
| `pnpm db:backup [-- --plain]` / `db:restore` | Backup with pg_dump as the read-only user, encrypted and copied off-site once set up (without a key only with `--plain`) / restore (plain or encrypted) |
| `pnpm db:backup:key` / `db:backup:check` | Make the backup key pair (on your computer) / the monthly restore test |
| `pnpm db:local:init/start/stop/status` | Project-local PostgreSQL cluster |
| `pnpm admin:init [--reset-password \| --disable-two-step]` | Create the single admin / reset its password (always typed in) / turn two-step sign-in off (phone and recovery codes lost) |
| `pnpm demo:load [-- --refresh-photos \| --replace-photos]` / `pnpm demo:remove` | Add the demo catalogue (60 sarees in the 11 categories, photos, colours, home banners; SKUs `DEMO-…`) through the shop's own services / take it off the website again (archives the sarees, deletes the banners). Photos come from `.local/demo-photos/studio` and `.local/demo-photos/out` when present (made with OpenAI Codex by `.local/demo/generate-photos.mjs`), else from the compressed copies kept in `scripts/demo/photos` (so a fresh clone gets the same demo; refresh them with `node scripts/demo/export-photos.mjs`); `--refresh-photos` swaps the cards for photos made since, `--replace-photos` puts every photo on again. For trying the website out, never on the live shop |

## Documentation

- [Architecture](docs/architecture.md) — modules, request lifecycle, conventions, security
- [Database](docs/database.md) — ERD, tables, integrity constraints
- [Business lifecycles](docs/lifecycles.md) — order, inventory, payment, shipping, returns
- [API reference](docs/api.md) — `/api/v1` endpoints, and the website's public catalog and customer APIs
- [Development guide](docs/development-guide.md) — coding conventions for contributors
- [Going live](docs/launch.md) — the launch checklist, in order; the server set-up is in
  [deploy/README.md](deploy/README.md)
- [Security plan](docs/security-plan.md) — the defences, the launch review and its accepted risks
- [Operations](docs/operations.md) — local & production setup, online payments (Razorpay), backups and
  restore
- [Courier integration](docs/courier-integration.md) — Delhivery adapter and how to add couriers
- [Roadmap](docs/roadmap.md)
- Original requirements: [project.md](project.md)

## Known limitations

- The **Delhivery adapter is implemented from the official documentation but not yet verified against
  a live account** (no credentials were available). The manual shipping workflow is fully functional;
  see the verification checklist in [courier-integration.md](docs/courier-integration.md).
- PDFs embed the free Noto fonts (`assets/fonts`): amounts print with ₹, and Hindi (Devanagari) prints;
  other Indian scripts print as "?" until their Noto font is added.
- GST is calculated on goods only (prices are GST-inclusive); shipping charges carry no separate GST.
