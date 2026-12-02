import { describe, expect, it } from "vitest";

import {
  adjustDateRange,
  isOrderSort,
  ORDER_SORT_MAP,
  toOrdersApiQuery,
} from "@/app/(admin)/admin/orders/_components/orders-list-model";
import { paramFromSorting, sortingFromParam } from "@/components/tables/sorting";
import { listOrdersQuerySchema } from "@/modules/orders/orders.schemas";

describe("orders list query", () => {
  it("passes valid filters through unchanged", () => {
    const query = {
      page: 2,
      pageSize: 50,
      sort: "total_desc",
      search: "priya",
      status: "PENDING",
      paymentStatus: "PARTIALLY_PAID",
      source: "WHATSAPP",
      from: "2026-11-01",
      to: "2026-11-26",
    };
    expect(toOrdersApiQuery(query)).toEqual(query);
    expect(listOrdersQuerySchema.safeParse(toOrdersApiQuery(query)).success).toBe(true);
  });

  it("drops values the API would reject and orders a reversed date range", () => {
    const query = toOrdersApiQuery({
      page: 1,
      pageSize: 20,
      sort: "newest",
      status: "SHIPPING",
      paymentStatus: "paid",
      source: "TELEGRAM",
      from: "2026-11-30",
      to: "2026-11-01",
    });
    expect(query).toEqual({ page: 1, pageSize: 20, from: "2026-11-01", to: "2026-11-30" });
    expect(listOrdersQuerySchema.safeParse(query).success).toBe(true);

    expect(toOrdersApiQuery({ page: 1, pageSize: 20, from: "2026-02-30", to: "yesterday" })).toEqual({
      page: 1,
      pageSize: 20,
    });
  });

  it("recognises the supported sorts", () => {
    expect(isOrderSort("placed_desc")).toBe(true);
    expect(isOrderSort("placed_asc")).toBe(true);
    expect(isOrderSort("total_desc")).toBe(true);
    expect(isOrderSort("total_asc")).toBe(false);
    expect(isOrderSort(undefined)).toBe(false);
  });

  it("maps column sorting to the API sorts (total sorts high to low only)", () => {
    expect(sortingFromParam("placed_asc", ORDER_SORT_MAP)).toEqual([{ id: "placedAt", desc: false }]);
    expect(paramFromSorting([{ id: "grandTotal", desc: true }], ORDER_SORT_MAP)).toBe("total_desc");
    expect(paramFromSorting([{ id: "grandTotal", desc: false }], ORDER_SORT_MAP)).toBeUndefined();
  });
});

describe("date range filter", () => {
  it("moves the other end along when the range would be reversed", () => {
    expect(adjustDateRange({ from: "2026-11-01", to: "2026-11-10" }, { from: "2026-11-15" })).toEqual({
      from: "2026-11-15",
      to: "2026-11-15",
    });
    expect(adjustDateRange({ from: "2026-11-10", to: "2026-11-20" }, { to: "2026-11-05" })).toEqual({
      from: "2026-11-05",
      to: "2026-11-05",
    });
  });

  it("keeps valid ranges and clears an end", () => {
    expect(adjustDateRange({ from: "2026-11-01" }, { to: "2026-11-30" })).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(adjustDateRange({ from: "2026-11-01", to: "2026-11-30" }, { from: "" })).toEqual({
      from: null,
      to: "2026-11-30",
    });
  });
});
