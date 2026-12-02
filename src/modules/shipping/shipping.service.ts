import "server-only";

import { randomUUID } from "node:crypto";

import type { Prisma, ShippingProvider } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { addDaysToDateOnly, toZonedDateOnly, zonedTimeToUtc } from "@/lib/datetime";
import { db, type Tx, withTransaction } from "@/lib/db";
import {
  BusinessRuleError,
  ConflictError,
  InvalidStateTransitionError,
  NotFoundError,
  ProviderError,
  UnauthenticatedError,
  ValidationError,
} from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { type IdempotencyContext, type IdempotentResult, runIdempotent, toJsonValue } from "@/lib/idempotency";
import { logger } from "@/lib/logger";
import { getStorage } from "@/lib/storage";
import { formatAddressLines, type PostalAddress, type RecipientAddress } from "@/lib/validation/address";
import { recordAudit } from "@/modules/audit/audit.service";
import { assertPhoneChecked } from "@/modules/orders/orders.core";
import { setOrderShipmentStatusTx } from "@/modules/orders/orders.service";
import { pendingCodAmount } from "@/modules/payments/payments.rules";
import { getSettings } from "@/modules/settings/settings.service";

import {
  getShippingProvider,
  listShippingProviders,
  type ShipmentBookingRequest,
  ShippingProviderError,
} from "./providers";
import { applyShipmentEventsTx, type IncomingShipmentEvent, lockShipment } from "./shipping.events";
import { renderManualShippingLabel } from "./shipping.label";
import {
  CANCELLABLE_SHIPMENT_STATUSES,
  isTerminalShipmentStatus,
  SHIPMENT_STATUS_LABELS,
  type ShipmentStatusValue,
} from "./shipping.rules";
import type { CreateShipment, ManualShipmentEvent, UpdateShipment } from "./shipping.schemas";
import type { ApplyEventsResult, ShipmentDto, ShippingProviderDto } from "./shipping.types";

/**
 * Shipping & fulfilment service. Courier API calls always happen OUTSIDE database transactions; their
 * results are applied in a following transaction, so courier failures can never corrupt order or
 * inventory data. See docs/lifecycles.md §4 and docs/courier-integration.md.
 */

const SHIPMENT_INCLUDE = {
  order: { select: { orderNumber: true } },
  events: { orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }] },
  codSettlement: true,
} satisfies Prisma.ShipmentInclude;

type ShipmentRow = Prisma.ShipmentGetPayload<{ include: typeof SHIPMENT_INCLUDE }>;

function toShipmentDto(row: ShipmentRow): ShipmentDto {
  const provider = getShippingProvider(row.provider);
  const status = row.status as ShipmentStatusValue;
  const terminal = isTerminalShipmentStatus(status);
  const isApi = provider.capabilities.apiBooking;
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: row.order.orderNumber,
    provider: row.provider,
    courierName: row.courierName,
    isActive: row.activeForOrderId !== null,
    externalShipmentId: row.externalShipmentId,
    awbNumber: row.awbNumber,
    trackingUrl: row.trackingUrl ?? (row.awbNumber ? provider.trackingUrl(row.awbNumber) : null),
    hasLabel: Boolean(row.labelStorageKey),
    paymentMode: row.paymentMode,
    codAmount: row.codAmount,
    packageWeightGrams: row.packageWeightGrams,
    packageLengthCm: row.packageLengthCm,
    packageWidthCm: row.packageWidthCm,
    packageHeightCm: row.packageHeightCm,
    shippingChargeToCustomer: row.shippingChargeToCustomer,
    actualCourierCost: row.actualCourierCost,
    rtoCharges: row.rtoCharges,
    status: row.status,
    bookingUncertain: row.bookingUncertain,
    lastError: row.lastError,
    pickupScheduledFor: row.pickupScheduledFor,
    pickupReference: row.pickupReference,
    shippedAt: row.shippedAt,
    estimatedDeliveryDate: row.estimatedDeliveryDate ? row.estimatedDeliveryDate.toISOString().slice(0, 10) : null,
    deliveredAt: row.deliveredAt,
    deliveryNotes: row.deliveryNotes,
    deliveryAttempts: row.deliveryAttempts,
    lastFailureReason: row.lastFailureReason,
    rtoReason: row.rtoReason,
    rtoInitiatedAt: row.rtoInitiatedAt,
    rtoDeliveredAt: row.rtoDeliveredAt,
    cancelledAt: row.cancelledAt,
    cancellationReason: row.cancellationReason,
    lastEventAt: row.lastEventAt,
    lastSyncedAt: row.lastSyncedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions: {
      canCancel: CANCELLABLE_SHIPMENT_STATUSES.includes(status) && !row.bookingUncertain,
      canEdit: status !== "CANCELLED",
      canRecordEvent: !terminal && !row.bookingUncertain && !(isApi && !row.awbNumber),
      canSync: provider.capabilities.tracking && provider.isConfigured() && Boolean(row.awbNumber) && !terminal,
      canReconcile: isApi && (row.bookingUncertain || (status === "PENDING" && !row.awbNumber)),
      canSchedulePickup: status === "BOOKED" || status === "READY_FOR_PICKUP",
      canDownloadLabel: status !== "CANCELLED" && (!isApi || Boolean(row.awbNumber)),
    },
    events: row.events.map((event) => ({
      id: event.id,
      status: event.status,
      providerStatus: event.providerStatus,
      description: event.description,
      location: event.location,
      occurredAt: event.occurredAt,
      source: event.source,
      applied: event.applied,
      createdAt: event.createdAt,
    })),
    codSettlement: row.codSettlement
      ? {
          id: row.codSettlement.id,
          codAmount: row.codSettlement.codAmount,
          collectedAmount: row.codSettlement.collectedAmount,
          collectedAt: row.codSettlement.collectedAt,
          settledAmount: row.codSettlement.settledAmount,
          deductionAmount: row.codSettlement.deductionAmount,
          pendingAmount: pendingCodAmount(
            row.codSettlement.collectedAmount,
            row.codSettlement.settledAmount,
            row.codSettlement.deductionAmount,
          ),
          status: row.codSettlement.status,
          settlementReference: row.codSettlement.settlementReference,
          settledAt: row.codSettlement.settledAt,
          notes: row.codSettlement.notes,
        }
      : null,
  };
}

