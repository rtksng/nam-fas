import { describe, expect, it } from "vitest";

import {
  addCartLine,
  canAddToCart,
  cartUnitCount,
  parseCartLines,
  removeCartLine,
  setCartLineQuantity,
} from "@/lib/store/cart-lines";
import { formatPrice, formatShopPhone, whatsappHref } from "@/lib/store/format";
import {
  hasFilters,
  hasValue,
  listingHref,
  listingQuery,
  priceBandsFor,
  readListingState,
  toggleValue,
} from "@/lib/store/listing";
import { safeNextPath } from "@/lib/store/next-path";
import { searchWords } from "@/modules/catalog/catalog.rules";

/** The shop's pages (storefront step 8): the pure helpers behind them. */

const A = "0190f3a2-1111-7000-8000-000000000001";
const B = "0190f3a2-2222-7000-8000-000000000002";

describe("the address to come back to after signing in", () => {
  it("is a path on the shop", () => {
    expect(safeNextPath("/checkout")).toBe("/checkout");
    expect(safeNextPath("/account/orders/abc?placed=1#top")).toBe("/account/orders/abc?placed=1#top");
    expect(safeNextPath(undefined)).toBe("/account");
    expect(safeNextPath("", "/cart")).toBe("/cart");
  });

  it("is never another site, an admin page, the API or the sign-in page itself", () => {
    for (const value of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/x",
      "javascript:alert(1)",
      "checkout",
      "/admin/orders",
      "/ADMIN",
      "/login",
      "/api/customer/me",
      "/sign-in?next=/x",
      "/ checkout",
      "/check\tout",
      `/${"a".repeat(600)}`,
      // Dot segments that would resolve to another site (security review, 30 Nov 2026).
      "/.//evil.example",
      "/%2e//evil.example/login",
      "/account/..//evil.example",
      "/./%2f/evil.example",
    ]) {
      expect(safeNextPath(value), value).toBe("/account");
    }
  });
});

describe("the cart kept in the browser", () => {
  it("drops anything malformed, merges repeats and keeps the limits", () => {
    expect(parseCartLines(null)).toEqual([]);
    expect(parseCartLines("not json")).toEqual([]);
    expect(parseCartLines('{"variantId":"x"}')).toEqual([]);
    const raw = JSON.stringify([
      { variantId: A.toUpperCase(), quantity: 2 },
      { variantId: A, quantity: 9 },
      { variantId: "nope", quantity: 1 },
      { variantId: B, quantity: 0 },
      { variantId: B, quantity: 1.7 },
      null,
    ]);
    expect(parseCartLines(raw)).toEqual([
      { variantId: A, quantity: 10 },
      { variantId: B, quantity: 1 },
    ]);
    const many = Array.from({ length: 35 }, (_, index) => ({
      variantId: `0190f3a2-0000-7000-8000-${String(index).padStart(12, "0")}`,
      quantity: 1,
    }));
    expect(parseCartLines(JSON.stringify(many))).toHaveLength(30);
  });

  it("adds, changes and removes items within the limits", () => {
    let lines = addCartLine([], A, 3);
    lines = addCartLine(lines, A, 9);
    expect(lines).toEqual([{ variantId: A, quantity: 10 }]);
    expect(canAddToCart(lines, A)).toBe(false);
    expect(canAddToCart(lines, B)).toBe(true);
    lines = addCartLine(lines, B);
    expect(cartUnitCount(lines)).toBe(11);
    lines = setCartLineQuantity(lines, A, 4);
    expect(lines[0]).toEqual({ variantId: A, quantity: 4 });
    expect(setCartLineQuantity(lines, A, 0)).toEqual([{ variantId: B, quantity: 1 }]);
    expect(removeCartLine(lines, B)).toEqual([{ variantId: A, quantity: 4 }]);
  });
});

