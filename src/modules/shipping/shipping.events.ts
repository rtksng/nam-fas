import "server-only";

import type { ShipmentEventSource, ShipmentStatus } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import type { Tx } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import {
  markOrderDeliveredTx,
  markOrderShippedTx,
  openRtoReturnTx,
  setOrderShipmentStatusTx,
} from "@/modules/orders/orders.service";
import { recordCodCollectionTx } from "@/modules/payments/payments.service";

import {
  isPostHandoverStatus,
  SHIPMENT_STATUS_LABELS,
  shouldApplyShipmentEvent,
  type ShipmentStatusValue,
} from "./shipping.rules";
import type { ApplyEventsResult } from "./shipping.types";

/**
 * The single place where shipment status changes are applied — for manual updates, webhooks and
 * tracking syncs alike. Under a row lock on the shipment it:
 *   1. drops events already stored (dedupe_key) — duplicate webhooks/syncs are no-ops,
 *   2. stores every new event (history) and applies only those that move the lifecycle forward
 *      (out-of-order and regressive events are kept as history, `applied = false`),
 *   3. couples the order: first post-handover status ⇒ order SHIPPED (stock deducted once),
 *      DELIVERED ⇒ order DELIVERED + COD collection, RTO_DELIVERED ⇒ RTO return opened for inspection.
 */

export interface IncomingShipmentEvent {
  /** Normalized status; null = unknown provider status (stored for review, never applied). */
  status: ShipmentStatusValue | null;
  providerStatus?: string | null;
  description?: string | null;
  location?: string | null;
  occurredAt: Date;
  dedupeKey: string;
  /** Manual DELIVERED events may state the COD amount actually collected. */
  codCollectedAmount?: number;
}

export interface LockedShipment {
  id: string;
  orderId: string;
  provider: string;
  status: ShipmentStatusValue;
  awbNumber: string | null;
  paymentMode: "PREPAID" | "COD";
  codAmount: number;
  lastEventAt: Date | null;
  shippedAt: Date | null;
  rtoInitiatedAt: Date | null;
  rtoReason: string | null;
  deliveryAttempts: number;
  bookingUncertain: boolean;
  activeForOrderId: string | null;
}

interface RawShipmentRow {
  id: string;
  order_id: string;
  provider: string;
  status: ShipmentStatusValue;
  awb_number: string | null;
  payment_mode: "PREPAID" | "COD";
  cod_amount: number;
  last_event_at: Date | null;
  shipped_at: Date | null;
  rto_initiated_at: Date | null;
  rto_reason: string | null;
  delivery_attempts: number;
  booking_uncertain: boolean;
  active_for_order_id: string | null;
}

