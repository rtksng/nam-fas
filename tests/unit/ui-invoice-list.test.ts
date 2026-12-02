import { describe, expect, it } from "vitest";

import { monthOption, recentMonths } from "@/app/(admin)/admin/orders/invoices/_components/invoice-list-model";

describe("the invoice list's months", () => {
  it("lists this month and the eleven before it, newest first, across the year end", () => {
    const months = recentMonths("2026-12-01");
    expect(months).toHaveLength(12);
    expect(months[0]).toEqual({ value: "2026-12", label: "December 2026", from: "2026-12-01", to: "2026-12-31" });
    expect(months[11]).toEqual({ value: "2026-01", label: "January 2026", from: "2026-01-01", to: "2026-01-31" });
    expect(recentMonths("2027-02-14", 3).map((month) => month.value)).toEqual(["2027-02", "2027-01", "2026-12"]);
  });

  it("knows each month's last day, leap years included, and refuses anything else", () => {
    expect(monthOption("2028-02")?.to).toBe("2028-02-29");
    expect(monthOption("2027-02")?.to).toBe("2027-02-28");
    expect(monthOption("2026-11")?.to).toBe("2026-11-30");
    for (const value of ["2026-13", "2026-00", "26-11", "2026-1", "", null, undefined, "1999-12"]) {
      expect(monthOption(value), String(value)).toBeNull();
    }
  });
});
