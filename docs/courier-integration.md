# Courier integration

The shipping module talks to couriers only through `ShippingProviderAdapter`
(`src/modules/shipping/providers/types.ts`). Two adapters exist:

| Provider | Status | Capabilities |
| --- | --- | --- |
| **Manual** (`MANUAL`) | Always available — the default | Admin records courier name, AWB, tracking URL, costs and status updates; a printable label is generated locally |
| **Delhivery** (`DELHIVERY`) | Implemented from Delhivery's official B2C API docs; **enabled only when credentials are configured**; **not yet verified against a live/staging Delhivery account** | Serviceability, booking (AWB), cancellation, tracking sync, label PDF, pickup request, Scan Push webhook |

Delhivery is the shop's chosen courier (the owner's decision, 2 Dec 2026): once it is configured, the
admin's "Create shipment" form starts with it (`preferredShippingProvider`); Manual stays one click away
for other couriers (the owner's backups: Shiprocket's free plan and India Post Speed Post).

> ⚠️ **Pending integration verification.** No Delhivery API credentials were available during
> development, so the Delhivery adapter has been exercised only with unit tests that simulate the
> documented responses. Before using it in production, run the checklist at the end of this page
> against the Delhivery **staging** environment. Until then, use the manual provider (fully functional).

## Configuration (`.env`)

| Variable | Purpose |
| --- | --- |
| `DELHIVERY_API_TOKEN` | API token from Delhivery One → Settings → API Setup (one per environment; never commit it) |
| `DELHIVERY_BASE_URL` | `https://staging-express.delhivery.com` (staging) or `https://track.delhivery.com` (production) |
| `DELHIVERY_PICKUP_LOCATION` | The **exact** registered warehouse name (case and spaces matter) |
| `DELHIVERY_WEBHOOK_SECRET` | The header value you give Delhivery for Scan Push authentication |
| `COURIER_HTTP_TIMEOUT_MS` | Per-request timeout (default 15000; booking uses 30 s, labels 90 s) |

Credentials stay on the server (environment variables). They are never stored in the database, never
sent to the browser and never logged. `GET /api/v1/shipping/providers` only reports whether a provider
is configured.

## Endpoints used (Delhivery B2C)

