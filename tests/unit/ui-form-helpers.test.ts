import { describe, expect, it, vi } from "vitest";

import { FieldRegistry, getFieldRegistry } from "@/components/forms/field-registry";
import { fieldIdFor, flattenFieldErrors } from "@/components/forms/form-errors";
import {
  humanizeEnum,
  labelFor,
  labelOptions,
  ORDER_SOURCE_LABELS,
  PAYMENT_STATUS_LABELS,
} from "@/components/shared/labels";
import { getStatusMeta } from "@/components/shared/status-badge";
import { paramFromSorting, sortingChangeHandler, sortingFromParam, type SortMap } from "@/components/tables/sorting";
import { createIdempotencyKey } from "@/hooks/use-idempotency-key";
import { idempotencyKeySchema } from "@/lib/validation/common";

describe("form errors", () => {
  it("flattens nested React Hook Form errors into dot paths", () => {
    const errors = {
      name: { type: "too_small", message: "Enter at least 2 characters.", ref: { focus: () => undefined } },
      shippingAddress: {
        pincode: { type: "custom", message: "Enter a valid 6-digit PIN code." },
        city: { type: "too_small", message: "City is required." },
      },
      items: Object.assign([undefined, { quantity: { type: "too_small", message: "Quantity must be at least 1." } }], {
        root: { type: "too_small", message: "Add at least one item." },
      }),
      root: { server: { type: "server", message: "Form-level message" } },
      empty: { type: "custom", message: "" },
    };
    expect(flattenFieldErrors(errors)).toEqual([
      { path: "name", message: "Enter at least 2 characters." },
      { path: "shippingAddress.pincode", message: "Enter a valid 6-digit PIN code." },
      { path: "shippingAddress.city", message: "City is required." },
      { path: "items.1.quantity", message: "Quantity must be at least 1." },
      { path: "items", message: "Add at least one item." },
    ]);
    expect(flattenFieldErrors(undefined)).toEqual([]);
  });

  it("derives DOM-safe control ids from field paths", () => {
    expect(fieldIdFor("name")).toBe("field-name");
    expect(fieldIdFor("shippingAddress.pincode")).toBe("field-shippingAddress-pincode");
    expect(fieldIdFor("items.0.quantity")).toBe("field-items-0-quantity");
  });

  it("keeps one registry per form and notifies subscribers", () => {
    const control = {};
    const registry = getFieldRegistry(control);
    expect(getFieldRegistry(control)).toBe(registry);
    expect(getFieldRegistry({})).not.toBe(registry);

    const listener = vi.fn();
    const unsubscribe = registry.subscribe(listener);
    const entry = { label: "Selling price", message: "Enter an amount." };
    const version = registry.getVersion();
    registry.set("sellingPrice", entry);
    expect(registry.get("sellingPrice")).toBe(entry);
    expect(registry.getVersion()).toBeGreaterThan(version);
    registry.remove("sellingPrice", { label: "stale" }); // only the current entry can be removed
    expect(registry.get("sellingPrice")).toBe(entry);
    registry.remove("sellingPrice", entry);
    expect(registry.get("sellingPrice")).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    registry.set("x", {});
    expect(listener).toHaveBeenCalledTimes(2);
    expect(new FieldRegistry().getVersion()).toBe(0);
  });
});

