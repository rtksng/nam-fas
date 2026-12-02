import { describe, expect, it } from "vitest";

import {
  adjustmentFormSchema,
  allowedAdjustmentKinds,
  describeAdjustmentResult,
  emptyAdjustmentValues,
  mapAdjustmentIssuePath,
  previewAdjustment,
  reconcileLimitNote,
  toAdjustmentPayload,
  toAdjustmentRequest,
  validateAdjustmentValues,
  type AdjustmentFormValues,
} from "@/app/(admin)/admin/inventory/_components/adjustment-model";
import { stockAdjustmentSchema } from "@/modules/inventory/inventory.schemas";
import type { InventoryMovementDto, StockAdjustmentResultDto } from "@/modules/inventory/inventory.types";

const balances = { physical: 10, reserved: 3, available: 7, damaged: 2 };

function values(overrides: Partial<AdjustmentFormValues>): AdjustmentFormValues {
  return { ...emptyAdjustmentValues(overrides.kind ?? "replenish"), ...overrides };
}

describe("toAdjustmentPayload", () => {
  it("maps every kind to the API body accepted by stockAdjustmentSchema", () => {
    const cases: [AdjustmentFormValues, unknown][] = [
      [values({ kind: "replenish", quantity: 5 }), { kind: "replenish", quantity: 5 }],
      [
        values({ kind: "replenish", quantity: 5, reason: "  New delivery  " }),
        { kind: "replenish", quantity: 5, reason: "New delivery" },
      ],
      [values({ kind: "adjust", quantity: 2, reason: "Found two" }), { kind: "adjust", delta: 2, reason: "Found two" }],
      [
        values({ kind: "adjust", direction: "remove", quantity: 2, reason: "Counted twice" }),
        { kind: "adjust", delta: -2, reason: "Counted twice" },
      ],
      [values({ kind: "damage", quantity: 1, reason: "Stained" }), { kind: "damage", quantity: 1, reason: "Stained" }],
      [
        values({ kind: "write_off_damaged", quantity: 2, reason: "Disposed" }),
        { kind: "write_off_damaged", quantity: 2, reason: "Disposed" },
      ],
      [
        values({ kind: "reconcile", countedQuantity: 0, reason: "Shelf count" }),
        { kind: "reconcile", countedQuantity: 0, reason: "Shelf count" },
      ],
    ];
    for (const [input, expected] of cases) {
      const payload = toAdjustmentPayload(input);
      expect(payload).toEqual(expected);
      expect(stockAdjustmentSchema.safeParse(payload).success).toBe(true);
    }
  });

  it("maps API issue paths to form fields", () => {
    expect(mapAdjustmentIssuePath("delta")).toBe("quantity");
    expect(mapAdjustmentIssuePath("quantity")).toBe("quantity");
    expect(mapAdjustmentIssuePath("countedQuantity")).toBe("countedQuantity");
    expect(mapAdjustmentIssuePath("reason")).toBe("reason");
    expect(mapAdjustmentIssuePath("kind")).toBeNull();
    expect(mapAdjustmentIssuePath("")).toBeNull();
  });
});

describe("validateAdjustmentValues", () => {
  const messages = (input: AdjustmentFormValues) =>
    Object.fromEntries(validateAdjustmentValues(input).map((issue) => [issue.field, issue.message]));

  it("accepts complete values and an optional replenishment reason", () => {
    expect(validateAdjustmentValues(values({ kind: "replenish", quantity: 3 }))).toEqual([]);
    expect(validateAdjustmentValues(values({ kind: "reconcile", countedQuantity: 0, reason: "Count" }))).toEqual([]);
  });

  it("asks for missing numbers and reasons in plain words", () => {
    const damage = messages(values({ kind: "damage" }));
    expect(Object.keys(damage).sort()).toEqual(["quantity", "reason"]);
    expect(damage.reason).toBe("Enter a reason for this change.");
    expect(messages(values({ kind: "reconcile", reason: "Count" })).countedQuantity).toBeTruthy();
    expect(messages(values({ kind: "damage", quantity: 1, reason: "ab" })).reason).toBe(
      "Reason must be at least 3 characters.",
    );
  });

  it("checks the correction quantity as a positive number of units", () => {
    expect(messages(values({ kind: "adjust", quantity: 0, reason: "Fix" })).quantity).toBe(
      "Quantity must be at least 1.",
    );
    expect(messages(values({ kind: "adjust", direction: "remove", quantity: 100_001, reason: "Fix" })).quantity).toBe(
      "Quantity must be at most 100000.",
    );
    expect(messages(values({ kind: "adjust", quantity: Number.NaN, reason: "Fix" })).quantity).toBeTruthy();
  });

  it("feeds React Hook Form through adjustmentFormSchema", () => {
    const result = adjustmentFormSchema.safeParse(values({ kind: "write_off_damaged", quantity: 1.5, reason: "" }));
    expect(result.success).toBe(false);
    const paths = result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
    expect(paths.sort()).toEqual(["quantity", "reason"]);
    expect(adjustmentFormSchema.safeParse(values({ kind: "replenish", quantity: 4 })).success).toBe(true);
  });
});

