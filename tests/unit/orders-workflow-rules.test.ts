import { describe, expect, it } from "vitest";

import {
  allowedManualTransitions,
  describeDisallowedUpdate,
  disallowedUpdateFields,
  isSellable,
  ORDER_UPDATE_FIELD_GROUP,
  ORDER_UPDATE_FIELDS,
  PRICING_UPDATE_FIELDS,
  RETURN_REQUIRED_STATUS,
  returnOptions,
  statusPhrase,
  TARGETS_BLOCKED_BY_ACTIVE_SHIPMENT,
} from "@/modules/orders/order-workflow.rules";
import {
  MANUAL_STATUS_TARGETS,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  orderEditability,
  type OrderStatusValue,
} from "@/modules/orders/orders.rules";

describe("isSellable", () => {
  it("allows ACTIVE and INACTIVE products with an ACTIVE variant", () => {
    expect(isSellable("ACTIVE", "ACTIVE")).toBe(true);
    expect(isSellable("INACTIVE", "ACTIVE")).toBe(true);
  });

  it("rejects draft or archived products", () => {
    expect(isSellable("DRAFT", "ACTIVE")).toBe(false);
    expect(isSellable("ARCHIVED", "ACTIVE")).toBe(false);
  });

  it("rejects inactive or archived variants even on an active product", () => {
    expect(isSellable("ACTIVE", "INACTIVE")).toBe(false);
    expect(isSellable("ACTIVE", "ARCHIVED")).toBe(false);
    expect(isSellable("INACTIVE", "ARCHIVED")).toBe(false);
  });
});

describe("allowedManualTransitions", () => {
  const cases: [OrderStatusValue, string[], string[]][] = [
    // status, without active shipment, with active shipment
    ["PENDING", ["CONFIRMED", "CANCELLED"], ["CONFIRMED"]],
    ["CONFIRMED", ["PACKED", "SHIPPED", "DELIVERED", "CANCELLED"], ["PACKED"]],
    ["PACKED", ["SHIPPED", "DELIVERED", "CANCELLED"], []],
    ["SHIPPED", ["DELIVERED"], []],
    ["DELIVERED", [], []],
    ["CANCELLED", [], []],
    ["RETURNED", [], []],
  ];

  it.each(cases)("%s → %j (no shipment), %j (active shipment)", (status, withoutShipment, withShipment) => {
    expect(allowedManualTransitions(status, { hasActiveShipment: false })).toEqual(withoutShipment);
    expect(allowedManualTransitions(status, { hasActiveShipment: true })).toEqual(withShipment);
  });

  it("never offers RETURNED (reached only through returns)", () => {
    for (const status of ORDER_STATUSES) {
      for (const hasActiveShipment of [false, true]) {
        const targets: readonly string[] = allowedManualTransitions(status, { hasActiveShipment });
        expect(targets).not.toContain("RETURNED");
      }
    }
  });

  it("only offers state-machine successors that the status endpoint accepts", () => {
    const manual: readonly string[] = MANUAL_STATUS_TARGETS;
    for (const status of ORDER_STATUSES) {
      for (const target of allowedManualTransitions(status, { hasActiveShipment: false })) {
        expect(ORDER_TRANSITIONS[status]).toContain(target);
        expect(manual).toContain(target);
      }
    }
  });

  it("hands SHIPPED, DELIVERED and CANCELLED over to the shipment while one is active", () => {
    expect([...TARGETS_BLOCKED_BY_ACTIVE_SHIPMENT].sort()).toEqual(["CANCELLED", "DELIVERED", "SHIPPED"]);
  });
});