| Operation | Request |
| --- | --- |
| Serviceability | `GET /c/api/pin-codes/json/?filter_codes=<pin>` — empty `delivery_codes` = not serviceable; `remarks: "Embargo"` = temporarily unavailable |
| Create shipment | `POST /api/cmu/create.json`, body `format=json&data=<json>`; `order` = our shipment id; weight in grams, dimensions in cm; values stripped of `& # % ; \` |
| Find by reference | `GET /api/v1/packages/json/?ref_ids=<shipment id>` (reconciliation) |
| Cancel | `POST /api/p/edit` `{"waybill":"…","cancellation":"true"}` (before dispatch) |
| Track | `GET /api/v1/packages/json/?waybill=<awb>` |
| Label | `GET /api/p/packing_slip?wbns=<awb>&pdf=true&pdf_size=4R` → PDF link (downloaded and stored privately) |
| Pickup | `POST /fm/request/new/` `{pickup_time, pickup_date, pickup_location, expected_package_count}` |

Authentication header: `Authorization: Token <DELHIVERY_API_TOKEN>`.

## Status normalization

Delhivery `StatusType/Status` (+ NSL code) → our `ShipmentStatus` (`mapDelhiveryStatus`):

| Delhivery | Ours |
| --- | --- |
| UD/Manifested | BOOKED |
| UD/Not Picked | READY_FOR_PICKUP |
| UD/In Transit, UD/Pending | IN_TRANSIT (UD/Pending with an NDR code → DELIVERY_FAILED) |
| UD/Dispatched | OUT_FOR_DELIVERY |
| DL/Delivered | DELIVERED |
| RT/* | RTO_IN_TRANSIT |
| DL/RTO | RTO_DELIVERED |
| CN/* | CANCELLED |
| anything else (e.g. LOST) | stored as an event for review, status not changed |

Delhivery timestamps have no offset and are interpreted as IST.

## Reliability rules

- Courier calls run **outside** database transactions. Booking is two-phase: the shipment row is
  committed as PENDING first, the API is called, and the result is applied in a new transaction.
- Failures are classified: **rejected** (definite — shown to the admin, shipment cancelled so a new one
  can be created), **duplicate** (Delhivery already has our reference — reconcile), **uncertain**
  (timeout/5xx — `booking_uncertain = true`; another booking is blocked until **Reconcile** looks the
  shipment up by reference).
- At most one active shipment per order (database constraint), so retries never double-book.
- Webhook and sync events are de-duplicated by a deterministic key and applied with out-of-order
  protection (`shouldApplyShipmentEvent`); terminal statuses never regress.
- Courier failures never change order or inventory records.

## Webhooks (Delhivery Scan Push)

- Endpoint: `POST /api/webhooks/courier/delhivery` (public; no session), on the shop's address once the
  shop and the admin run as two apps (see operations.md). The update is stored at once and applied by
  the admin app's worker within seconds; identical deliveries are stored once.
- Authentication: Delhivery supports only a **static header** you define. Send them the header name
  `x-delhivery-webhook-token` and the value of `DELHIVERY_WEBHOOK_SECRET`; it is compared in constant
  time. Optionally also allowlist Delhivery's published IPs at your reverse proxy.
- Onboarding is manual: email the Scan Push requirement document to `lastmile-integration@delhivery.com`
  (5–6 working days; they test with live AWBs).
- Delhivery retries a failed push only once, so use **Sync tracking** on the shipment (or periodic
  syncs) to reconcile missed scans.

## Adding another courier (e.g. DTDC)

Any courier already works without code through the **Manual** provider: the admin types the courier
name, the AWB and the courier's tracking link, and records the tracking updates (customers get the same
emails, with a "Track your parcel" button). An integration only adds the automatic parts: booking,
labels, tracking sync and webhooks. A new courier sits next to Delhivery; each shipment keeps its own.

1. Implement `ShippingProviderAdapter` in `src/modules/shipping/providers/<courier>.ts` (only the
   capabilities the courier supports; map its statuses to `ShipmentStatus`).
2. Add the provider code to the `ShippingProvider` enum in `prisma/schema.prisma` and create a migration.
3. Register it in `providers/index.ts` and add its environment variables to `src/config/env.ts` and
   `.env.example`. Its API token goes into `ADMIN_ONLY_SECRETS` there (the shop app must never hold
   it); its webhook secret, if any, stays allowed (the shop app receives the webhooks).
4. If it sends webhooks:
   - its code joins the provider list of `src/app/api/webhooks/courier/[provider]/route.ts`,
     `CourierWebhookProvider` (`courier-webhooks.service.ts`) and `WebhookProvider`
     (`modules/webhooks/webhook-events.service.ts`);
   - a migration adds it to the `webhook_events_provider_chk` check;
   - its adapter's `verifyWebhook` checks only the webhook secret, never the API token.
5. Add unit tests that replay the courier's documented responses, and extend
   `tests/integration/shipping.test.ts` (booking, tracking, webhook).

## Staging verification checklist (before enabling Delhivery in production)

1. Configure staging credentials and the exact warehouse name; check `GET /shipping/providers`.
2. Serviceability for a known serviceable and a non-serviceable PIN.
3. Book a prepaid and a COD shipment; confirm the AWB, label download and `ref_ids` reconciliation.
4. Cancel a manifested shipment.
5. Sync tracking; verify status mapping against the Delhivery panel.
6. Register the webhook with Delhivery; confirm events arrive and duplicates are ignored.
7. Confirm the success `status` literal and the label link key (`pdf_download_link`), which the docs
   do not show; adjust the adapter if they differ.