describe("previewAdjustment", () => {
  it("is incomplete until a whole number is entered", () => {
    expect(previewAdjustment(balances, values({ kind: "replenish" }))).toEqual({ status: "incomplete" });
    expect(previewAdjustment(balances, values({ kind: "replenish", quantity: Number.NaN }))).toEqual({
      status: "incomplete",
    });
    expect(previewAdjustment(balances, values({ kind: "damage", quantity: 0 }))).toEqual({ status: "incomplete" });
    expect(toAdjustmentRequest(values({ kind: "reconcile", countedQuantity: -1 }))).toBeNull();
  });

  it("previews each kind like the server", () => {
    const after = (input: AdjustmentFormValues) => {
      const preview = previewAdjustment(balances, input);
      if (preview.status !== "ok") throw new Error(`expected ok, got ${preview.status}`);
      return preview.plan.after;
    };
    expect(after(values({ kind: "replenish", quantity: 5 }))).toEqual({
      physical: 15,
      reserved: 3,
      available: 12,
      damaged: 2,
    });
    expect(after(values({ kind: "adjust", direction: "remove", quantity: 7 }))).toEqual({
      physical: 3,
      reserved: 3,
      available: 0,
      damaged: 2,
    });
    expect(after(values({ kind: "damage", quantity: 2 }))).toEqual({
      physical: 8,
      reserved: 3,
      available: 5,
      damaged: 4,
    });
    expect(after(values({ kind: "write_off_damaged", quantity: 2 }))).toEqual({
      physical: 10,
      reserved: 3,
      available: 7,
      damaged: 0,
    });
    expect(after(values({ kind: "reconcile", countedQuantity: 4 }))).toEqual({
      physical: 4,
      reserved: 3,
      available: 1,
      damaged: 2,
    });
  });

  it("explains changes the server would reject", () => {
    const remove = previewAdjustment(balances, values({ kind: "adjust", direction: "remove", quantity: 8 }));
    expect(remove).toMatchObject({ status: "problem", field: "quantity" });
    expect(remove.status === "problem" && remove.message).toContain("7");

    expect(previewAdjustment(balances, values({ kind: "damage", quantity: 8 }))).toMatchObject({
      status: "problem",
      field: "quantity",
    });
    expect(previewAdjustment(balances, values({ kind: "write_off_damaged", quantity: 3 }))).toMatchObject({
      status: "problem",
      field: "quantity",
      message: "Only 2 damaged unit(s) are recorded for this item.",
    });
    const count = previewAdjustment(balances, values({ kind: "reconcile", countedQuantity: 2 }));
    expect(count).toMatchObject({ status: "problem", field: "countedQuantity" });
  });

  it("recognises a physical count that matches the records", () => {
    const preview = previewAdjustment(balances, values({ kind: "reconcile", countedQuantity: 10 }));
    expect(preview.status === "ok" && preview.plan.movementType).toBeNull();
  });
});

describe("adjustment kinds and messages", () => {
  it("allows only counts and damaged write-offs for archived items", () => {
    expect(allowedAdjustmentKinds(false)).toEqual(["replenish", "adjust", "damage", "write_off_damaged", "reconcile"]);
    expect(allowedAdjustmentKinds(true)).toEqual(["write_off_damaged", "reconcile"]);
  });

  it("explains the reserved-units limit of a physical count", () => {
    expect(reconcileLimitNote(0)).toBeNull();
    expect(reconcileLimitNote(1)).toContain("1 unit reserved");
    expect(reconcileLimitNote(3)).toContain("3 units reserved");
  });

  it("describes a saved adjustment", () => {
    const movement = {
      stockBefore: 10,
      stockAfter: 8,
      damagedBefore: 2,
      damagedAfter: 4,
    } as InventoryMovementDto;
    const base = { inventory: {} as StockAdjustmentResultDto["inventory"], countMatched: false, note: null };
    expect(describeAdjustmentResult({ ...base, movement })).toBe("On hand 10 → 8, Damaged 2 → 4");
    expect(
      describeAdjustmentResult({ ...base, movement: null, countMatched: true, note: "The counted quantity matches." }),
    ).toBe("The counted quantity matches.");
  });
});