/** Locks a shipment row (FOR UPDATE) and returns its state, or null when it does not exist. */
export async function lockShipment(tx: Tx, shipmentId: string): Promise<LockedShipment | null> {
  const rows = await tx.$queryRaw<RawShipmentRow[]>`
    SELECT id, order_id, provider, status, awb_number, payment_mode, cod_amount, last_event_at, shipped_at,
           rto_initiated_at, rto_reason, delivery_attempts, booking_uncertain, active_for_order_id
    FROM shipments WHERE id = ${shipmentId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    orderId: row.order_id,
    provider: row.provider,
    status: row.status,
    awbNumber: row.awb_number,
    paymentMode: row.payment_mode,
    codAmount: Number(row.cod_amount),
    lastEventAt: row.last_event_at,
    shippedAt: row.shipped_at,
    rtoInitiatedAt: row.rto_initiated_at,
    rtoReason: row.rto_reason,
    deliveryAttempts: Number(row.delivery_attempts),
    bookingUncertain: row.booking_uncertain,
    activeForOrderId: row.active_for_order_id,
  };
}

export interface ApplyEventsOptions {
  source: ShipmentEventSource;
  ctx: ServiceContext;
  /**
   * When true (manual updates), an order-side failure aborts the whole update so the admin sees it.
   * When false (webhooks/sync), the shipment event is still stored and the problem is recorded on the
   * shipment's last_error for the admin to resolve.
   */
  strictOrderSync: boolean;
}

export async function applyShipmentEventsTx(
  tx: Tx,
  shipmentId: string,
  incoming: IncomingShipmentEvent[],
  options: ApplyEventsOptions,
): Promise<ApplyEventsResult> {
  const shipment = await lockShipment(tx, shipmentId);
  if (!shipment) throw new AppError("NOT_FOUND", 404, "Shipment not found.");

  // Order by time; collapse duplicates inside the batch.
  const unique = new Map<string, IncomingShipmentEvent>();
  for (const event of [...incoming].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) {
    if (!unique.has(event.dedupeKey)) unique.set(event.dedupeKey, event);
  }
  const keys = [...unique.keys()];
  const existing = keys.length
    ? await tx.shipmentEvent.findMany({ where: { dedupeKey: { in: keys } }, select: { dedupeKey: true } })
    : [];
  const seen = new Set(existing.map((row) => row.dedupeKey));
  const fresh = [...unique.values()].filter((event) => !seen.has(event.dedupeKey));

  const statusBefore = shipment.status;
  let current: ShipmentStatusValue = shipment.status;
  let lastEventAt = shipment.lastEventAt;
  let codCollectedAmount: number | undefined;
  const update: Record<string, unknown> = {};
  let shippedAt = shipment.shippedAt;
  let rtoInitiatedAt = shipment.rtoInitiatedAt;
  let rtoReason = shipment.rtoReason;
  let deliveryAttempts = shipment.deliveryAttempts;
  let applied = 0;

  for (const event of fresh) {
    const apply =
      event.status !== null &&
      shouldApplyShipmentEvent({ current, incoming: event.status, lastEventAt, occurredAt: event.occurredAt });
    if (apply && event.status) {
      applied += 1;
      current = event.status;
      if (!lastEventAt || event.occurredAt > lastEventAt) lastEventAt = event.occurredAt;
      if (isPostHandoverStatus(current) && !shippedAt) shippedAt = event.occurredAt;
      switch (current) {
        case "DELIVERED":
          update.deliveredAt = event.occurredAt;
          codCollectedAmount = event.codCollectedAmount;
          break;
        case "DELIVERY_FAILED":
          deliveryAttempts += 1;
          update.lastFailureReason = event.description ?? event.providerStatus ?? "Delivery attempt failed";
          break;
        case "RTO_INITIATED":
        case "RTO_IN_TRANSIT":
          rtoInitiatedAt ??= event.occurredAt;
          rtoReason ??= event.description ?? null;
          break;
        case "RTO_DELIVERED":
          rtoInitiatedAt ??= event.occurredAt;
          rtoReason ??= event.description ?? null;
          update.rtoDeliveredAt = event.occurredAt;
          break;
        case "CANCELLED":
          update.cancelledAt = event.occurredAt;
          update.cancellationReason = event.description ?? "Cancelled by the courier";
          update.activeForOrderId = null;
          break;
        default:
          break;
      }
    }
    await tx.shipmentEvent.create({
      data: {
        shipmentId,
        status: (event.status ?? current) as ShipmentStatus,
        providerStatus: event.providerStatus?.slice(0, 120) ?? null,
        description: event.description?.slice(0, 500) ?? null,
        location: event.location?.slice(0, 200) ?? null,
        occurredAt: event.occurredAt,
        source: options.source,
        dedupeKey: event.dedupeKey,
        applied: apply,
      },
    });
  }

  const changed = current !== statusBefore;
  if (changed && (current === "OUT_FOR_DELIVERY" || current === "DELIVERY_FAILED")) {
    // One email per delivery attempt (a re-attempt after a failure gets its own "out for delivery").
    await queueOrderEmail(tx, {
      type: current,
      orderId: shipment.orderId,
      keyParts: [shipmentId, deliveryAttempts],
      payload: { shipmentId },
    });
  }
  if (fresh.length > 0) {
    await tx.shipment.update({
      where: { id: shipmentId },
      data: {
        ...update,
        status: current as ShipmentStatus,
        lastEventAt,
        shippedAt,
        rtoInitiatedAt,
        rtoReason,
        deliveryAttempts,
        ...(changed && current !== "PENDING" ? { bookingUncertain: false } : {}),
      },
    });
  }

  if (changed) {
    const syncOrder = async (client: Tx) => {
      const opts = { adminId: options.ctx.adminId, note: `Shipment ${SHIPMENT_STATUS_LABELS[current].toLowerCase()}` };
      if (isPostHandoverStatus(current))
        await markOrderShippedTx(client, shipment.orderId, { ...opts, at: shippedAt ?? undefined });
      if (current === "DELIVERED") {
        const deliveredAt = (update.deliveredAt as Date | undefined) ?? new Date();
        await markOrderDeliveredTx(client, shipment.orderId, { ...opts, at: deliveredAt });
        if (shipment.paymentMode === "COD" && shipment.codAmount > 0) {
          await recordCodCollectionTx(client, {
            orderId: shipment.orderId,
            shipmentId,
            awbNumber: shipment.awbNumber,
            amount: codCollectedAmount ?? shipment.codAmount,
            collectedAt: deliveredAt,
            adminId: options.ctx.adminId,
          });
        }
      }
      if (current === "RTO_DELIVERED") {
        await openRtoReturnTx(client, {
          orderId: shipment.orderId,
          shipmentId,
          reason: rtoReason ?? "Returned to origin by the courier",
          adminId: options.ctx.adminId,
        });
      }
      await setOrderShipmentStatusTx(
        client,
        shipment.orderId,
        current === "CANCELLED" ? null : (current as ShipmentStatus),
      );
    };

    if (options.strictOrderSync) {
      await syncOrder(tx);
    } else {
      try {
        // Savepoint: an order-side failure must not discard the courier event itself.
        await tx.$transaction(async (inner) => syncOrder(inner as Tx));
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Order update failed";
        logger.error("shipment event order sync failed", { requestId: options.ctx.requestId, shipmentId, error });
        await tx.shipment.update({
          where: { id: shipmentId },
          data: { lastError: `Order not updated: ${message}`.slice(0, 1000) },
        });
      }
    }

    await recordAudit(tx, options.ctx, {
      action: "shipment.status_changed",
      entityType: "shipment",
      entityId: shipmentId,
      summary: `Shipment ${SHIPMENT_STATUS_LABELS[statusBefore]} → ${SHIPMENT_STATUS_LABELS[current]} (${options.source.toLowerCase()})`,
      changes: { status: { from: statusBefore, to: current } },
    });
  }

  return {
    received: incoming.length,
    duplicates: incoming.length - fresh.length,
    applied,
    statusBefore: statusBefore as ShipmentStatus,
    statusAfter: current as ShipmentStatus,
  };
}
