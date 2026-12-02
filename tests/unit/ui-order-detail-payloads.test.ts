import { describe, expect, it } from "vitest";

import {
  buildCreateReturnPayload,
  buildCreateShipmentPayload,
  buildReceivePayload,
  buildShipmentUpdatePayload,
  buildTrackingEventPayload,
  courierRejectedBooking,
  createShipmentBlockedReason,
  defaultPackage,
  inspectionLine,
  inspectionSummary,
  nextShipmentStatuses,
  returnFormLines,
  safeExternalUrl,
  preferredShippingProvider,
  selectableProviders,
  shipmentToFormValues,
  trackingUpdateEffects,
  validateReturnLines,
  type CreateShipmentFormValues,
  type ShipmentEditSource,
} from "@/app/(admin)/admin/orders/[id]/_components/order-detail-rules";
import { ApiError } from "@/lib/http/client";
import { createReturnSchema, receiveReturnSchema } from "@/modules/orders/orders.schemas";
import { SHIPMENT_STATUSES, shouldApplyShipmentEvent } from "@/modules/shipping/shipping.rules";
import {
  createShipmentSchema,
  MANUAL_EVENT_STATUSES,
  manualShipmentEventSchema,
  updateShipmentSchema,
} from "@/modules/shipping/shipping.schemas";

const ORDER_ID = "01a2174f-117d-7638-9875-be66d634f16e";
const ITEM_A = "01a2174f-1193-7303-887a-dd1ad12b8fe3";
const ITEM_B = "01a2174f-1193-7303-887a-e005c916c169";

