import { describe, expect, it } from "vitest";

import {
  computeReturnState,
  hasReturnableUnits,
  isFullyReturned,
  type ReturnedUnits,
  validateReceiveLines,
  validateReturnLines,
} from "@/modules/orders/returns.rules";

const items = [
  { id: "item-a", quantity: 3 },
  { id: "item-b", quantity: 1 },
];

describe("computeReturnState", () => {
  it("starts with every ordered unit returnable", () => {
    const state = computeReturnState(items, []);
    expect(state.get("item-a")).toEqual({ ordered: 3, requested: 0, received: 0, returnable: 3 });
    expect(state.get("item-b")).toEqual({ ordered: 1, requested: 0, received: 0, returnable: 1 });
  });

  it("counts requested and received units, ignoring cancelled returns and unknown items", () => {
    const returned: ReturnedUnits[] = [
      { orderItemId: "item-a", quantity: 1, status: "REQUESTED" },
      { orderItemId: "item-a", quantity: 1, status: "RECEIVED" },
      { orderItemId: "item-a", quantity: 1, status: "CANCELLED" },
      { orderItemId: "item-b", quantity: 1, status: "CANCELLED" },
      { orderItemId: "other-order-item", quantity: 5, status: "RECEIVED" },
    ];
    const state = computeReturnState(items, returned);
    expect(state.get("item-a")).toEqual({ ordered: 3, requested: 1, received: 1, returnable: 1 });
    expect(state.get("item-b")).toEqual({ ordered: 1, requested: 0, received: 0, returnable: 1 });
    expect(state.has("other-order-item")).toBe(false);
  });

  it("never reports a negative returnable quantity", () => {
    const state = computeReturnState(items, [{ orderItemId: "item-b", quantity: 4, status: "RECEIVED" }]);
    expect(state.get("item-b")?.returnable).toBe(0);
  });
});

describe("hasReturnableUnits / isFullyReturned", () => {
  it("reports returnable units while any unit is not in a return", () => {
    expect(hasReturnableUnits(computeReturnState(items, []))).toBe(true);
    const partly = computeReturnState(items, [{ orderItemId: "item-a", quantity: 3, status: "REQUESTED" }]);
    expect(hasReturnableUnits(partly)).toBe(true);
    const all = computeReturnState(items, [
      { orderItemId: "item-a", quantity: 3, status: "REQUESTED" },
      { orderItemId: "item-b", quantity: 1, status: "RECEIVED" },
    ]);
    expect(hasReturnableUnits(all)).toBe(false);
  });

  it("is fully returned only when RECEIVED returns cover every ordered unit", () => {
    expect(isFullyReturned(new Map())).toBe(false);
    expect(isFullyReturned(computeReturnState(items, []))).toBe(false);
    // Requested (not yet inspected) units do not count.
    expect(
      isFullyReturned(
        computeReturnState(items, [
          { orderItemId: "item-a", quantity: 3, status: "REQUESTED" },
          { orderItemId: "item-b", quantity: 1, status: "RECEIVED" },
        ]),
      ),
    ).toBe(false);
    // Partial receipt.
    expect(
      isFullyReturned(
        computeReturnState(items, [
          { orderItemId: "item-a", quantity: 2, status: "RECEIVED" },
          { orderItemId: "item-b", quantity: 1, status: "RECEIVED" },
        ]),
      ),
    ).toBe(false);
    // Everything back, across several returns.
    expect(
      isFullyReturned(
        computeReturnState(items, [
          { orderItemId: "item-a", quantity: 2, status: "RECEIVED" },
          { orderItemId: "item-a", quantity: 1, status: "RECEIVED" },
          { orderItemId: "item-b", quantity: 1, status: "RECEIVED" },
        ]),
      ),
    ).toBe(true);
  });
});

