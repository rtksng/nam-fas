import { describe, expect, it } from "vitest";

import {
  codFilterFromParam,
  codStatusQuery,
  codTotalsHeading,
  codTotalsNote,
  remainingToSettle,
  remittanceDefaults,
  remittancePreview,
  remittanceSchema,
  toRemittancePayload,
} from "@/app/(admin)/admin/orders/cod-settlements/_components/cod-settlement-model";
import { listCodSettlementsQuerySchema, updateCodSettlementSchema } from "@/modules/payments/payments.schemas";
import type { CodSettlementDto } from "@/modules/payments/payments.types";

const settlement: CodSettlementDto = {
  id: "settlement-1",
  shipmentId: "shipment-1",
  orderId: "order-1",
  orderNumber: "ORD-2026-00031",
  paymentId: "payment-1",
  provider: "MANUAL",
  courierName: "DTDC",
  awbNumber: "D123456789",
  codAmount: 250000,
  collectedAmount: 250000,
  collectedAt: "2026-11-20T10:00:00.000Z",
  settledAmount: 100000,
  deductionAmount: 5000,
  pendingAmount: 145000,
  status: "PARTIALLY_SETTLED",
  settlementReference: "UTR-1",
  settledAt: "2026-11-22T10:00:00.000Z",
  notes: null,
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-22T10:00:00.000Z",
};

describe("COD status filter", () => {
  it("defaults to unsettled and accepts the known filters", () => {
    expect(codFilterFromParam(undefined)).toBe("UNSETTLED");
    expect(codFilterFromParam("bogus")).toBe("UNSETTLED");
    expect(codFilterFromParam("SETTLED")).toBe("SETTLED");
    expect(codFilterFromParam("ALL")).toBe("ALL");
  });

  it("maps filters to the API status (all = no status)", () => {
    expect(codStatusQuery("ALL")).toBeUndefined();
    for (const filter of ["UNSETTLED", "PENDING", "PARTIALLY_SETTLED", "SETTLED"] as const) {
      expect(codStatusQuery(filter)).toBe(filter);
      expect(listCodSettlementsQuerySchema.safeParse({ status: codStatusQuery(filter) }).success).toBe(true);
    }
  });

  it("says that the totals cover only the parcels in the current view", () => {
    expect(codTotalsHeading("UNSETTLED", 3)).toBe("Totals for the unsettled parcels listed below (3)");
    expect(codTotalsHeading("PARTIALLY_SETTLED", undefined)).toBe(
      "Totals for the partially settled parcels listed below",
    );
    expect(codTotalsHeading("ALL", 12)).toBe("Totals for all COD parcels (12)");
    expect(codTotalsNote("UNSETTLED")).toBe("Parcels the couriers have fully paid for are not counted here.");
    expect(codTotalsNote("SETTLED")).toBe("Parcels in the other views are not counted here.");
    expect(codTotalsNote("ALL")).toBeNull();
  });
});

describe("remittance form", () => {
  const schema = remittanceSchema(settlement.collectedAmount);

  it("starts from the amounts recorded so far, with an empty date", () => {
    expect(remittanceDefaults(settlement)).toEqual({
      settledAmount: 100000,
      deductionAmount: 5000,
      settlementReference: "UTR-1",
      settledAt: undefined,
      notes: "",
    });
  });

  it("does not back-date a later remittance to the previous one", () => {
    // Second remittance: only the cumulative amount changes; the server dates it "now".
    const payload = toRemittancePayload(schema.parse({ ...remittanceDefaults(settlement), settledAmount: 245000 }));
    expect(payload).not.toHaveProperty("settledAt");
    expect(payload).toMatchObject({ settledAmount: 245000, deductionAmount: 5000, settlementReference: "UTR-1" });
  });

  it("does not allow more than the courier collected", () => {
    const result = schema.safeParse({ ...remittanceDefaults(settlement), settledAmount: 246000 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      path: ["settledAmount"],
      message: "The amount received plus deductions cannot be more than the ₹2,500.00 the courier collected.",
    });
    expect(schema.safeParse({ ...remittanceDefaults(settlement), settledAmount: 245000 }).success).toBe(true);
  });

  it("rejects negative amounts, future dates and long text", () => {
    const paths = (values: Record<string, unknown>) =>
      schema
        .safeParse({ ...remittanceDefaults(settlement), ...values })
        .error?.issues.map((issue) => issue.path.join("."));
    expect(paths({ deductionAmount: -1 })).toEqual(["deductionAmount"]);
    expect(paths({ settledAt: new Date(Date.now() + 3_600_000).toISOString() })).toEqual(["settledAt"]);
    expect(paths({ settlementReference: "x".repeat(121) })).toEqual(["settlementReference"]);
  });

  it("builds the PATCH body with cumulative amounts and cleared text", () => {
    const values = schema.parse({
      settledAmount: 245000,
      deductionAmount: 5000,
      settlementReference: "  ",
      settledAt: undefined,
      notes: " Weekly remittance ",
    });
    const payload = toRemittancePayload(values);
    expect(payload).toEqual({
      settledAmount: 245000,
      deductionAmount: 5000,
      settlementReference: null,
      notes: "Weekly remittance",
    });
    expect(updateCodSettlementSchema.safeParse(payload).success).toBe(true);

    const dated = toRemittancePayload(schema.parse({ ...values, settledAt: "2026-11-25T09:00:00.000Z" }));
    expect(dated.settledAt).toBe("2026-11-25T09:00:00.000Z");
    expect(updateCodSettlementSchema.safeParse(dated).success).toBe(true);
  });

  it("previews the pending amount and status", () => {
    expect(remittancePreview(250000, 245000, 5000)).toEqual({ pending: 0, status: "SETTLED" });
    expect(remittancePreview(250000, 100000, 0)).toEqual({ pending: 150000, status: "PARTIALLY_SETTLED" });
    expect(remittancePreview(250000, 0, 0)).toEqual({ pending: 250000, status: "PENDING" });
    expect(remittancePreview(250000, 300000, 0)).toBeNull();
    expect(remittancePreview(250000, undefined, 0)).toBeNull();
    expect(remittancePreview(250000, Number.NaN, 0)).toBeNull();
  });

  it("works out the amount that settles the parcel", () => {
    expect(remainingToSettle(250000, 5000)).toBe(245000);
    expect(remainingToSettle(250000, undefined)).toBe(250000);
    expect(remainingToSettle(250000, 300000)).toBe(0);
  });
});
