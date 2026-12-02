import { describe, expect, it } from "vitest";

import { formatPdfMoney, pdfCurrency, sanitizePdfText, scriptRuns, unicodeFontsAvailable } from "@/lib/pdf";

/** The PDFs' fonts (assets/fonts, src/lib/pdf/index.ts). */
describe("PDF fonts", () => {
  it("are installed, so money prints with ₹", () => {
    expect(unicodeFontsAvailable()).toBe(true);
    expect(pdfCurrency()).toBe("₹");
    expect(formatPdfMoney(149_950)).toBe("₹1,499.50");
    expect(formatPdfMoney(-10_000)).toBe("-₹100.00");
  });

  it("keep Latin with accents, punctuation, ₹ and Hindi, and print other scripts and emoji as ?", () => {
    expect(sanitizePdfText("Café ₹ कमल – “ok”")).toBe("Café ₹ कमल – “ok”");
    expect(sanitizePdfText("சென்னை 😀")).toBe("?????? ?");
    expect(sanitizePdfText(null)).toBe("");
  });

  it("split text into Hindi and other runs, a space staying in the run it sits in", () => {
    expect(scriptRuns("12 MG Road सदर बाजार, Delhi")).toEqual([
      { text: "12 MG Road ", devanagari: false },
      { text: "सदर बाजार", devanagari: true },
      { text: ", Delhi", devanagari: false },
    ]);
    expect(scriptRuns("Plain text")).toEqual([{ text: "Plain text", devanagari: false }]);
  });
});