describe("nextShipmentStatuses", () => {
  it("follows the delivery path and allows skipping ahead", () => {
    expect(nextShipmentStatuses("PENDING")).toEqual([
      "READY_FOR_PICKUP",
      "PICKED_UP",
      "IN_TRANSIT",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
    expect(nextShipmentStatuses("BOOKED")).toEqual(nextShipmentStatuses("PENDING"));
    expect(nextShipmentStatuses("READY_FOR_PICKUP")).toEqual([
      "PICKED_UP",
      "IN_TRANSIT",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
    expect(nextShipmentStatuses("PICKED_UP")).toEqual(["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("offers failed attempts, re-attempts and the return-to-origin path where the lifecycle allows them", () => {
    expect(nextShipmentStatuses("IN_TRANSIT")).toEqual([
      "OUT_FOR_DELIVERY",
      "DELIVERED",
      "RTO_INITIATED",
      "RTO_IN_TRANSIT",
      "RTO_DELIVERED",
    ]);
    expect(nextShipmentStatuses("OUT_FOR_DELIVERY")).toEqual(["DELIVERED", "DELIVERY_FAILED"]);
    expect(nextShipmentStatuses("DELIVERY_FAILED")).toEqual([
      "OUT_FOR_DELIVERY",
      "DELIVERED",
      "RTO_INITIATED",
      "RTO_IN_TRANSIT",
      "RTO_DELIVERED",
    ]);
    expect(nextShipmentStatuses("RTO_INITIATED")).toEqual(["RTO_IN_TRANSIT", "RTO_DELIVERED"]);
    expect(nextShipmentStatuses("RTO_IN_TRANSIT")).toEqual(["RTO_DELIVERED"]);
  });

  it("offers nothing for finished shipments", () => {
    expect(nextShipmentStatuses("DELIVERED")).toEqual([]);
    expect(nextShipmentStatuses("RTO_DELIVERED")).toEqual([]);
    expect(nextShipmentStatuses("CANCELLED")).toEqual([]);
  });

  it("only offers statuses the API accepts and the server would apply (newer event)", () => {
    const later = new Date("2026-11-26T12:00:00Z");
    const earlier = new Date("2026-11-26T10:00:00Z");
    for (const current of SHIPMENT_STATUSES) {
      for (const next of nextShipmentStatuses(current)) {
        expect(MANUAL_EVENT_STATUSES).toContain(next);
        expect(shouldApplyShipmentEvent({ current, incoming: next, lastEventAt: earlier, occurredAt: later })).toBe(
          true,
        );
      }
    }
  });
});

describe("trackingUpdateEffects", () => {
  const prepaid = { status: "BOOKED" as const, paymentMode: "PREPAID" as const, codAmount: 0 };

  it("explains the stock deduction on the first handover", () => {
    const effects = trackingUpdateEffects({ orderStatus: "PACKED", shipment: prepaid, target: "PICKED_UP", units: 3 });
    expect(effects).toHaveLength(1);
    expect(effects[0]).toContain("3 units will be deducted from stock");
    expect(
      trackingUpdateEffects({
        orderStatus: "SHIPPED",
        shipment: { ...prepaid, status: "PICKED_UP" },
        target: "IN_TRANSIT",
        units: 3,
      }),
    ).toEqual([]);
  });

  it("mentions the COD collection when a COD parcel is delivered", () => {
    const effects = trackingUpdateEffects({
      orderStatus: "SHIPPED",
      shipment: { status: "OUT_FOR_DELIVERY", paymentMode: "COD", codAmount: 120_000 },
      target: "DELIVERED",
      units: 1,
    });
    expect(effects.join(" ")).toContain("marked as Delivered");
    expect(effects.join(" ")).toContain("cash-on-delivery payment is recorded automatically");
  });

  it("explains that an RTO is inspected before stock comes back", () => {
    const effects = trackingUpdateEffects({
      orderStatus: "SHIPPED",
      shipment: { ...prepaid, status: "RTO_IN_TRANSIT" },
      target: "RTO_DELIVERED",
      units: 2,
    });
    expect(effects.join(" ")).toContain("Stock is restored only after you receive and inspect the parcel");
  });
});

describe("buildTrackingEventPayload", () => {
  const cod = { paymentMode: "COD" as const, codAmount: 250_000 };

  it("sends the COD amount only for a COD delivery and trims text", () => {
    const delivered = buildTrackingEventPayload(
      {
        status: "DELIVERED",
        occurredAt: "2026-11-26T10:00:00.000Z",
        location: " Bengaluru ",
        description: "",
        codCollectedAmount: 250_000,
      },
      cod,
    );
    expect(delivered).toEqual({
      status: "DELIVERED",
      occurredAt: "2026-11-26T10:00:00.000Z",
      location: "Bengaluru",
      codCollectedAmount: 250_000,
    });
    expect(manualShipmentEventSchema.safeParse(delivered).success).toBe(true);

    const inTransit = buildTrackingEventPayload(
      { status: "IN_TRANSIT", location: "", description: "Hub", codCollectedAmount: 250_000 },
      cod,
    );
    expect(inTransit).toEqual({ status: "IN_TRANSIT", description: "Hub" });

    const prepaid = buildTrackingEventPayload(
      { status: "DELIVERED", location: "", description: "", codCollectedAmount: 1 },
      { paymentMode: "PREPAID", codAmount: 0 },
    );
    expect(prepaid).toEqual({ status: "DELIVERED" });
  });
});

describe("shipment creation", () => {
  const base: CreateShipmentFormValues = {
    provider: "MANUAL",
    courierName: " DTDC ",
    awbNumber: "",
    trackingUrl: "",
    ...defaultPackage(2),
    actualCourierCost: null,
    estimatedDeliveryDate: null,
    deliveryNotes: "",
  };

  it("pre-fills a sensible package size for the number of sarees", () => {
    expect(defaultPackage(1)).toEqual({ weightGrams: 500, lengthCm: 35, widthCm: 25, heightCm: 5 });
    expect(defaultPackage(3)).toEqual({ weightGrams: 1500, lengthCm: 35, widthCm: 25, heightCm: 11 });
    expect(defaultPackage(0).weightGrams).toBe(500);
    const large = defaultPackage(500);
    expect(large.weightGrams).toBeLessThanOrEqual(50_000);
    expect(large.heightCm).toBeLessThanOrEqual(300);
  });

  it("builds a manual shipment body without empty optional fields", () => {
    const payload = buildCreateShipmentPayload(ORDER_ID, base);
    expect(payload).toEqual({
      orderId: ORDER_ID,
      provider: "MANUAL",
      courierName: "DTDC",
      weightGrams: 1000,
      lengthCm: 35,
      widthCm: 25,
      heightCm: 8,
    });
    expect(createShipmentSchema.safeParse(payload).success).toBe(true);
  });

  it("includes AWB, tracking link, cost, delivery date and notes when given", () => {
    const payload = buildCreateShipmentPayload(ORDER_ID, {
      ...base,
      awbNumber: "DT123456789IN",
      trackingUrl: "https://www.dtdc.in/track",
      actualCourierCost: 8_000,
      estimatedDeliveryDate: "2026-12-01",
      deliveryNotes: " Fragile ",
    });
    expect(payload).toMatchObject({
      awbNumber: "DT123456789IN",
      trackingUrl: "https://www.dtdc.in/track",
      actualCourierCost: 8_000,
      estimatedDeliveryDate: "2026-12-01",
      deliveryNotes: "Fragile",
    });
    expect(createShipmentSchema.safeParse(payload).success).toBe(true);
  });

  it("drops courier name, AWB and tracking link for courier API bookings", () => {
    const payload = buildCreateShipmentPayload(ORDER_ID, { ...base, provider: "DELHIVERY", awbNumber: "X12345" });
    expect(payload).not.toHaveProperty("courierName");
    expect(payload).not.toHaveProperty("awbNumber");
    expect(createShipmentSchema.safeParse(payload).success).toBe(true);
  });

  it("lets the API schema report a missing courier name for manual shipments", () => {
    const result = createShipmentSchema.safeParse(buildCreateShipmentPayload(ORDER_ID, { ...base, courierName: "  " }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["courierName"]);
  });

  it("offers the manual provider always and API couriers only when configured", () => {
    const providers = [
      { code: "MANUAL" as const, configured: true },
      { code: "DELHIVERY" as const, configured: false },
    ];
    expect(selectableProviders(providers).map((provider) => provider.code)).toEqual(["MANUAL"]);
    expect(
      selectableProviders([
        { code: "MANUAL" as const, configured: false },
        { code: "DELHIVERY" as const, configured: true },
      ]).length,
    ).toBe(2);
  });

  it("starts a new shipment with Delhivery once it is set up, otherwise with Manual", () => {
    expect(preferredShippingProvider([{ code: "MANUAL" }])).toBe("MANUAL");
    expect(preferredShippingProvider([])).toBe("MANUAL");
    expect(preferredShippingProvider([{ code: "MANUAL" }, { code: "DELHIVERY" }])).toBe("DELHIVERY");
    // Only couriers that can be booked reach it: an unconfigured Delhivery is filtered out first.
    const bookable = selectableProviders([
      { code: "MANUAL" as const, configured: true },
      { code: "DELHIVERY" as const, configured: false },
    ]);
    expect(preferredShippingProvider(bookable)).toBe("MANUAL");
  });

  it("allows creating a shipment only for confirmed or packed orders without an active shipment", () => {
    expect(createShipmentBlockedReason("CONFIRMED", false)).toBeNull();
    expect(createShipmentBlockedReason("PACKED", false)).toBeNull();
    expect(createShipmentBlockedReason("CONFIRMED", false, true)).toMatch(/Phone checked/);
    expect(createShipmentBlockedReason("AWAITING_PAYMENT", false)).toMatch(/online payment/);
    expect(createShipmentBlockedReason("PACKED", true)).toContain("already has an active shipment");
    expect(createShipmentBlockedReason("PENDING", false)).toContain("Confirm the order");
    expect(createShipmentBlockedReason("CANCELLED", false)).toContain("cancelled");
    expect(createShipmentBlockedReason("DELIVERED", false)).not.toBeNull();
  });

  it("needs a new Idempotency-Key only after the courier rejected the booking", () => {
    const rejected = new ApiError({
      status: 502,
      code: "PROVIDER_ERROR",
      message: "Delhivery rejected the booking: PIN code not serviceable",
      details: { shipmentId: "01a2174f-1193-7303-887a-dd1ad12b8fe9" },
    });
    expect(courierRejectedBooking(rejected)).toBe(true);
    // Uncertain outcomes keep the key, so a retry can never book twice.
    expect(courierRejectedBooking(new ApiError({ status: 0, code: "NETWORK_ERROR", message: "x" }))).toBe(false);
    expect(courierRejectedBooking(new ApiError({ status: 500, code: "INTERNAL_ERROR", message: "x" }))).toBe(false);
    expect(courierRejectedBooking(new ApiError({ status: 409, code: "CONFLICT", message: "x" }))).toBe(false);
    expect(courierRejectedBooking(new Error("boom"))).toBe(false);
  });
});

describe("safeExternalUrl", () => {
  it("keeps absolute http(s) tracking links", () => {
    expect(safeExternalUrl("https://www.delhivery.com/track/package/123")).toBe(
      "https://www.delhivery.com/track/package/123",
    );
    expect(safeExternalUrl("  http://track.example.in/?awb=DT1 ")).toBe("http://track.example.in/?awb=DT1");
  });

  it("drops anything that is not an http(s) link", () => {
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,hello")).toBeNull();
    expect(safeExternalUrl("/admin/orders")).toBeNull();
    expect(safeExternalUrl("www.dtdc.in/track")).toBeNull();
    expect(safeExternalUrl("https://")).toBeNull();
    expect(safeExternalUrl("   ")).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(undefined)).toBeNull();
  });
});

describe("shipment update payload", () => {
  const manual: ShipmentEditSource = {
    provider: "MANUAL",
    courierName: "DTDC",
    awbNumber: null,
    trackingUrl: null,
    actualCourierCost: null,
    rtoCharges: null,
    estimatedDeliveryDate: null,
    deliveryNotes: null,
  };

  it("sends nothing when nothing changed", () => {
    expect(buildShipmentUpdatePayload(manual, shipmentToFormValues(manual))).toEqual({});
  });

  it("sends only changed fields; cleared values become null", () => {
    const source = { ...manual, awbNumber: "DT1234", actualCourierCost: 9_000, deliveryNotes: "Call first" };
    const payload = buildShipmentUpdatePayload(source, {
      ...shipmentToFormValues(source),
      awbNumber: "DT5678",
      actualCourierCost: null,
      rtoCharges: 4_000,
      estimatedDeliveryDate: "2026-12-02",
      deliveryNotes: "  ",
    });
    expect(payload).toEqual({
      awbNumber: "DT5678",
      actualCourierCost: null,
      rtoCharges: 4_000,
      estimatedDeliveryDate: "2026-12-02",
      deliveryNotes: null,
    });
    expect(updateShipmentSchema.safeParse(payload).success).toBe(true);
  });

  it("never changes the courier name or AWB of an API booking, and keeps the courier's tracking link", () => {
    const api: ShipmentEditSource = {
      ...manual,
      provider: "DELHIVERY",
      courierName: "Delhivery",
      awbNumber: "123",
      trackingUrl: "https://dl/123",
    };
    const payload = buildShipmentUpdatePayload(api, {
      ...shipmentToFormValues(api),
      courierName: "Other",
      awbNumber: "999",
      trackingUrl: "",
      actualCourierCost: 7_500,
    });
    expect(payload).toEqual({ actualCourierCost: 7_500 });
  });

  it("does not empty the courier name of a manual shipment", () => {
    expect(buildShipmentUpdatePayload(manual, { ...shipmentToFormValues(manual), courierName: "  " })).toEqual({});
  });
});

describe("returns", () => {
  const items = [
    { id: ITEM_A, returnableQuantity: 2 },
    { id: ITEM_B, returnableQuantity: 0 },
  ];
  const returnable = new Map([[ITEM_A, 2]]);

  it("lists only returnable items; an RTO starts with every unit", () => {
    expect(returnFormLines(items, "CUSTOMER_RETURN")).toEqual([{ orderItemId: ITEM_A, quantity: 0, damaged: 0 }]);
    expect(returnFormLines(items, "RTO")).toEqual([{ orderItemId: ITEM_A, quantity: 2, damaged: 0 }]);
  });

  it("validates quantities against what can still be returned", () => {
    expect(validateReturnLines([{ orderItemId: ITEM_A, quantity: 0 }], returnable, false)).toEqual({
      issues: [],
      nothingSelected: true,
    });
    expect(validateReturnLines([{ orderItemId: ITEM_A, quantity: 3 }], returnable, false).issues).toEqual([
      { index: 0, field: "quantity", message: "Only 2 units can be returned." },
    ]);
    expect(
      validateReturnLines([{ orderItemId: ITEM_A, quantity: Number.NaN }], returnable, false).issues[0]?.field,
    ).toBe("quantity");
    expect(validateReturnLines([{ orderItemId: ITEM_A, quantity: undefined }], returnable, false).issues).toHaveLength(
      1,
    );
  });

  it("checks damaged units only when the parcel is inspected now", () => {
    expect(
      validateReturnLines([{ orderItemId: ITEM_A, quantity: 2, damaged: Number.NaN }], returnable, false).issues,
    ).toEqual([]);
    expect(validateReturnLines([{ orderItemId: ITEM_A, quantity: 2, damaged: 3 }], returnable, true).issues).toEqual([
      { index: 0, field: "damaged", message: "At most 2 units can be damaged." },
    ]);
    expect(validateReturnLines([{ orderItemId: ITEM_A, quantity: 2, damaged: 1 }], returnable, true)).toEqual({
      issues: [],
      nothingSelected: false,
    });
  });

  it("builds a return body with only the selected items", () => {
    const payload = buildCreateReturnPayload("CUSTOMER_RETURN", {
      reason: "  Colour mismatch ",
      notes: "",
      receiveNow: false,
      lines: [
        { orderItemId: ITEM_A, quantity: 1, damaged: 0 },
        { orderItemId: ITEM_B, quantity: 0, damaged: 0 },
      ],
    });
    expect(payload).toEqual({
      type: "CUSTOMER_RETURN",
      reason: "Colour mismatch",
      items: [{ orderItemId: ITEM_A, quantity: 1 }],
    });
    expect(createReturnSchema.safeParse(payload).success).toBe(true);
  });

  it("adds the inspection split when the parcel is received now", () => {
    const payload = buildCreateReturnPayload("RTO", {
      reason: "Customer refused the parcel",
      notes: " Box torn ",
      receiveNow: true,
      lines: [
        { orderItemId: ITEM_A, quantity: 2, damaged: 1 },
        { orderItemId: ITEM_B, quantity: 1, damaged: 0 },
      ],
    });
    expect(payload).toEqual({
      type: "RTO",
      reason: "Customer refused the parcel",
      notes: "Box torn",
      items: [
        { orderItemId: ITEM_A, quantity: 2 },
        { orderItemId: ITEM_B, quantity: 1 },
      ],
      receive: {
        items: [
          { orderItemId: ITEM_A, restockedQuantity: 1, damagedQuantity: 1 },
          { orderItemId: ITEM_B, restockedQuantity: 1, damagedQuantity: 0 },
        ],
      },
    });
    expect(createReturnSchema.safeParse(payload).success).toBe(true);
  });

  it("records every returned unit as restocked or damaged on receipt", () => {
    expect(inspectionLine(ITEM_A, 3, 1)).toEqual({ orderItemId: ITEM_A, restockedQuantity: 2, damagedQuantity: 1 });
    expect(inspectionLine(ITEM_A, 3, 5)).toEqual({ orderItemId: ITEM_A, restockedQuantity: 0, damagedQuantity: 3 });
    const payload = buildReceivePayload({
      notes: "",
      lines: [
        { orderItemId: ITEM_A, quantity: 2, damaged: 0 },
        { orderItemId: ITEM_B, quantity: 1, damaged: 1 },
      ],
    });
    expect(payload).toEqual({
      items: [
        { orderItemId: ITEM_A, restockedQuantity: 2, damagedQuantity: 0 },
        { orderItemId: ITEM_B, restockedQuantity: 0, damagedQuantity: 1 },
      ],
    });
    expect(receiveReturnSchema.safeParse(payload).success).toBe(true);
  });

  it("summarises an inspection in plain words", () => {
    expect(inspectionSummary([{ restockedQuantity: 2, damagedQuantity: 1 }])).toBe(
      "2 units back in stock, 1 unit recorded as damaged",
    );
    expect(inspectionSummary([{ restockedQuantity: 1, damagedQuantity: 0 }])).toBe("1 unit back in stock");
  });
});