describe("the product list's address", () => {
  it("keeps only valid filters, in rupees", () => {
    const state = readListingState({
      q: " silk ",
      fabric: "Silk",
      min: "2000",
      max: "1000",
      sort: "cheapest",
      page: "0",
      instock: "1",
    });
    expect(state).toMatchObject({
      q: " silk ",
      fabric: ["Silk"],
      min: 2000,
      max: undefined,
      sort: undefined,
      page: undefined,
      instock: true,
    });
    expect(readListingState({ min: "12.5", page: "3", sort: "price_desc", color: ["Red", "Blue"] })).toMatchObject({
      min: undefined,
      page: 3,
      sort: "price_desc",
      color: ["Red", "Blue"],
    });
    expect(readListingState({ fabric: ["Linen", " linen ", "", "Organza"], featured: "1" })).toMatchObject({
      fabric: ["Linen", "Organza"],
      featured: true,
    });
  });

  it("becomes the catalog query (paise; what the API would refuse is dropped)", () => {
    const query = listingQuery(
      { q: "red silk", min: 2000, max: 5000, type: ["Banarasi", "Paithani"], featured: true, page: 2 },
      "silk-sarees",
    );
    expect(query).toMatchObject({
      q: "red silk",
      category: "silk-sarees",
      sareeType: ["Banarasi", "Paithani"],
      featured: true,
      minPrice: 200_000,
      maxPrice: 500_000,
      page: 2,
      sort: "newest",
    });
    const refused = listingQuery({ q: "x".repeat(200), page: 999 });
    expect(refused.q).toBeUndefined();
    expect(refused.page).toBe(1);
  });

  it("links change one filter and go back to page 1, leaving defaults out", () => {
    const state = readListingState({ fabric: "Silk", page: "3", sort: "price_asc" });
    expect(listingHref("/sarees", state, { color: ["Red"] })).toBe("/sarees?fabric=Silk&color=Red&sort=price_asc");
    expect(listingHref("/sarees", state, { fabric: toggleValue(state.fabric, "Linen") })).toBe(
      "/sarees?fabric=Silk&fabric=Linen&sort=price_asc",
    );
    expect(toggleValue(["Silk", "Linen"], "silk")).toEqual(["Linen"]);
    expect(toggleValue(["Silk"], "SILK")).toBeUndefined();
    expect(hasValue(["Pure Silk"], "pure silk")).toBe(true);
    expect(listingHref("/sarees", {}, { featured: true })).toBe("/sarees?featured=1");
    expect(listingHref("/sarees", state, { page: 4 })).toBe("/sarees?fabric=Silk&sort=price_asc&page=4");
    expect(listingHref("/sarees", state, { fabric: undefined, sort: "newest" })).toBe("/sarees");
    expect(hasFilters(state)).toBe(true);
    expect(hasFilters(readListingState({ sort: "price_asc" }))).toBe(false);
  });

  it("offers the price bands the shop has products in", () => {
    expect(priceBandsFor(null)).toEqual([]);
    expect(priceBandsFor({ min: 150_000, max: 450_000 }).map((band) => band.label)).toEqual([
      "Under ₹2,000",
      "₹2,000 – ₹5,000",
    ]);
  });

  it("matches each search word on its own", () => {
    expect(searchWords("  Red  red SILK  ")).toEqual(["red", "silk"]);
    expect(searchWords("a b c d e f g")).toHaveLength(5);
    expect(searchWords(undefined)).toEqual([]);
  });
});

describe("how the shop writes things", () => {
  it("prices without .00 on whole rupees", () => {
    expect(formatPrice(149_900)).toBe("₹1,499");
    expect(formatPrice(149_950)).toBe("₹1,499.50");
    expect(formatPrice(1_000_000_00)).toBe("₹10,00,000");
  });

  it("phone numbers and WhatsApp links", () => {
    expect(formatShopPhone("+919876543210")).toBe("+91 98765 43210");
    expect(formatShopPhone("+14155550100")).toBe("+14155550100");
    expect(whatsappHref("+91 98765 43210", "Hi there")).toBe("https://wa.me/919876543210?text=Hi%20there");
  });
});
