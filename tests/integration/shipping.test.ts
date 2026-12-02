import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { ConflictError, InvalidStateTransitionError, ProviderError, UnauthenticatedError } from "@/lib/errors";
import { receiveCourierWebhook } from "@/modules/shipping/courier-webhooks.service";
import { setShippingProvidersForTesting } from "@/modules/shipping/providers";
import {
  type ProviderTrackingEvent,
  type ShipmentBookingRequest,
  type ShippingProviderAdapter,
  ShippingProviderError,
} from "@/modules/shipping/providers/types";
import {
  cancelShipment,
  createShipment,
  getShippingLabel,
  reconcileBooking,
  recordManualEvent,
  schedulePickup,
  syncTracking,
} from "@/modules/shipping/shipping.service";
import { processDueWebhookEvents } from "@/modules/webhooks/webhook-events.service";

import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeOrder, makeProduct } from "../helpers/factories";

// The webhook route test goes through apiHandler, which would otherwise load the Auth.js setup.
vi.mock("@/lib/auth/current-admin", () => ({ getCurrentAdmin: vi.fn(), requireAdminPage: vi.fn() }));

const pkg = { weightGrams: 800, lengthCm: 30, widthCm: 25, heightCm: 5 };

/** Scriptable fake courier registered under the DELHIVERY code. */
class FakeCourier implements ShippingProviderAdapter {
  readonly code = "DELHIVERY" as const;
  readonly displayName = "FakeCourier";
  readonly capabilities = {
    serviceability: true,
    apiBooking: true,
    cancellation: true,
    tracking: true,
    providerLabel: false,
    pickup: false,
    webhooks: true,
  };
  bookingBehaviour: "success" | "reject" | "timeout" | "duplicate" = "success";
  bookings: ShipmentBookingRequest[] = [];
  known = new Map<string, string>();
  tracking: ProviderTrackingEvent[] = [];
  private awbCounter = 1000;

  isConfigured() {
    return true;
  }
  trackingUrl(awb: string) {
    return `https://courier.example/track/${awb}`;
  }
  async createShipment(request: ShipmentBookingRequest) {
    this.bookings.push(request);
    if (this.bookingBehaviour === "reject")
      throw new ShippingProviderError("rejected", "Pincode not serviceable", this.code);
    const awb = `AWB${(this.awbCounter += 1)}`;
    this.known.set(request.reference, awb);
    if (this.bookingBehaviour === "timeout") throw new ShippingProviderError("uncertain", "Timed out", this.code);
    if (this.bookingBehaviour === "duplicate")
      throw new ShippingProviderError("duplicate", "Duplicate order id", this.code);
    return { awbNumber: awb, externalShipmentId: request.reference };
  }
  async findShipmentByReference(reference: string) {
    const awb = this.known.get(reference);
    return awb ? { awbNumber: awb, externalShipmentId: reference } : null;
  }
  async cancelShipment() {
    return { message: "cancelled" };
  }
  async trackShipment({ awbNumber }: { awbNumber: string }) {
    return { awbNumber, events: this.tracking };
  }
  verifyWebhook(headers: Headers) {
    return headers.get("x-test-secret") === "s3cret";
  }
  parseWebhook(raw: string) {
    const body = JSON.parse(raw) as { awb: string; status: ProviderTrackingEvent["status"]; at: string; key: string };
    return [
      {
        awbNumber: body.awb,
        events: [
          {
            status: body.status,
            providerStatus: String(body.status),
            occurredAt: new Date(body.at),
            dedupeKey: body.key,
          },
        ],
      },
    ];
  }
}

const event = (
  status: ProviderTrackingEvent["status"],
  at: string,
  key = `${status}-${at}`,
): ProviderTrackingEvent => ({
  status,
  providerStatus: String(status),
  occurredAt: new Date(at),
  dedupeKey: key,
});

