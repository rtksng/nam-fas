import { describe, expect, it } from "vitest";

import {
  formatBpsForInput,
  formatIntegerForInput,
  formatPaiseForInput,
  fromDateTimeLocalValue,
  isBlankValue,
  parseIntegerInput,
  parseMoneyInput,
  parsePercentInput,
  toDateTimeLocalValue,
} from "@/components/forms/input-parsers";

describe("money input (rupees in the UI, integer paise in the form)", () => {
  it("parses rupee text into paise without floating point", () => {
    expect(parseMoneyInput("1499")).toEqual({ kind: "valid", value: 149_900 });
    expect(parseMoneyInput("1,499.5")).toEqual({ kind: "valid", value: 149_950 });
    expect(parseMoneyInput("₹1,499.50")).toEqual({ kind: "valid", value: 149_950 });
    expect(parseMoneyInput(" 0.07 ")).toEqual({ kind: "valid", value: 7 });
    expect(parseMoneyInput("0.1")).toEqual({ kind: "valid", value: 10 });
    expect(parseMoneyInput("19.99")).toEqual({ kind: "valid", value: 1999 }); // 19.99 * 100 = 1998.9999… in floats
    expect(parseMoneyInput("1499.")).toEqual({ kind: "valid", value: 149_900 });
  });

  it("reports empty and invalid text", () => {
    expect(parseMoneyInput("")).toEqual({ kind: "empty" });
    expect(parseMoneyInput("   ")).toEqual({ kind: "empty" });
    for (const text of ["abc", "12.345", "-5", "1e3", "12..5", "₹"]) {
      expect(parseMoneyInput(text), text).toEqual({ kind: "invalid" });
    }
  });

  it("formats paise for editing (no grouping, no .00 noise)", () => {
    expect(formatPaiseForInput(149_900)).toBe("1499");
    expect(formatPaiseForInput(149_950)).toBe("1499.50");
    expect(formatPaiseForInput(7)).toBe("0.07");
    expect(formatPaiseForInput(0)).toBe("0");
    expect(formatPaiseForInput(-1_050)).toBe("-10.50");
    expect(formatPaiseForInput(undefined)).toBe("");
    expect(formatPaiseForInput(null)).toBe("");
    expect(formatPaiseForInput(Number.NaN)).toBe("");
    expect(formatPaiseForInput(1.5)).toBe("");
  });

  it("round-trips every typed amount", () => {
    for (const paise of [1, 99, 100, 101, 149_950, 100_000_000]) {
      const parsed = parseMoneyInput(formatPaiseForInput(paise));
      expect(parsed).toEqual({ kind: "valid", value: paise });
    }
  });
});

describe("percent input (percent in the UI, basis points in the form)", () => {
  it("parses percentages into basis points", () => {
    expect(parsePercentInput("12.5")).toEqual({ kind: "valid", value: 1250 });
    expect(parsePercentInput("18%")).toEqual({ kind: "valid", value: 1800 });
    expect(parsePercentInput("0.05")).toEqual({ kind: "valid", value: 5 });
    expect(parsePercentInput("100")).toEqual({ kind: "valid", value: 10_000 });
    expect(parsePercentInput("")).toEqual({ kind: "empty" });
    expect(parsePercentInput("100.5")).toEqual({ kind: "invalid" });
    expect(parsePercentInput("ten")).toEqual({ kind: "invalid" });
  });

  it("formats basis points for editing", () => {
    expect(formatBpsForInput(1250)).toBe("12.5");
    expect(formatBpsForInput(1800)).toBe("18");
    expect(formatBpsForInput(1205)).toBe("12.05");
    expect(formatBpsForInput(5)).toBe("0.05");
    expect(formatBpsForInput(undefined)).toBe("");
  });
});

describe("whole-number input", () => {
  it("parses integers and rejects decimals or text", () => {
    expect(parseIntegerInput("1,200")).toEqual({ kind: "valid", value: 1200 });
    expect(parseIntegerInput(" 7 ")).toEqual({ kind: "valid", value: 7 });
    expect(parseIntegerInput("")).toEqual({ kind: "empty" });
    expect(parseIntegerInput("2.5")).toEqual({ kind: "invalid" });
    expect(parseIntegerInput("-3")).toEqual({ kind: "invalid" });
    expect(parseIntegerInput("-3", { allowNegative: true })).toEqual({ kind: "valid", value: -3 });
    expect(parseIntegerInput("−4", { allowNegative: true })).toEqual({ kind: "valid", value: -4 });
    expect(parseIntegerInput("-0", { allowNegative: true })).toEqual({ kind: "valid", value: 0 });
    expect(parseIntegerInput("12abc")).toEqual({ kind: "invalid" });
    expect(formatIntegerForInput(42)).toBe("42");
    expect(formatIntegerForInput(null)).toBe("");
  });
});

describe("blank values", () => {
  it("treats undefined, null, empty string and NaN as blank", () => {
    expect(isBlankValue(undefined)).toBe(true);
    expect(isBlankValue(null)).toBe(true);
    expect(isBlankValue("")).toBe(true);
    expect(isBlankValue(Number.NaN)).toBe(true);
    expect(isBlankValue(0)).toBe(false);
    expect(isBlankValue("0")).toBe(false);
  });
});

describe("date-time input in the business time zone", () => {
  it("shows a UTC instant as Asia/Kolkata wall-clock time", () => {
    expect(toDateTimeLocalValue("2026-11-26T08:35:00.000Z", "Asia/Kolkata")).toBe("2026-11-26T14:05");
    expect(toDateTimeLocalValue("2026-11-26T20:00:00.000Z", "Asia/Kolkata")).toBe("2026-11-27T01:30");
    expect(toDateTimeLocalValue("", "Asia/Kolkata")).toBe("");
    expect(toDateTimeLocalValue("not a date", "Asia/Kolkata")).toBe("");
  });

  it("converts wall-clock input back to a UTC ISO string", () => {
    expect(fromDateTimeLocalValue("2026-11-26T14:05", "Asia/Kolkata")).toBe("2026-11-26T08:35:00.000Z");
    expect(fromDateTimeLocalValue("2026-11-27T01:30", "Asia/Kolkata")).toBe("2026-11-26T20:00:00.000Z");
    expect(fromDateTimeLocalValue("2026-11-26T14:05:30", "UTC")).toBe("2026-11-26T14:05:30.000Z");
  });

  it("rejects incomplete or impossible values", () => {
    expect(fromDateTimeLocalValue("", "Asia/Kolkata")).toBeNull();
    expect(fromDateTimeLocalValue("2026-11-26", "Asia/Kolkata")).toBeNull();
    expect(fromDateTimeLocalValue("2026-02-30T10:00", "Asia/Kolkata")).toBeNull();
    expect(fromDateTimeLocalValue("2026-11-26T24:00", "Asia/Kolkata")).toBeNull();
  });

  it("round-trips", () => {
    const iso = "2027-03-31T18:29:00.000Z";
    expect(fromDateTimeLocalValue(toDateTimeLocalValue(iso, "Asia/Kolkata"), "Asia/Kolkata")).toBe(iso);
  });
});
