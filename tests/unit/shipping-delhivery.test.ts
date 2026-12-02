import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";
import {
  buildDelhiveryCreatePayload,
  cleanDelhiveryText,
  DELHIVERY_WEBHOOK_HEADER,
  DelhiveryProvider,
  mapDelhiveryStatus,
  parseDelhiveryTimestamp,
} from "@/modules/shipping/providers/delhivery";
import { ShippingProviderError, type ShipmentBookingRequest } from "@/modules/shipping/providers/types";

const request: ShipmentBookingRequest = {
  reference: "0192f0c6-1111-7000-8000-000000000001",
  orderNumber: "ORD-2026-00042",
  orderDate: new Date("2026-11-26T06:30:00Z"),
  paymentMode: "COD",
  codAmount: 249_950,
  declaredValue: 249_950,
  consignee: {
    name: "Priya & Co #1",
    phone: "+919876543210",
    line1: "12; MG Road",
    line2: "Near 100% Mall",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560001",
    country: "India",
  },
  seller: { name: "Saree Shop", address: "1 Silk Street, Bengaluru", gstin: "29ABCDE1234F1Z5", invoiceNumber: null },
  items: [
    { description: "Banarasi Silk Saree", hsnCode: "5007", quantity: 1 },
    { description: "Cotton Saree", hsnCode: "5208", quantity: 2 },
  ],
  package: { weightGrams: 900, lengthCm: 35, widthCm: 25, heightCm: 6 },
};

describe("Delhivery status mapping", () => {
  it.each([
    ["UD", "Manifested", null, "BOOKED"],
    ["UD", "Not Picked", null, "READY_FOR_PICKUP"],
    ["UD", "In Transit", null, "IN_TRANSIT"],
    ["UD", "In­Transit", null, "IN_TRANSIT"],
    ["UD", "Pending", "EOD-74", "DELIVERY_FAILED"],
    ["UD", "Pending", "X-UCI", "IN_TRANSIT"],
    ["UD", "Dispatched", null, "OUT_FOR_DELIVERY"],
    ["DL", "Delivered", null, "DELIVERED"],
    ["RT", "In Transit", null, "RTO_IN_TRANSIT"],
    ["DL", "RTO", null, "RTO_DELIVERED"],
    ["RTO", "RTO", null, "RTO_DELIVERED"],
    ["CN", "Canceled", null, "CANCELLED"],
    ["LT", "Lost", null, null],
  ])("%s/%s (%s) -> %s", (type, status, nsl, expected) => {
    expect(mapDelhiveryStatus(type, status, nsl)).toBe(expected);
  });

  it("parses IST timestamps with T or space separators", () => {
    expect(parseDelhiveryTimestamp("2026-11-26T17:10:42.767")?.toISOString()).toBe("2026-11-26T11:40:42.767Z");
    expect(parseDelhiveryTimestamp("2026-11-26 17:10:42")?.toISOString()).toBe("2026-11-26T11:40:42.000Z");
    expect(parseDelhiveryTimestamp("not a date")).toBeNull();
  });
});