describe("update field rules", () => {
  it("maps every updatable field to an editability group", () => {
    for (const field of ORDER_UPDATE_FIELDS) {
      expect(["items", "addresses", "internalNotes"]).toContain(ORDER_UPDATE_FIELD_GROUP[field]);
    }
    // Fields that trigger re-pricing are only editable while the order is pending.
    for (const field of PRICING_UPDATE_FIELDS) expect(ORDER_UPDATE_FIELD_GROUP[field]).toBe("items");
  });

  it("allows everything while PENDING", () => {
    expect(disallowedUpdateFields("PENDING", ORDER_UPDATE_FIELDS)).toEqual([]);
  });

  it.each(["CONFIRMED", "PACKED"] as const)("allows only addresses and notes while %s", (status) => {
    expect(disallowedUpdateFields(status, ORDER_UPDATE_FIELDS)).toEqual([
      "items",
      "orderDiscount",
      "shippingCharge",
      "codFee",
      "source",
      "paymentMode",
      "placedAt",
    ]);
    expect(
      disallowedUpdateFields(status, ["shippingAddress", "billingAddress", "customerNotes", "internalNotes"]),
    ).toEqual([]);
  });

  it.each(["SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"] as const)(
    "allows only internal notes while %s",
    (status) => {
      expect(disallowedUpdateFields(status, ORDER_UPDATE_FIELDS)).toEqual(
        ORDER_UPDATE_FIELDS.filter((field) => field !== "internalNotes"),
      );
      expect(disallowedUpdateFields(status, ["internalNotes"])).toEqual([]);
    },
  );

  it("agrees with orderEditability for every status and field", () => {
    for (const status of ORDER_STATUSES) {
      const editability = orderEditability(status);
      for (const field of ORDER_UPDATE_FIELDS) {
        const allowed = disallowedUpdateFields(status, [field]).length === 0;
        expect(allowed).toBe(editability[ORDER_UPDATE_FIELD_GROUP[field]]);
      }
    }
  });

  it("explains rejected updates in plain language", () => {
    expect(describeDisallowedUpdate("CONFIRMED", ["items"])).toBe(
      "The items cannot be changed because the order is confirmed. Only the shipping and billing addresses, customer notes and internal notes can be changed after confirmation.",
    );
    expect(describeDisallowedUpdate("PACKED", ["items", "orderDiscount", "shippingCharge"])).toBe(
      "The items, order discount and shipping charge cannot be changed because the order is packed. Only the shipping and billing addresses, customer notes and internal notes can be changed after confirmation.",
    );
    expect(describeDisallowedUpdate("SHIPPED", ["shippingAddress", "customerNotes"])).toBe(
      "The shipping address and customer notes cannot be changed because the order is shipped. Only internal notes can be changed now.",
    );
    expect(describeDisallowedUpdate("CANCELLED", ["paymentMode"])).toBe(
      "The payment mode cannot be changed because the order is cancelled. Only internal notes can be changed now.",
    );
  });

  it("uses lower-case status labels in sentences", () => {
    expect(statusPhrase("PENDING")).toBe("pending");
    expect(statusPhrase("RETURNED")).toBe("returned");
  });
});

describe("returnOptions", () => {
  it("requires DELIVERED for customer returns and SHIPPED for returns to origin", () => {
    expect(RETURN_REQUIRED_STATUS).toEqual({ CUSTOMER_RETURN: "DELIVERED", RTO: "SHIPPED" });
    expect(returnOptions("DELIVERED", true)).toEqual({ customerReturn: true, rto: false });
    expect(returnOptions("SHIPPED", true)).toEqual({ customerReturn: false, rto: true });
  });

  it("offers nothing when every unit is already returned or part of an open return", () => {
    expect(returnOptions("DELIVERED", false)).toEqual({ customerReturn: false, rto: false });
    expect(returnOptions("SHIPPED", false)).toEqual({ customerReturn: false, rto: false });
  });

  it.each(["PENDING", "CONFIRMED", "PACKED", "CANCELLED", "RETURNED"] as const)("offers nothing while %s", (status) => {
    expect(returnOptions(status, true)).toEqual({ customerReturn: false, rto: false });
  });
});