describe("table sorting ↔ API sort values", () => {
  const SORTS = {
    created_desc: { id: "createdAt", desc: true },
    created_asc: { id: "createdAt", desc: false },
    price_asc: { id: "finalPrice", desc: false },
    price_desc: { id: "finalPrice", desc: true },
    name_asc: { id: "name", desc: false },
  } satisfies SortMap;

  it("maps both ways", () => {
    expect(sortingFromParam("price_desc", SORTS)).toEqual([{ id: "finalPrice", desc: true }]);
    expect(sortingFromParam("unknown", SORTS)).toEqual([]);
    expect(sortingFromParam(undefined, SORTS)).toEqual([]);
    expect(paramFromSorting([{ id: "createdAt", desc: false }], SORTS)).toBe("created_asc");
    expect(paramFromSorting([], SORTS)).toBeUndefined();
  });

  it("falls back to the default sort for directions the API does not support", () => {
    expect(paramFromSorting([{ id: "name", desc: true }], SORTS)).toBeUndefined();
    expect(paramFromSorting([{ id: "category", desc: false }], SORTS)).toBeUndefined();
  });

  it("builds an onSortingChange handler for updater functions and values", () => {
    const setSort = vi.fn();
    const current = sortingFromParam("price_asc", SORTS);
    const handler = sortingChangeHandler(current, SORTS, setSort);
    handler((previous) => previous.map((sort) => ({ ...sort, desc: !sort.desc })));
    expect(setSort).toHaveBeenLastCalledWith("price_desc");
    handler([{ id: "name", desc: false }]);
    expect(setSort).toHaveBeenLastCalledWith("name_asc");
  });
});

describe("status badges and labels", () => {
  it("returns human labels and tones for every kind", () => {
    expect(getStatusMeta("order", "PENDING")).toEqual({ label: "Pending", tone: "warning" });
    expect(getStatusMeta("order", "DELIVERED")).toEqual({ label: "Delivered", tone: "success" });
    expect(getStatusMeta("payment", "PARTIALLY_REFUNDED")).toEqual({ label: "Partially refunded", tone: "neutral" });
    expect(getStatusMeta("shipment", "OUT_FOR_DELIVERY")).toEqual({ label: "Out for delivery", tone: "transit" });
    expect(getStatusMeta("shipment", "DELIVERY_FAILED").tone).toBe("danger");
    expect(getStatusMeta("product", "ARCHIVED")).toEqual({ label: "Archived", tone: "muted" });
    expect(getStatusMeta("category", "INACTIVE").tone).toBe("warning");
    expect(getStatusMeta("variant", "ACTIVE").tone).toBe("success");
    expect(getStatusMeta("return", "REQUESTED").label).toBe("Requested");
    expect(getStatusMeta("invoice", "CANCELLED").tone).toBe("muted");
    expect(getStatusMeta("codSettlement", "PARTIALLY_SETTLED").label).toBe("Partially settled");
    expect(getStatusMeta("paymentRecord", "SUCCEEDED").label).toBe("Successful");
    expect(getStatusMeta("stock", "low_stock")).toEqual({ label: "Low stock", tone: "warning" });
  });

  it("falls back gracefully for unknown values", () => {
    expect(getStatusMeta("order", "ON_HOLD" as never)).toEqual({ label: "On hold", tone: "neutral" });
    expect(humanizeEnum("PARTIALLY_PAID")).toBe("Partially paid");
    expect(labelFor(PAYMENT_STATUS_LABELS, "PAID")).toBe("Paid");
    expect(labelFor(PAYMENT_STATUS_LABELS, null)).toBe("—");
  });

  it("builds select options in declaration order", () => {
    expect(labelOptions(ORDER_SOURCE_LABELS).slice(0, 2)).toEqual([
      { value: "WHATSAPP", label: "WhatsApp" },
      { value: "INSTAGRAM", label: "Instagram" },
    ]);
    expect(labelOptions(PAYMENT_STATUS_LABELS, ["PAID", "UNPAID"])).toEqual([
      { value: "PAID", label: "Paid" },
      { value: "UNPAID", label: "Unpaid" },
    ]);
  });
});

describe("idempotency keys", () => {
  it("are unique and accepted by the API's Idempotency-Key validation", () => {
    const keys = new Set(Array.from({ length: 50 }, () => createIdempotencyKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(idempotencyKeySchema.safeParse(key).success).toBe(true);
  });

  it("fall back to getRandomValues when randomUUID is unavailable (plain-http origins)", () => {
    const original = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (array: Uint8Array) => original.getRandomValues(array) });
    try {
      const key = createIdempotencyKey();
      expect(key).toMatch(/^[0-9a-f]{32}$/);
      expect(idempotencyKeySchema.safeParse(key).success).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