async function stockOf(variantId: string) {
  return db.inventory.findUniqueOrThrow({ where: { variantId } });
}

describe("shipping", () => {
  let courier: FakeCourier;

  beforeEach(async () => {
    courier = new FakeCourier();
    setShippingProvidersForTesting({ DELHIVERY: courier });
    await ensureSettings();
  });

  afterEach(() => setShippingProvidersForTesting({}));

  async function confirmedOrder(options: { paymentMode?: "PREPAID" | "COD"; stock?: number; quantity?: number } = {}) {
    const { variant } = await makeProduct({ stock: options.stock ?? 5, sellingPrice: 100_000, mrp: 120_000 });
    const order = await makeOrder({
      lines: [{ variantId: variant.id, quantity: options.quantity ?? 2 }],
      shippingCharge: 5_000,
      paymentMode: options.paymentMode ?? "PREPAID",
      status: "CONFIRMED",
    });
    return { order, variant };
  }

  it("creates a manual shipment with an AWB and prevents duplicates", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder();
    const created = await createShipment(
      { orderId: order.id, provider: "MANUAL", courierName: "DTDC", awbNumber: "D12345678", ...pkg },
      ctx,
      { idempotency: idempotency("shipping.create") },
    );
    expect(created.data.status).toBe("BOOKED");
    expect(created.data.awbNumber).toBe("D12345678");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).shipmentStatus).toBe("BOOKED");

    await expect(
      createShipment({ orderId: order.id, provider: "MANUAL", courierName: "DTDC", ...pkg }, ctx),
    ).rejects.toBeInstanceOf(ConflictError);

    // Booking never touches stock.
    const stock = await stockOf(order.items[0]!.variantId);
    expect(stock).toMatchObject({ physicalQuantity: 5, reservedQuantity: 2 });

    // No pickup booking for a courier that is not connected: arranged with the courier directly.
    const tomorrow = new Date(Date.now() + 24 * 3_600_000).toISOString().slice(0, 10);
    await expect(schedulePickup(created.data.id, { pickupDate: tomorrow, pickupTime: "11:00" }, ctx)).rejects.toThrow(
      /Arrange this one with the courier directly/,
    );
    expect((await db.shipment.findUniqueOrThrow({ where: { id: created.data.id } })).status).toBe("BOOKED");
  });

  it("replays an idempotent create instead of creating a second shipment", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder();
    const key = idempotency("shipping.create");
    const first = await createShipment(
      { orderId: order.id, provider: "MANUAL", courierName: "India Post", ...pkg },
      ctx,
      { idempotency: key },
    );
    const second = await createShipment(
      { orderId: order.id, provider: "MANUAL", courierName: "India Post", ...pkg },
      ctx,
      { idempotency: key },
    );
    expect(second.replayed).toBe(true);
    expect(second.data.id).toBe(first.data.id);
    expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("books through a courier API and handles rejected bookings without touching the order", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder({ paymentMode: "COD" });
    courier.bookingBehaviour = "reject";
    await expect(createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx)).rejects.toBeInstanceOf(
      ProviderError,
    );
    const rejected = await db.shipment.findFirstOrThrow({ where: { orderId: order.id } });
    expect(rejected.status).toBe("CANCELLED");
    expect(rejected.activeForOrderId).toBeNull();
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CONFIRMED");

    courier.bookingBehaviour = "success";
    const booked = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    expect(booked.data.status).toBe("BOOKED");
    expect(booked.data.awbNumber).toMatch(/^AWB/);
    expect(booked.data.paymentMode).toBe("COD");
    expect(booked.data.codAmount).toBe(order.grandTotal);
    expect(courier.bookings.at(-1)?.reference).toBe(booked.data.id);
  });

  it("flags uncertain bookings, blocks rebooking and reconciles them", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder();
    courier.bookingBehaviour = "timeout";
    const uncertain = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    expect(uncertain.status).toBe(202);
    expect(uncertain.data.bookingUncertain).toBe(true);
    await expect(createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx)).rejects.toBeInstanceOf(
      ConflictError,
    );

    const reconciled = await reconcileBooking(uncertain.data.id, ctx);
    expect(reconciled.status).toBe("BOOKED");
    expect(reconciled.bookingUncertain).toBe(false);
    expect(reconciled.awbNumber).toBe(courier.known.get(uncertain.data.id));
  });

  it("answers a repeated booking request with the shipment as it is now", async () => {
    const ctx = await adminContext();
    // Uncertain at first, booked once reconciled: the same request again says booked (201), with the AWB.
    const { order } = await confirmedOrder();
    courier.bookingBehaviour = "timeout";
    const key = idempotency("shipping.create");
    const input = { orderId: order.id, provider: "DELHIVERY" as const, ...pkg };
    const first = await createShipment(input, ctx, { idempotency: key });
    expect(first.status).toBe(202);
    const again = await createShipment(input, ctx, { idempotency: key });
    expect(again).toMatchObject({ replayed: true, status: 202, data: { bookingUncertain: true } });
    const reconciled = await reconcileBooking(first.data.id, ctx);
    const afterwards = await createShipment(input, ctx, { idempotency: key });
    expect(afterwards).toMatchObject({
      replayed: true,
      status: 201,
      data: { id: first.data.id, status: "BOOKED", awbNumber: reconciled.awbNumber, bookingUncertain: false },
    });

    // Refused by the courier: the same request again gets the same refusal, not a waiting shipment.
    const { order: other } = await confirmedOrder();
    courier.bookingBehaviour = "reject";
    const rejectedKey = idempotency("shipping.create");
    const rejectedInput = { orderId: other.id, provider: "DELHIVERY" as const, ...pkg };
    await expect(createShipment(rejectedInput, ctx, { idempotency: rejectedKey })).rejects.toThrow(
      /rejected the booking: Pincode not serviceable/,
    );
    await expect(createShipment(rejectedInput, ctx, { idempotency: rejectedKey })).rejects.toThrow(
      /rejected the booking: Pincode not serviceable/,
    );
    expect(courier.bookings.filter((booking) => booking.reference !== first.data.id)).toHaveLength(1);
  });

  it("releases an uncertain booking the courier never received", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder();
    courier.bookingBehaviour = "timeout";
    const uncertain = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    courier.known.clear();
    const released = await reconcileBooking(uncertain.data.id, ctx);
    expect(released.status).toBe("CANCELLED");
    courier.bookingBehaviour = "success";
    await expect(createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx)).resolves.toMatchObject({
      status: 201,
    });
  });

  it("rejects an unauthenticated webhook before rate limiting or reading the body", async () => {
    const { POST } = await import("@/app/api/webhooks/courier/[provider]/route");
    const { NextRequest } = await import("next/server");
    const response = await POST(
      new NextRequest("http://localhost:3000/api/webhooks/courier/delhivery", {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-secret": "wrong" },
        body: JSON.stringify({ awb: "X", status: "IN_TRANSIT", at: "2026-11-27T05:00:00Z", key: "k" }),
      }),
      { params: Promise.resolve({ provider: "delhivery" }) },
    );
    expect(response.status).toBe(401);
    expect(await db.rateLimitBucket.count({ where: { key: { startsWith: "webhook:" } } })).toBe(0);
  });

  it("verifies webhooks, stores each delivery once and deducts stock exactly once", async () => {
    const ctx = await adminContext();
    const { order, variant } = await confirmedOrder({ stock: 5, quantity: 2 });
    const shipment = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    const awb = shipment.data.awbNumber!;
    const body = JSON.stringify({ awb, status: "IN_TRANSIT", at: "2026-11-27T05:00:00Z", key: "wh-1" });
    const secret = new Headers({ "x-test-secret": "s3cret" });

    await expect(
      receiveCourierWebhook("DELHIVERY", new Headers({ "x-test-secret": "wrong" }), body),
    ).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(await db.webhookEvent.count()).toBe(0);

    // The same delivery twice is stored once; the same update in another delivery is stored again but
    // changes nothing when it is handled. Handling asks the courier's API what happened.
    courier.tracking = [event("IN_TRANSIT", "2026-11-27T05:00:00Z", "api-1")];
    expect(await receiveCourierWebhook("DELHIVERY", secret, body)).toEqual({ received: 1, duplicate: false });
    expect(await receiveCourierWebhook("DELHIVERY", secret, body)).toEqual({ received: 1, duplicate: true });
    expect(await receiveCourierWebhook("DELHIVERY", secret, `${body}\n`)).toEqual({ received: 1, duplicate: false });
    expect(await db.webhookEvent.findMany({ select: { provider: true, eventType: true, status: true } })).toEqual([
      { provider: "DELHIVERY", eventType: "tracking", status: "PENDING" },
      { provider: "DELHIVERY", eventType: "tracking", status: "PENDING" },
    ]);
    expect(await processDueWebhookEvents()).toMatchObject({ processed: 2, failed: 0 });
    expect(await db.shipmentEvent.count({ where: { shipmentId: shipment.data.id, source: "SYNC" } })).toBe(1);
    expect(await db.shipmentEvent.count({ where: { shipmentId: shipment.data.id, source: "WEBHOOK" } })).toBe(0);

    const updatedOrder = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updatedOrder.status).toBe("SHIPPED");
    expect(updatedOrder.shipmentStatus).toBe("IN_TRANSIT");
    expect(await stockOf(variant.id)).toMatchObject({ physicalQuantity: 3, reservedQuantity: 0 });
    expect(await db.inventoryMovement.count({ where: { orderId: order.id, type: "ORDER_SHIPMENT" } })).toBe(1);

    // A forged "delivered" (whoever knows the shared secret, or a compromised shop app) changes nothing:
    // the courier's API still says in transit.
    await receiveCourierWebhook(
      "DELHIVERY",
      secret,
      JSON.stringify({ awb, status: "DELIVERED", at: "2099-01-01T00:00:00Z", key: "forged" }),
    );
    expect(await processDueWebhookEvents()).toMatchObject({ processed: 1, failed: 0 });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: "SHIPPED",
      shipmentStatus: "IN_TRANSIT",
    });

    // An update for a shipment this shop does not have is kept as ignored.
    await receiveCourierWebhook(
      "DELHIVERY",
      secret,
      JSON.stringify({ awb: "NOPE", status: "DELIVERED", at: "2026-11-27T05:00:00Z", key: "wh-x" }),
    );
    expect(await processDueWebhookEvents()).toMatchObject({ ignored: 1 });
  });

  it("handles out-of-order tracking events and records COD collection on delivery", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder({ paymentMode: "COD" });
    const shipment = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    courier.tracking = [
      event("DELIVERED", "2026-11-28T10:00:00Z"),
      event("IN_TRANSIT", "2026-11-27T10:00:00Z"),
      event("OUT_FOR_DELIVERY", "2026-11-28T06:00:00Z"),
    ];
    const { result, shipment: synced } = await syncTracking(shipment.data.id, ctx);
    expect(result.statusAfter).toBe("DELIVERED");
    expect(synced.status).toBe("DELIVERED");

    // A late, older event arrives after delivery: stored as history, not applied.
    courier.tracking = [event("OUT_FOR_DELIVERY", "2026-11-28T08:00:00Z", "late-ofd")];
    const late = await syncTracking(shipment.data.id, ctx);
    expect(late.result).toMatchObject({ applied: 0, statusAfter: "DELIVERED" });
    expect(
      await db.shipmentEvent.count({ where: { shipmentId: shipment.data.id, dedupeKey: "late-ofd", applied: false } }),
    ).toBe(1);

    const finalOrder = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(finalOrder.status).toBe("DELIVERED");
    expect(finalOrder.paymentStatus).toBe("PAID");
    const settlement = await db.codSettlement.findUniqueOrThrow({ where: { shipmentId: shipment.data.id } });
    expect(settlement).toMatchObject({ status: "PENDING", collectedAmount: order.grandTotal, settledAmount: 0 });
    expect(await db.payment.count({ where: { orderId: order.id, method: "COD" } })).toBe(1);
  });

  it("supports a manual delivery flow and rejects regressive manual updates", async () => {
    const ctx = await adminContext();
    const { order, variant } = await confirmedOrder({ stock: 3, quantity: 1 });
    const shipment = await createShipment(
      { orderId: order.id, provider: "MANUAL", courierName: "Hand delivery", ...pkg },
      ctx,
    );
    expect(shipment.data.status).toBe("PENDING");
    await recordManualEvent(shipment.data.id, { status: "PICKED_UP" }, ctx);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SHIPPED");
    await recordManualEvent(shipment.data.id, { status: "DELIVERED" }, ctx);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("DELIVERED");
    expect(await stockOf(variant.id)).toMatchObject({ physicalQuantity: 2, reservedQuantity: 0 });
    await expect(recordManualEvent(shipment.data.id, { status: "IN_TRANSIT" }, ctx)).rejects.toBeInstanceOf(
      InvalidStateTransitionError,
    );
    const label = await getShippingLabel(shipment.data.id);
    expect(Buffer.from(label.bytes.slice(0, 4)).toString()).toBe("%PDF");
  });

  it("opens an RTO return on return-to-origin without restoring stock until inspection", async () => {
    const ctx = await adminContext();
    const { order, variant } = await confirmedOrder({ stock: 4, quantity: 2 });
    const shipment = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    courier.tracking = [
      event("IN_TRANSIT", "2026-11-27T10:00:00Z"),
      event("DELIVERY_FAILED", "2026-11-28T10:00:00Z"),
      event("RTO_IN_TRANSIT", "2026-11-29T10:00:00Z"),
      event("RTO_DELIVERED", "2026-12-01T10:00:00Z"),
    ];
    await syncTracking(shipment.data.id, ctx);

    const rtoReturn = await db.orderReturn.findFirstOrThrow({
      where: { orderId: order.id, type: "RTO" },
      include: { items: true },
    });
    expect(rtoReturn.status).toBe("REQUESTED");
    expect(rtoReturn.items.reduce((sum, item) => sum + item.quantity, 0)).toBe(2);
    expect(await stockOf(variant.id)).toMatchObject({ physicalQuantity: 2, damagedQuantity: 0 });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SHIPPED");

    const { receiveReturn } = await import("@/modules/orders/returns.service");
    await receiveReturn(
      order.id,
      rtoReturn.id,
      { items: [{ orderItemId: rtoReturn.items[0]!.orderItemId, restockedQuantity: 1, damagedQuantity: 1 }] },
      ctx,
    );
    expect(await stockOf(variant.id)).toMatchObject({ physicalQuantity: 3, damagedQuantity: 1 });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("RETURNED");
  });

  it("cancels before pickup only", async () => {
    const ctx = await adminContext();
    const { order } = await confirmedOrder();
    const shipment = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    const cancelled = await cancelShipment(shipment.data.id, { reason: "Customer changed address" }, ctx);
    expect(cancelled.status).toBe("CANCELLED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).shipmentStatus).toBeNull();

    const again = await createShipment({ orderId: order.id, provider: "DELHIVERY", ...pkg }, ctx);
    courier.tracking = [event("IN_TRANSIT", "2026-11-27T10:00:00Z")];
    await syncTracking(again.data.id, ctx);
    await expect(cancelShipment(again.data.id, { reason: "Too late" }, ctx)).rejects.toBeInstanceOf(
      InvalidStateTransitionError,
    );
  });
});
