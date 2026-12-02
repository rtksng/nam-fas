import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import {
  storeWebhookEvent,
  type StoredWebhookEvent,
  type WebhookHandler,
} from "@/modules/webhooks/webhook-events.service";

import { getShippingProvider, type WebhookEnvelope } from "./providers";
import { assertProviderWebhookAuthorized, syncTracking } from "./shipping.service";

/**
 * Courier webhooks, on the shop app's address (`POST /api/webhooks/courier/{provider}`; the admin app
 * sits behind Cloudflare Access). The courier's shared secret is checked before the body is read; the
 * tracking updates are read and stored once (identical deliveries share one event). The admin app's worker
 * treats a stored update only as "this shipment changed": it asks the courier's API for the shipment's
 * tracking and applies that (as a tracking sync does), never the webhook's own statuses or times. A webhook
 * can be forged by anyone holding the shared secret, or planted by a compromised shop app (which may store
 * webhooks), and a forged "delivered" would move stock, money and the order for good. Unknown AWBs are
 * ignored; without the courier's API nothing is changed from a webhook alone.
 */

export type CourierWebhookProvider = "DELHIVERY";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /api/webhooks/courier/{provider}. */
export async function receiveCourierWebhook(
  providerCode: CourierWebhookProvider,
  headers: Headers,
  rawBody: string,
): Promise<{ received: number; duplicate: boolean }> {
  assertProviderWebhookAuthorized(providerCode, headers);
  const provider = getShippingProvider(providerCode);
  if (!provider.parseWebhook) throw new NotFoundError("Webhook");
  const envelopes = provider.parseWebhook(rawBody);
  const received = envelopes.reduce((sum, envelope) => sum + envelope.events.length, 0);
  if (received === 0) return { received: 0, duplicate: false };
  const { duplicate } = await storeWebhookEvent({
    provider: providerCode,
    eventId: `sha256-${createHash("sha256").update(rawBody).digest("hex")}`,
    eventType: "tracking",
    payload: { envelopes: envelopes.map(toStored) },
  });
  return { received, duplicate };
}

// ───────────── Stored form ─────────────

const storedEventSchema = z.object({
  status: z.string().nullable(),
  providerStatus: z.string().nullish(),
  description: z.string().nullish(),
  location: z.string().nullish(),
  occurredAt: z.iso.datetime({ offset: true }),
  dedupeKey: z.string().min(1).max(200),
});

const storedPayloadSchema = z.object({
  envelopes: z.array(
    z.object({
      awbNumber: z.string().max(60),
      reference: z.string().max(100).nullish(),
      events: z.array(storedEventSchema),
    }),
  ),
});

function toStored(envelope: WebhookEnvelope) {
  return {
    awbNumber: envelope.awbNumber,
    reference: envelope.reference ?? null,
    events: envelope.events.map((event) => ({
      status: event.status,
      providerStatus: event.providerStatus,
      description: event.description ?? null,
      location: event.location ?? null,
      occurredAt: event.occurredAt.toISOString(),
      dedupeKey: event.dedupeKey,
    })),
  };
}

// ───────────── Handling (the admin app's worker) ─────────────

async function handleCourierEvent(event: StoredWebhookEvent): Promise<"PROCESSED" | "IGNORED"> {
  const provider = event.provider as CourierWebhookProvider;
  const parsed = storedPayloadSchema.safeParse(event.payload);
  if (!parsed.success) {
    logger.error("stored courier webhook not understood", { eventId: event.id });
    return "IGNORED";
  }
  const ctx: ServiceContext = { adminId: null, requestId: `webhook-${event.id}` };
  const courier = getShippingProvider(provider);
  if (!courier.capabilities.tracking || !courier.trackShipment || !courier.isConfigured()) {
    // The update cannot be checked with the courier: nothing changes from a webhook alone.
    logger.warn("courier webhook not applied: the courier's API is not set up to check it", {
      eventId: event.id,
      provider,
    });
    return "IGNORED";
  }
  const shipments = new Set<string>();
  for (const envelope of parsed.data.envelopes) {
    const shipment =
      (await db.shipment.findFirst({ where: { provider, awbNumber: envelope.awbNumber }, select: { id: true } })) ??
      (envelope.reference && UUID.test(envelope.reference)
        ? await db.shipment.findFirst({ where: { id: envelope.reference, provider }, select: { id: true } })
        : null);
    if (shipment) shipments.add(shipment.id);
    else logger.info("courier webhook for an unknown shipment ignored", { eventId: event.id, provider });
  }
  // What changed comes from the courier's API (a failure leaves the event to be tried again later).
  for (const shipmentId of shipments) await syncTracking(shipmentId, ctx);
  return shipments.size > 0 ? "PROCESSED" : "IGNORED";
}

/** The couriers' events for the webhook worker (tracking sync covers anything given up). */
export const courierWebhookHandler: WebhookHandler = { handle: handleCourierEvent };