async function loadShipmentDto(client: Tx | typeof db, shipmentId: string): Promise<ShipmentDto> {
  const row = await client.shipment.findUnique({ where: { id: shipmentId }, include: SHIPMENT_INCLUDE });
  if (!row) throw new NotFoundError("Shipment");
  return toShipmentDto(row);
}

// ───────────── Queries ─────────────

export function listProviders(): ShippingProviderDto[] {
  return listShippingProviders().map((provider) => ({
    code: provider.code,
    name: provider.displayName,
    configured: provider.isConfigured(),
    capabilities: provider.capabilities,
  }));
}

export async function listShipmentsForOrder(orderId: string): Promise<ShipmentDto[]> {
  const rows = await db.shipment.findMany({
    where: { orderId },
    include: SHIPMENT_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toShipmentDto);
}

export async function getShipment(shipmentId: string): Promise<ShipmentDto> {
  return loadShipmentDto(db, shipmentId);
}

export async function checkServiceability(input: {
  provider: ShippingProvider;
  pincode: string;
  paymentMode: "PREPAID" | "COD";
}) {
  const provider = getShippingProvider(input.provider);
  if (!provider.capabilities.serviceability || !provider.checkServiceability) {
    return {
      serviceable: null,
      prepaidAvailable: null,
      codAvailable: null,
      pickupAvailable: null,
      remarks: "Serviceability cannot be verified for manual shipments. Check with your courier.",
    };
  }
  if (!provider.isConfigured()) throw new BusinessRuleError(`${provider.displayName} is not configured.`);
  try {
    return await provider.checkServiceability({ pincode: input.pincode, paymentMode: input.paymentMode });
  } catch (error) {
    throw toProviderAppError(error);
  }
}

// ───────────── Helpers ─────────────

function toProviderAppError(error: unknown): unknown {
  if (error instanceof ShippingProviderError) {
    if (error.kind === "not_configured") return new BusinessRuleError(error.message);
    return new ProviderError(error.message, { unavailable: error.kind === "uncertain", cause: error });
  }
  return error;
}

interface LockedOrderForShipment {
  id: string;
  order_number: string;
  status: string;
  payment_mode: "PREPAID" | "COD";
  grand_total: number;
  amount_paid: number;
  shipping_charge: number;
  placed_at: Date;
  shipping_address: RecipientAddress;
}

/** Locks the order and checks it can get a new shipment. */
async function lockOrderForShipment(tx: Tx, orderId: string): Promise<LockedOrderForShipment> {
  const rows = await tx.$queryRaw<LockedOrderForShipment[]>`
    SELECT id, order_number, status, payment_mode, grand_total, amount_paid, shipping_charge, placed_at, shipping_address
    FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const order = rows[0];
  if (!order) throw new NotFoundError("Order");
  if (order.status !== "CONFIRMED" && order.status !== "PACKED") {
    throw new InvalidStateTransitionError("A shipment can be created only for confirmed or packed orders.");
  }
  // A website cash on delivery order goes to a courier only after the owner checked the phone.
  await assertPhoneChecked(tx, { id: order.id, orderNumber: order.order_number });
  const active = await tx.shipment.findUnique({
    where: { activeForOrderId: orderId },
    select: { id: true, bookingUncertain: true },
  });
  if (active) {
    throw new ConflictError(
      active.bookingUncertain
        ? "The previous booking result is uncertain. Reconcile it before creating another shipment."
        : "This order already has an active shipment. Cancel it first to create a new one.",
      { details: { shipmentId: active.id } },
    );
  }
  return {
    ...order,
    grand_total: Number(order.grand_total),
    amount_paid: Number(order.amount_paid),
    shipping_charge: Number(order.shipping_charge),
  };
}

function bookingEvent(
  shipmentId: string,
  status: ShipmentStatusValue,
  description: string,
  occurredAt = new Date(),
): IncomingShipmentEvent {
  return {
    status,
    providerStatus: null,
    description,
    occurredAt,
    dedupeKey: `system:${shipmentId}:${status}:${occurredAt.getTime()}`,
  };
}

function addressText(address: PostalAddress | null): string {
  return formatAddressLines(address).join(", ");
}

async function buildBookingRequest(
  tx: Tx,
  shipment: {
    id: string;
    paymentMode: "PREPAID" | "COD";
    codAmount: number;
    packageWeightGrams: number;
    packageLengthCm: number;
    packageWidthCm: number;
    packageHeightCm: number;
  },
  orderId: string,
): Promise<ShipmentBookingRequest> {
  const settings = await getSettings(tx);
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      orderNumber: true,
      placedAt: true,
      grandTotal: true,
      shippingAddress: true,
      items: { select: { productName: true, variantName: true, hsnCode: true, quantity: true } },
      invoices: { where: { status: "ISSUED" }, select: { invoiceNumber: true }, take: 1 },
    },
  });
  const consignee = order.shippingAddress as unknown as RecipientAddress;
  const pickup = settings.pickupAddress ?? settings.businessAddress;
  return {
    reference: shipment.id,
    orderNumber: order.orderNumber,
    orderDate: order.placedAt,
    paymentMode: shipment.paymentMode,
    codAmount: shipment.codAmount,
    declaredValue: order.grandTotal,
    consignee,
    seller: {
      name: settings.shopName,
      address: addressText(settings.businessAddress ?? pickup),
      gstin: settings.gstRegistered ? settings.gstin : null,
      invoiceNumber: order.invoices[0]?.invoiceNumber ?? null,
    },
    returnAddress:
      pickup && settings.businessPhone
        ? {
            name: settings.shopName,
            phone: settings.businessPhone,
            ...pickup,
            line2: pickup.line2 ?? null,
            landmark: pickup.landmark ?? null,
          }
        : null,
    items: order.items.map((item) => ({
      description: item.variantName ? `${item.productName} - ${item.variantName}` : item.productName,
      hsnCode: item.hsnCode,
      quantity: item.quantity,
    })),
    package: {
      weightGrams: shipment.packageWeightGrams,
      lengthCm: shipment.packageLengthCm,
      widthCm: shipment.packageWidthCm,
      heightCm: shipment.packageHeightCm,
    },
  };
}

/** Marks a not-yet-booked shipment as cancelled (rejected or abandoned booking) inside a transaction. */
async function cancelLocally(
  tx: Tx,
  shipmentId: string,
  orderId: string,
  reason: string,
  lastError: string | null,
): Promise<void> {
  const now = new Date();
  await tx.shipment.update({
    where: { id: shipmentId },
    data: {
      status: "CANCELLED",
      activeForOrderId: null,
      bookingUncertain: false,
      cancelledAt: now,
      cancellationReason: reason.slice(0, 500),
      lastError: lastError?.slice(0, 1000) ?? null,
    },
  });
  await tx.shipmentEvent.create({
    data: {
      shipmentId,
      status: "CANCELLED",
      description: reason.slice(0, 500),
      occurredAt: now,
      source: "SYSTEM",
      dedupeKey: `system:${shipmentId}:CANCELLED:${now.getTime()}`,
      applied: true,
    },
  });
  await setOrderShipmentStatusTx(tx, orderId, null);
}

// ───────────── Commands ─────────────

/**
 * Creates a shipment. MANUAL: one idempotent transaction (AWB optional). API providers: two-phase
 * booking (commit PENDING row → courier call → apply result); an uncertain outcome is flagged for
 * reconciliation and blocks further bookings for the order.
 */
/** Why a shipment was cancelled when its courier refused the booking (also how a replay recognises it). */
function bookingRejectedReason(provider: { displayName: string }): string {
  return `Booking rejected by ${provider.displayName}`;
}

/**
 * A repeated booking request (the same Idempotency-Key): the shipment as it is now, not the answer its
 * first phase stored. The courier may have booked it since (201), left it uncertain or still be booking
 * it (202), or have refused it (the same error as the first answer).
 */
async function replayedBooking(
  first: IdempotentResult<ShipmentDto>,
  provider: { code: string; displayName: string },
): Promise<IdempotentResult<ShipmentDto>> {
  const current = await loadShipmentDto(db, first.data.id);
  if (
    provider.code !== "MANUAL" &&
    current.status === "CANCELLED" &&
    current.cancellationReason === bookingRejectedReason(provider)
  ) {
    throw new ProviderError(`${provider.displayName} rejected the booking: ${current.lastError ?? "no reason given"}`, {
      details: { shipmentId: current.id },
    });
  }
  const settled = provider.code === "MANUAL" || (current.status !== "PENDING" && !current.bookingUncertain);
  return { data: toJsonValue(current), replayed: true, status: settled ? first.status : 202 };
}

export async function createShipment(
  input: CreateShipment,
  ctx: ServiceContext,
  options: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<ShipmentDto>> {
  const provider = getShippingProvider(input.provider);
  if (provider.code !== "MANUAL" && !provider.isConfigured()) {
    throw new BusinessRuleError(
      `${provider.displayName} is not configured. Use the manual provider or add the courier credentials.`,
    );
  }

  const phaseOne = await withTransaction((tx) =>
    runIdempotent(tx, options.idempotency, async () => {
      const order = await lockOrderForShipment(tx, input.orderId);
      const balance = Math.max(0, order.grand_total - order.amount_paid);
      const codAmount = order.payment_mode === "COD" ? balance : 0;
      if (input.awbNumber) {
        const taken = await tx.shipment.findFirst({
          where: { provider: input.provider, awbNumber: input.awbNumber },
          select: { id: true },
        });
        if (taken) throw new ConflictError("Another shipment already uses this AWB number.");
      }
      const shipment = await tx.shipment.create({
        data: {
          orderId: order.id,
          activeForOrderId: order.id,
          provider: input.provider,
          courierName: provider.code === "MANUAL" ? (input.courierName ?? "Courier") : provider.displayName,
          awbNumber: provider.code === "MANUAL" ? (input.awbNumber ?? null) : null,
          trackingUrl: provider.code === "MANUAL" ? (input.trackingUrl ?? null) : null,
          paymentMode: codAmount > 0 ? "COD" : "PREPAID",
          codAmount,
          packageWeightGrams: input.weightGrams,
          packageLengthCm: input.lengthCm,
          packageWidthCm: input.widthCm,
          packageHeightCm: input.heightCm,
          shippingChargeToCustomer: order.shipping_charge,
          actualCourierCost: input.actualCourierCost ?? null,
          estimatedDeliveryDate: input.estimatedDeliveryDate
            ? new Date(`${input.estimatedDeliveryDate}T00:00:00Z`)
            : null,
          deliveryNotes: input.deliveryNotes ?? null,
          status: "PENDING",
        },
        select: { id: true },
      });
      await tx.shipmentEvent.create({
        data: {
          shipmentId: shipment.id,
          status: "PENDING",
          description:
            provider.code === "MANUAL" ? "Shipment created" : `Booking requested with ${provider.displayName}`,
          occurredAt: new Date(),
          source: "SYSTEM",
          dedupeKey: `system:${shipment.id}:created`,
          applied: true,
        },
      });
      await setOrderShipmentStatusTx(tx, order.id, "PENDING");
      if (provider.code === "MANUAL" && input.awbNumber) {
        await applyShipmentEventsTx(
          tx,
          shipment.id,
          [bookingEvent(shipment.id, "BOOKED", `AWB ${input.awbNumber} recorded`)],
          {
            source: "MANUAL",
            ctx,
            strictOrderSync: true,
          },
        );
      }
      await recordAudit(tx, ctx, {
        action: "shipment.created",
        entityType: "shipment",
        entityId: shipment.id,
        summary: `Shipment created with ${provider.displayName} for order ${order.order_number}`,
      });
      return loadShipmentDto(tx, shipment.id);
    }),
  );

  if (phaseOne.replayed) return replayedBooking(phaseOne, provider);
  if (provider.code === "MANUAL" || !provider.createShipment) return phaseOne;

  // ── Phase 2: courier API call (outside any transaction) ──
  const shipmentId = phaseOne.data.id;
  const request = await withTransaction((tx) =>
    buildBookingRequest(
      tx,
      {
        id: shipmentId,
        paymentMode: phaseOne.data.paymentMode,
        codAmount: phaseOne.data.codAmount,
        packageWeightGrams: phaseOne.data.packageWeightGrams,
        packageLengthCm: phaseOne.data.packageLengthCm,
        packageWidthCm: phaseOne.data.packageWidthCm,
        packageHeightCm: phaseOne.data.packageHeightCm,
      },
      input.orderId,
    ),
  );

  let booking: Awaited<ReturnType<NonNullable<typeof provider.createShipment>>> | null = null;
  let failure: ShippingProviderError | null = null;
  try {
    booking = await provider.createShipment(request);
  } catch (error) {
    if (!(error instanceof ShippingProviderError)) {
      logger.error("unexpected courier error", { requestId: ctx.requestId, shipmentId, error });
      failure = new ShippingProviderError("uncertain", "Unexpected error while booking the shipment.", provider.code);
    } else {
      failure = error;
    }
  }
  if (failure?.kind === "duplicate" && provider.findShipmentByReference) {
    try {
      booking = await provider.findShipmentByReference(shipmentId);
      failure = booking ? null : new ShippingProviderError("uncertain", failure.message, provider.code);
    } catch (lookupError) {
      failure =
        lookupError instanceof ShippingProviderError
          ? new ShippingProviderError("uncertain", lookupError.message, provider.code)
          : failure;
    }
  }

  // ── Phase 3: apply the outcome ──
  if (booking) {
    const confirmed = booking;
    const data = await withTransaction(async (tx) => {
      await lockShipment(tx, shipmentId);
      await tx.shipment.update({
        where: { id: shipmentId },
        data: {
          awbNumber: confirmed.awbNumber,
          externalShipmentId: confirmed.externalShipmentId ?? null,
          trackingUrl: confirmed.trackingUrl ?? null,
          labelUrl: confirmed.labelUrl ?? null,
          bookingUncertain: false,
          lastError: null,
        },
      });
      await applyShipmentEventsTx(
        tx,
        shipmentId,
        [bookingEvent(shipmentId, "BOOKED", `Booked with ${provider.displayName}: AWB ${confirmed.awbNumber}`)],
        {
          source: "SYSTEM",
          ctx,
          strictOrderSync: false,
        },
      );
      return loadShipmentDto(tx, shipmentId);
    });
    return { data: toJsonValue(data), replayed: false, status: 201 };
  }

  const error = failure ?? new ShippingProviderError("uncertain", "Booking result unknown.", provider.code);
  if (error.kind === "uncertain") {
    const data = await withTransaction(async (tx) => {
      await tx.shipment.update({
        where: { id: shipmentId },
        data: { bookingUncertain: true, lastError: error.message.slice(0, 1000) },
      });
      return loadShipmentDto(tx, shipmentId);
    });
    logger.warn("courier booking uncertain", { requestId: ctx.requestId, shipmentId, provider: provider.code });
    return { data: toJsonValue(data), replayed: false, status: 202 };
  }

  await withTransaction(async (tx) => {
    await lockShipment(tx, shipmentId);
    await cancelLocally(tx, shipmentId, input.orderId, bookingRejectedReason(provider), error.message);
  });
  throw new ProviderError(`${provider.displayName} rejected the booking: ${error.message}`, {
    details: { shipmentId },
  });
}

/** Looks up an uncertain/unconfirmed booking at the courier by our reference. */
export async function reconcileBooking(shipmentId: string, ctx: ServiceContext): Promise<ShipmentDto> {
  const shipment = await db.shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, orderId: true, provider: true, status: true, awbNumber: true, bookingUncertain: true },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  const provider = getShippingProvider(shipment.provider);
  if (!provider.capabilities.apiBooking || !provider.findShipmentByReference) {
    throw new BusinessRuleError("Only courier API bookings can be reconciled.");
  }
  if (!shipment.bookingUncertain && !(shipment.status === "PENDING" && !shipment.awbNumber)) {
    throw new BusinessRuleError("This shipment's booking is already confirmed.");
  }
  let found: Awaited<ReturnType<NonNullable<typeof provider.findShipmentByReference>>>;
  try {
    found = await provider.findShipmentByReference(shipmentId);
  } catch (error) {
    throw toProviderAppError(error);
  }

  return withTransaction(async (tx) => {
    const locked = await lockShipment(tx, shipmentId);
    if (!locked) throw new NotFoundError("Shipment");
    if (found) {
      await tx.shipment.update({
        where: { id: shipmentId },
        data: {
          awbNumber: found.awbNumber,
          externalShipmentId: found.externalShipmentId ?? null,
          trackingUrl: found.trackingUrl ?? null,
          bookingUncertain: false,
          lastError: null,
        },
      });
      await applyShipmentEventsTx(
        tx,
        shipmentId,
        [bookingEvent(shipmentId, "BOOKED", `Booking confirmed by reconciliation: AWB ${found.awbNumber}`)],
        {
          source: "SYSTEM",
          ctx,
          strictOrderSync: false,
        },
      );
      await recordAudit(tx, ctx, {
        action: "shipment.booking_reconciled",
        entityType: "shipment",
        entityId: shipmentId,
        summary: "Uncertain booking confirmed at the courier",
      });
    } else {
      await cancelLocally(
        tx,
        shipmentId,
        shipment.orderId,
        "No booking found at the courier",
        "No booking was found at the courier. You can create a new shipment.",
      );
      await recordAudit(tx, ctx, {
        action: "shipment.booking_reconciled",
        entityType: "shipment",
        entityId: shipmentId,
        summary: "Uncertain booking not found at the courier; shipment released",
      });
    }
    return loadShipmentDto(tx, shipmentId);
  });
}

export async function updateShipment(
  shipmentId: string,
  input: UpdateShipment,
  ctx: ServiceContext,
): Promise<ShipmentDto> {
  try {
    return await withTransaction(async (tx) => {
      const locked = await lockShipment(tx, shipmentId);
      if (!locked) throw new NotFoundError("Shipment");
      if (locked.status === "CANCELLED") throw new BusinessRuleError("Cancelled shipments cannot be edited.");
      const isManual = locked.provider === "MANUAL";
      if (!isManual && (input.courierName !== undefined || input.awbNumber !== undefined)) {
        throw new BusinessRuleError("The courier and AWB of an API booking cannot be changed.");
      }
      const prePickup = CANCELLABLE_SHIPMENT_STATUSES.includes(locked.status);
      const changesPackage = [input.weightGrams, input.lengthCm, input.widthCm, input.heightCm].some(
        (value) => value !== undefined,
      );
      if (changesPackage && (!prePickup || !isManual)) {
        throw new BusinessRuleError("Package details can only be changed for manual shipments before pickup.");
      }
      if (input.awbNumber) {
        const taken = await tx.shipment.findFirst({
          where: { provider: "MANUAL", awbNumber: input.awbNumber, id: { not: shipmentId } },
          select: { id: true },
        });
        if (taken) throw new ConflictError("Another shipment already uses this AWB number.");
      }
      await tx.shipment.update({
        where: { id: shipmentId },
        data: {
          ...(input.courierName !== undefined && { courierName: input.courierName }),
          ...(input.awbNumber !== undefined && { awbNumber: input.awbNumber }),
          ...(input.trackingUrl !== undefined && { trackingUrl: input.trackingUrl }),
          ...(input.actualCourierCost !== undefined && { actualCourierCost: input.actualCourierCost }),
          ...(input.rtoCharges !== undefined && { rtoCharges: input.rtoCharges }),
          ...(input.estimatedDeliveryDate !== undefined && {
            estimatedDeliveryDate: input.estimatedDeliveryDate
              ? new Date(`${input.estimatedDeliveryDate}T00:00:00Z`)
              : null,
          }),
          ...(input.deliveryNotes !== undefined && { deliveryNotes: input.deliveryNotes }),
          ...(input.weightGrams !== undefined && { packageWeightGrams: input.weightGrams }),
          ...(input.lengthCm !== undefined && { packageLengthCm: input.lengthCm }),
          ...(input.widthCm !== undefined && { packageWidthCm: input.widthCm }),
          ...(input.heightCm !== undefined && { packageHeightCm: input.heightCm }),
        },
      });
      if (isManual && input.awbNumber && locked.status === "PENDING") {
        await applyShipmentEventsTx(
          tx,
          shipmentId,
          [bookingEvent(shipmentId, "BOOKED", `AWB ${input.awbNumber} recorded`)],
          {
            source: "MANUAL",
            ctx,
            strictOrderSync: true,
          },
        );
      }
      await recordAudit(tx, ctx, {
        action: "shipment.updated",
        entityType: "shipment",
        entityId: shipmentId,
        summary: `Shipment updated: ${Object.keys(input).join(", ")}`,
      });
      return loadShipmentDto(tx, shipmentId);
    });
  } catch (error) {
    if (isUniqueViolation(error, "awb")) throw new ConflictError("Another shipment already uses this AWB number.");
    throw error;
  }
}

/** Cancels a shipment before pickup (the courier is asked first for API bookings). */
export async function cancelShipment(
  shipmentId: string,
  input: { reason: string },
  ctx: ServiceContext,
): Promise<ShipmentDto> {
  const shipment = await db.shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, orderId: true, provider: true, status: true, awbNumber: true, bookingUncertain: true },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  const status = shipment.status as ShipmentStatusValue;
  if (!CANCELLABLE_SHIPMENT_STATUSES.includes(status)) {
    throw new InvalidStateTransitionError(
      `A shipment that is ${SHIPMENT_STATUS_LABELS[status].toLowerCase()} cannot be cancelled. After pickup, use the return-to-origin flow.`,
    );
  }
  if (shipment.bookingUncertain) throw new BusinessRuleError("Reconcile the uncertain booking before cancelling.");
  const provider = getShippingProvider(shipment.provider);
  if (provider.capabilities.cancellation && provider.cancelShipment && shipment.awbNumber) {
    try {
      await provider.cancelShipment({ awbNumber: shipment.awbNumber });
    } catch (error) {
      throw toProviderAppError(error);
    }
  }
  return withTransaction(async (tx) => {
    const locked = await lockShipment(tx, shipmentId);
    if (!locked || !CANCELLABLE_SHIPMENT_STATUSES.includes(locked.status)) {
      throw new InvalidStateTransitionError("The shipment changed while cancelling; refresh and try again.");
    }
    await cancelLocally(tx, shipmentId, shipment.orderId, input.reason, null);
    await recordAudit(tx, ctx, {
      action: "shipment.cancelled",
      entityType: "shipment",
      entityId: shipmentId,
      summary: "Shipment cancelled",
    });
    return loadShipmentDto(tx, shipmentId);
  });
}

/** Records a manual tracking update (e.g. handed over, delivered, RTO received). */
export async function recordManualEvent(
  shipmentId: string,
  input: ManualShipmentEvent,
  ctx: ServiceContext,
  options: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<ShipmentDto>> {
  const occurredAt = input.occurredAt ?? new Date();
  if (occurredAt.getTime() > Date.now() + 5 * 60_000)
    throw new ValidationError("The event time cannot be in the future.");
  return withTransaction((tx) =>
    runIdempotent(
      tx,
      options.idempotency,
      async () => {
        const locked = await lockShipment(tx, shipmentId);
        if (!locked) throw new NotFoundError("Shipment");
        if (locked.bookingUncertain) throw new BusinessRuleError("Reconcile the uncertain booking first.");
        if (isTerminalShipmentStatus(locked.status)) {
          throw new InvalidStateTransitionError(
            `The shipment is already ${SHIPMENT_STATUS_LABELS[locked.status].toLowerCase()}.`,
          );
        }
        const result = await applyShipmentEventsTx(
          tx,
          shipmentId,
          [
            {
              status: input.status,
              description: input.description ?? null,
              location: input.location ?? null,
              occurredAt,
              dedupeKey: `manual:${randomUUID()}`,
              codCollectedAmount: input.codCollectedAmount,
            },
          ],
          { source: "MANUAL", ctx, strictOrderSync: true },
        );
        if (result.applied === 0) {
          throw new InvalidStateTransitionError(
            `The shipment is ${SHIPMENT_STATUS_LABELS[result.statusBefore as ShipmentStatusValue].toLowerCase()}; "${SHIPMENT_STATUS_LABELS[input.status]}" would move it backwards or is older than the latest update.`,
          );
        }
        return loadShipmentDto(tx, shipmentId);
      },
      200,
    ),
  );
}

/** Pulls tracking from the courier API and applies new events. */
export async function syncTracking(
  shipmentId: string,
  ctx: ServiceContext,
): Promise<{ result: ApplyEventsResult; shipment: ShipmentDto }> {
  const shipment = await db.shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, provider: true, awbNumber: true, status: true, estimatedDeliveryDate: true },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  const provider = getShippingProvider(shipment.provider);
  if (!provider.capabilities.tracking || !provider.trackShipment)
    throw new BusinessRuleError("This courier does not support tracking sync. Record updates manually.");
  if (!provider.isConfigured()) throw new BusinessRuleError(`${provider.displayName} is not configured.`);
  if (!shipment.awbNumber) throw new BusinessRuleError("The shipment has no AWB yet.");
  let tracking: Awaited<ReturnType<NonNullable<typeof provider.trackShipment>>>;
  try {
    tracking = await provider.trackShipment({ awbNumber: shipment.awbNumber });
  } catch (error) {
    throw toProviderAppError(error);
  }
  return withTransaction(async (tx) => {
    const result = await applyShipmentEventsTx(tx, shipmentId, tracking.events, {
      source: "SYNC",
      ctx,
      strictOrderSync: false,
    });
    await tx.shipment.update({
      where: { id: shipmentId },
      data: {
        lastSyncedAt: new Date(),
        ...(tracking.estimatedDeliveryDate && !shipment.estimatedDeliveryDate
          ? {
              estimatedDeliveryDate: new Date(`${tracking.estimatedDeliveryDate.toISOString().slice(0, 10)}T00:00:00Z`),
            }
          : {}),
      },
    });
    return { result, shipment: await loadShipmentDto(tx, shipmentId) };
  });
}

/**
 * Schedules a courier pickup through a courier's API. A parcel sent with a courier that is not connected
 * (manual shipping) has its pickup arranged with the courier directly: the admin screens offer no pickup
 * for it, and the server refuses one too (the owner's choice, 30 Nov 2026).
 */
export async function schedulePickup(
  shipmentId: string,
  input: { pickupDate: string; pickupTime: string },
  ctx: ServiceContext,
): Promise<ShipmentDto> {
  const settings = await getSettings();
  const today = toZonedDateOnly(new Date(), settings.timeZone);
  if (input.pickupDate < today) throw new ValidationError("The pickup date cannot be in the past.");
  if (input.pickupDate > addDaysToDateOnly(today, 7))
    throw new ValidationError("The pickup date must be within the next 7 days.");
  const shipment = await db.shipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, provider: true, status: true },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  if (shipment.status !== "BOOKED" && shipment.status !== "READY_FOR_PICKUP") {
    throw new InvalidStateTransitionError(
      "A pickup can be scheduled only for booked shipments that have not been picked up.",
    );
  }
  const provider = getShippingProvider(shipment.provider);
  if (!provider.capabilities.pickup || !provider.schedulePickup) {
    throw new BusinessRuleError(
      "Pickups are booked here only with a courier connected to the shop. Arrange this one with the courier directly.",
      { details: { reason: "PICKUP_NOT_SUPPORTED" } },
    );
  }
  const bookPickup = provider.schedulePickup.bind(provider);
  const packageCount = await db.shipment.count({
    where: { provider: shipment.provider, status: { in: ["BOOKED", "READY_FOR_PICKUP"] } },
  });
  let reference: string | null;
  try {
    reference = (
      await bookPickup({
        pickupDate: input.pickupDate,
        pickupTime: `${input.pickupTime}:00`,
        packageCount: Math.max(1, packageCount),
      })
    ).reference;
  } catch (error) {
    throw toProviderAppError(error);
  }
  const [year, month, day] = input.pickupDate.split("-").map(Number) as [number, number, number];
  const [hour, minute] = input.pickupTime.split(":").map(Number) as [number, number];
  const scheduledFor = zonedTimeToUtc(year, month, day, hour, minute, 0, settings.timeZone);
  return withTransaction(async (tx) => {
    const locked = await lockShipment(tx, shipmentId);
    if (!locked) throw new NotFoundError("Shipment");
    await tx.shipment.update({
      where: { id: shipmentId },
      data: { pickupScheduledFor: scheduledFor, ...(reference ? { pickupReference: reference } : {}) },
    });
    if (locked.status === "BOOKED") {
      await applyShipmentEventsTx(
        tx,
        shipmentId,
        [bookingEvent(shipmentId, "READY_FOR_PICKUP", `Pickup scheduled for ${input.pickupDate} ${input.pickupTime}`)],
        {
          source: "SYSTEM",
          ctx,
          strictOrderSync: true,
        },
      );
    }
    await recordAudit(tx, ctx, {
      action: "shipment.updated",
      entityType: "shipment",
      entityId: shipmentId,
      summary: `Pickup scheduled for ${input.pickupDate}`,
    });
    return loadShipmentDto(tx, shipmentId);
  });
}

/** Returns the shipping label PDF: stored courier label, freshly fetched courier label, or a local label. */
export async function getShippingLabel(shipmentId: string): Promise<{ bytes: Uint8Array; filename: string }> {
  const shipment = await db.shipment.findUnique({
    where: { id: shipmentId },
    include: { order: { select: { orderNumber: true, shippingAddress: true } } },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  if (shipment.status === "CANCELLED") throw new BusinessRuleError("Cancelled shipments have no label.");
  const filename = `label-${shipment.order.orderNumber}.pdf`;
  const storage = getStorage();

  if (shipment.labelStorageKey) {
    const stored = await storage.read(shipment.labelStorageKey);
    if (stored) return { bytes: stored.body, filename };
  }

  const provider = getShippingProvider(shipment.provider);
  if (provider.capabilities.providerLabel && provider.generateShippingLabel) {
    if (!shipment.awbNumber) throw new BusinessRuleError("The label is available after the courier assigns an AWB.");
    let bytes: Uint8Array;
    try {
      bytes = await provider.generateShippingLabel({ awbNumber: shipment.awbNumber });
    } catch (error) {
      throw toProviderAppError(error);
    }
    const key = `private/labels/${shipment.id}.pdf`;
    await storage.put(key, bytes, "application/pdf");
    await db.shipment.update({ where: { id: shipment.id }, data: { labelStorageKey: key } });
    return { bytes, filename };
  }

  const settings = await getSettings();
  const bytes = await renderManualShippingLabel({
    courierName: shipment.courierName,
    awbNumber: shipment.awbNumber,
    orderNumber: shipment.order.orderNumber,
    paymentMode: shipment.paymentMode,
    codAmount: shipment.codAmount,
    weightGrams: shipment.packageWeightGrams,
    dimensionsCm: [shipment.packageLengthCm, shipment.packageWidthCm, shipment.packageHeightCm],
    createdAt: shipment.createdAt,
    timeZone: settings.timeZone,
    shipTo: shipment.order.shippingAddress as unknown as RecipientAddress,
    from: {
      shopName: settings.shopName,
      phone: settings.businessPhone,
      address: settings.pickupAddress ?? settings.businessAddress,
    },
  });
  return { bytes, filename };
}

/**
 * Throws unless the provider accepts webhooks and the request carries its shared secret. Cheap and
 * header-only: the webhook route (/api/webhooks/courier/{provider}, courier-webhooks.service) runs it
 * before rate limiting and before reading the body. Only the webhook secret counts, not the API
 * credentials: the shop app takes the webhooks and never holds the courier's API token.
 */
export function assertProviderWebhookAuthorized(providerCode: ShippingProvider, headers: Headers): void {
  const provider = getShippingProvider(providerCode);
  if (!provider.capabilities.webhooks || !provider.parseWebhook || !provider.verifyWebhook)
    throw new NotFoundError("Webhook");
  if (!provider.verifyWebhook(headers)) throw new UnauthenticatedError("Invalid webhook credentials.");
}