describe("validateReturnLines", () => {
  const state = computeReturnState(items, [{ orderItemId: "item-a", quantity: 1, status: "REQUESTED" }]);

  it("accepts quantities within what is still returnable", () => {
    expect(
      validateReturnLines(state, [
        { orderItemId: "item-a", quantity: 2 },
        { orderItemId: "item-b", quantity: 1 },
      ]),
    ).toEqual([]);
  });

  it("rejects items of other orders and duplicated items", () => {
    const issues = validateReturnLines(state, [
      { orderItemId: "nope", quantity: 1 },
      { orderItemId: "item-b", quantity: 1 },
      { orderItemId: "item-b", quantity: 1 },
    ]);
    expect(issues).toEqual([
      { kind: "unknown_item", index: 0, orderItemId: "nope", message: "This item is not part of the order." },
      {
        kind: "duplicate_item",
        index: 2,
        orderItemId: "item-b",
        message: "The same item is listed more than once.",
      },
    ]);
  });

  it.each([0, -1, 1.5])("rejects quantity %s", (quantity) => {
    expect(validateReturnLines(state, [{ orderItemId: "item-a", quantity }])).toEqual([
      expect.objectContaining({ kind: "invalid_quantity", index: 0 }),
    ]);
  });

  it("rejects more units than are still returnable (requested units count)", () => {
    expect(validateReturnLines(state, [{ orderItemId: "item-a", quantity: 3 }])).toEqual([
      {
        kind: "exceeds_returnable",
        index: 0,
        orderItemId: "item-a",
        message: "Only 2 unit(s) of this item can still be returned (requested 3).",
      },
    ]);
    const exhausted = computeReturnState(items, [{ orderItemId: "item-b", quantity: 1, status: "RECEIVED" }]);
    expect(validateReturnLines(exhausted, [{ orderItemId: "item-b", quantity: 1 }])).toEqual([
      expect.objectContaining({
        kind: "exceeds_returnable",
        message: "All units of this item are already returned or part of an open return.",
      }),
    ]);
  });
});

describe("validateReceiveLines", () => {
  const returnItems = [
    { orderItemId: "item-a", quantity: 2 },
    { orderItemId: "item-b", quantity: 1 },
  ];

  it("accepts one inspection line per returned item whose units add up", () => {
    expect(
      validateReceiveLines(returnItems, [
        { orderItemId: "item-b", restockedQuantity: 0, damagedQuantity: 1 },
        { orderItemId: "item-a", restockedQuantity: 1, damagedQuantity: 1 },
      ]),
    ).toEqual([]);
  });

  it("requires restocked + damaged to equal the returned quantity", () => {
    const issues = validateReceiveLines(returnItems, [
      { orderItemId: "item-a", restockedQuantity: 1, damagedQuantity: 0 },
      { orderItemId: "item-b", restockedQuantity: 1, damagedQuantity: 1 },
    ]);
    expect(issues).toEqual([
      {
        kind: "invalid_quantity",
        index: 0,
        orderItemId: "item-a",
        message: "2 unit(s) were returned: record each one as restocked or damaged (got 1).",
      },
      {
        kind: "invalid_quantity",
        index: 1,
        orderItemId: "item-b",
        message: "1 unit(s) were returned: record each one as restocked or damaged (got 2).",
      },
    ]);
  });

  it("rejects negative or fractional quantities", () => {
    expect(
      validateReceiveLines(returnItems, [
        { orderItemId: "item-a", restockedQuantity: 3, damagedQuantity: -1 },
        { orderItemId: "item-b", restockedQuantity: 0.5, damagedQuantity: 0.5 },
      ]).map((issue) => issue.kind),
    ).toEqual(["invalid_quantity", "invalid_quantity"]);
  });

  it("rejects unknown and duplicated items and reports items missing from the inspection", () => {
    const issues = validateReceiveLines(returnItems, [
      { orderItemId: "item-a", restockedQuantity: 2, damagedQuantity: 0 },
      { orderItemId: "item-a", restockedQuantity: 2, damagedQuantity: 0 },
      { orderItemId: "item-x", restockedQuantity: 1, damagedQuantity: 0 },
    ]);
    expect(issues.map(({ kind, index, orderItemId }) => ({ kind, index, orderItemId }))).toEqual([
      { kind: "duplicate_item", index: 1, orderItemId: "item-a" },
      { kind: "unknown_item", index: 2, orderItemId: "item-x" },
      { kind: "missing_item", index: undefined, orderItemId: "item-b" },
    ]);
  });

  it("does not report an item as missing when it already has an issue", () => {
    const issues = validateReceiveLines(
      [{ orderItemId: "item-a", quantity: 2 }],
      [{ orderItemId: "item-a", restockedQuantity: 0, damagedQuantity: 0 }],
    );
    expect(issues.map((issue) => issue.kind)).toEqual(["invalid_quantity"]);
  });
});