describe("Delhivery payload", () => {
  it("builds a create payload with cleaned text, grams/cm and rupee amounts", () => {
    const payload = buildDelhiveryCreatePayload(request, "Main Warehouse");
    const shipment = payload.shipments[0]!;
    expect(payload.pickup_location.name).toBe("Main Warehouse");
    expect(shipment.name).toBe("Priya Co 1");
    expect(shipment.add).not.toMatch(/[&#%;\\]/);
    expect(shipment.phone).toBe("9876543210");
    expect(shipment.payment_mode).toBe("COD");
    expect(shipment.cod_amount).toBe(2499.5);
    expect(shipment.total_amount).toBe(2499.5);
    expect(shipment.quantity).toBe("3");
    expect(shipment.hsn_code).toBe("5007,5208");
    expect(shipment.weight).toBe(900);
    expect(shipment.order).toBe(request.reference);
    expect(shipment.order_date).toBe("2026-11-26 12:00:00");
    expect(cleanDelhiveryText("a&b#c%d;e\\f")).toBe("a b c d e f");
  });
});

describe("Delhivery adapter HTTP behaviour", () => {
  const provider = new DelhiveryProvider();

  beforeEach(() => {
    Object.assign(process.env, {
      DELHIVERY_API_TOKEN: "test-token",
      DELHIVERY_PICKUP_LOCATION: "Main Warehouse",
      DELHIVERY_WEBHOOK_SECRET: "hook-secret",
      DELHIVERY_BASE_URL: "https://staging-express.delhivery.com",
    });
    resetEnvCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.DELHIVERY_API_TOKEN;
    delete process.env.DELHIVERY_PICKUP_LOCATION;
    delete process.env.DELHIVERY_WEBHOOK_SECRET;
    resetEnvCache();
  });

  it("returns the AWB on success and sends the format=json prefix", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          packages: [{ status: "Success", waybill: "1234567890123", refnum: request.reference }],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await provider.createShipment(request);
    expect(result.awbNumber).toBe("1234567890123");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://staging-express.delhivery.com/api/cmu/create.json");
    expect(String((init as RequestInit).body)).toMatch(/^format=json&data=\{/);
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Token test-token" });
  });

  it("classifies duplicates, rejections and timeouts", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ success: false, packages: [{ status: "Fail", remarks: "Duplicate order id" }] }),
          ),
        ),
    );
    await expect(provider.createShipment(request)).rejects.toMatchObject({ kind: "duplicate" });

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ success: false, rmk: "Non serviceable pincode", packages: [{ status: "Fail" }] }),
          ),
        ),
    );
    await expect(provider.createShipment(request)).rejects.toMatchObject({ kind: "rejected" });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
    await expect(provider.createShipment(request)).rejects.toMatchObject({ kind: "uncertain" });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Bad gateway", { status: 502 })));
    await expect(provider.createShipment(request)).rejects.toBeInstanceOf(ShippingProviderError);
  });

  it("maps serviceability responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            delivery_codes: [{ postal_code: { pin: 560001, pre_paid: "Y", cod: "N", pickup: "Y", remarks: "" } }],
          }),
        ),
      ),
    );
    expect(await provider.checkServiceability({ pincode: "560001", paymentMode: "COD" })).toMatchObject({
      serviceable: false,
      prepaidAvailable: true,
      codAvailable: false,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ delivery_codes: [] }))));
    expect((await provider.checkServiceability({ pincode: "999999", paymentMode: "PREPAID" })).serviceable).toBe(false);
  });

  it("verifies and parses webhooks", () => {
    const headers = new Headers({ [DELHIVERY_WEBHOOK_HEADER]: "hook-secret" });
    expect(provider.verifyWebhook(headers)).toBe(true);
    expect(provider.verifyWebhook(new Headers({ [DELHIVERY_WEBHOOK_HEADER]: "wrong" }))).toBe(false);
    expect(provider.verifyWebhook(new Headers())).toBe(false);

    const body = JSON.stringify({
      Shipment: {
        AWB: "1234567890123",
        ReferenceNo: request.reference,
        NSLCode: "X-UCI",
        Status: {
          Status: "Dispatched",
          StatusType: "UD",
          StatusDateTime: "2026-11-27T10:00:00",
          StatusLocation: "Bengaluru_DC",
        },
      },
    });
    const [envelope] = provider.parseWebhook(body);
    expect(envelope?.awbNumber).toBe("1234567890123");
    expect(envelope?.events[0]?.status).toBe("OUT_FOR_DELIVERY");
    expect(envelope?.events[0]?.occurredAt.toISOString()).toBe("2026-11-27T04:30:00.000Z");
    // The same push twice yields the same dedupe key.
    expect(provider.parseWebhook(body)[0]?.events[0]?.dedupeKey).toBe(envelope?.events[0]?.dedupeKey);
    expect(provider.parseWebhook("not json")).toEqual([]);
  });

  it("parses tracking scans in chronological order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ShipmentData: [
              {
                Shipment: {
                  AWB: "1234567890123",
                  Status: { Status: "Delivered", StatusType: "DL", StatusDateTime: "2026-11-28T15:00:00" },
                  Scans: [
                    { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-11-27T09:00:00" } },
                    { ScanDetail: { Scan: "Manifested", ScanType: "UD", ScanDateTime: "2026-11-26T18:00:00" } },
                    {
                      ScanDetail: {
                        Scan: "Delivered",
                        ScanType: "DL",
                        ScanDateTime: "2026-11-28T15:00:00",
                        StatusDateTime: "2026-11-28T15:00:00",
                      },
                    },
                  ],
                },
              },
            ],
          }),
        ),
      ),
    );
    const result = await provider.trackShipment({ awbNumber: "1234567890123" });
    expect(result.events.map((event) => event.status)).toEqual(["BOOKED", "IN_TRANSIT", "DELIVERED"]);
  });

  it("refuses to run without credentials", async () => {
    delete process.env.DELHIVERY_API_TOKEN;
    resetEnvCache();
    expect(provider.isConfigured()).toBe(false);
    await expect(provider.createShipment(request)).rejects.toMatchObject({ kind: "not_configured" });
  });
});
