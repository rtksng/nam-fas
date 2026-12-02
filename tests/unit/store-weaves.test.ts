import { describe, expect, it } from "vitest";

import { isLightSwatch, swatchColor } from "@/lib/store/colors";
import { groupOccasions, shortCollectionName, weaveLine } from "@/lib/store/weaves";

describe("the shop's words about weaves and occasions", () => {
  it("say where a weave comes from, or what a collection is like", () => {
    expect(weaveLine("Kanjivaram Sarees")).toBe("Kanchipuram, Tamil Nadu");
    expect(weaveLine("Banarasi Silk")).toBe("Varanasi, Uttar Pradesh");
    // A named weave wins over the fabric in the same name.
    expect(weaveLine("Chanderi Silk Sarees")).toBe("Chanderi, Madhya Pradesh");
    expect(weaveLine("Linen Sarees")).toBe("Slubbed linen for warm days");
    expect(weaveLine("Festive Picks")).toBeNull();
  });

  it("shorten a collection's name for menus and titles", () => {
    expect(shortCollectionName("Kanjivaram Sarees")).toBe("Kanjivaram");
    expect(shortCollectionName("Bridal saree")).toBe("Bridal");
    expect(shortCollectionName("Sarees")).toBe("Sarees");
  });

  it("put the wedding week in the order it happens, then the other celebrations", () => {
    const grouped = groupOccasions(
      ["Office", "Wedding", "Haldi", "Diwali gifting", "Reception", "Festive", "mehendi"].map((value) => ({ value })),
    );
    expect(grouped.weddingWeek.map((entry) => entry.value)).toEqual(["Haldi", "mehendi", "Wedding", "Reception"]);
    expect(grouped.celebrations.map((entry) => entry.value)).toEqual(["Festive", "Office", "Diwali gifting"]);
  });

  it("know the swatch of a colour name, and which swatches need an edge", () => {
    expect(swatchColor(" Rani Pink ")).toBe("#d61f69");
    expect(swatchColor("Sunset")).toBeNull();
    expect(isLightSwatch("#ffffff")).toBe(true);
    expect(isLightSwatch("#151515")).toBe(false);
  });
});
