import { describe, expect, it } from "vitest";

import { addPageNumbers, createPdf, renderPdf } from "@/lib/pdf";

/** Number of page objects in a rendered (uncompressed object table) PDF. */
function pageCount(bytes: Uint8Array): number {
  return (
    Buffer.from(bytes)
      .toString("latin1")
      .match(/\/Type \/Page\b/g) ?? []
  ).length;
}

describe("addPageNumbers", () => {
  it("numbers the existing pages without adding blank ones", async () => {
    const single = createPdf({ title: "One page" });
    single.text("Hello");
    addPageNumbers(single);
    expect(pageCount(await renderPdf(single))).toBe(1);

    const double = createPdf({ title: "Two pages" });
    double.text("First");
    double.addPage();
    double.text("Second");
    addPageNumbers(double);
    expect(pageCount(await renderPdf(double))).toBe(2);
  });
});
