import { describe, expect, it } from "vitest";

import {
  endOfZonedDayExclusive,
  financialYear,
  isValidTimeZone,
  startOfZonedDay,
  toZonedDateOnly,
  zonedYear,
} from "@/lib/datetime";
import { updateSettingsSchema } from "@/modules/settings/settings.schemas";

describe("isValidTimeZone", () => {
  it("accepts IANA zone names and UTC", () => {
    for (const zone of [
      "Asia/Kolkata",
      "Asia/Calcutta",
      "UTC",
      "Europe/London",
      "America/Argentina/Buenos_Aires",
      "Etc/GMT+5",
    ]) {
      expect(isValidTimeZone(zone), zone).toBe(true);
    }
  });

  it("rejects abbreviations, raw offsets and unknown names that PostgreSQL would misread", () => {
    for (const zone of ["IST", "+05:30", "GMT+5:30", "Asia/Nowhere", "", "Asia/Kolkata; DROP TABLE"]) {
      expect(isValidTimeZone(zone), zone).toBe(false);
    }
  });

  it("is enforced by the settings schema", () => {
    expect(updateSettingsSchema.safeParse({ timeZone: "IST" }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ timeZone: "Asia/Kolkata" }).success).toBe(true);
  });
});

describe("business-day boundaries (Asia/Kolkata, UTC+05:30)", () => {
  it("maps a business-local day to UTC instants", () => {
    expect(startOfZonedDay("2026-11-26", "Asia/Kolkata").toISOString()).toBe("2026-11-25T18:30:00.000Z");
    expect(endOfZonedDayExclusive("2026-11-26", "Asia/Kolkata").toISOString()).toBe("2026-11-26T18:30:00.000Z");
  });

  it("assigns late-evening UTC instants to the next local day and year", () => {
    expect(toZonedDateOnly(new Date("2026-11-25T20:00:00Z"), "Asia/Kolkata")).toBe("2026-11-26");
    expect(zonedYear(new Date("2026-12-31T19:00:00Z"), "Asia/Kolkata")).toBe(2027);
  });

  it("uses the Indian financial year (April–March)", () => {
    expect(financialYear(new Date("2026-11-26T06:00:00Z"), "Asia/Kolkata")).toEqual({
      label: "2026-27",
      short: "2627",
      startYear: 2026,
    });
    expect(financialYear(new Date("2027-03-31T18:29:00Z"), "Asia/Kolkata").label).toBe("2026-27");
    expect(financialYear(new Date("2027-03-31T18:30:00Z"), "Asia/Kolkata").label).toBe("2027-28");
  });
});
