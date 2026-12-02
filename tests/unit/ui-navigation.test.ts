import { describe, expect, it } from "vitest";

import { deriveBreadcrumbs, findActiveNavHref, NAV_GROUPS } from "@/components/layouts/nav-config";

describe("navigation structure (project.md §19)", () => {
  it("has exactly the required sections and links", () => {
    expect(
      NAV_GROUPS.map((group) => [group.label ?? null, group.items.map((item) => `${item.title} ${item.href}`)]),
    ).toEqual([
      [null, ["Dashboard /admin/dashboard"]],
      [
        "Products",
        ["All products /admin/products", "Add product /admin/products/new", "Categories /admin/products/categories"],
      ],
      [
        "Inventory",
        [
          "Stock overview /admin/inventory",
          "Stock adjustments /admin/inventory/adjustments",
          "Movement history /admin/inventory/movements",
        ],
      ],
      ["Orders", ["All orders /admin/orders", "Create order /admin/orders/new", "Invoices /admin/orders/invoices"]],
      [
        null,
        [
          "Customers /admin/customers",
          "Customer emails /admin/emails",
          "Home page banners /admin/home-banners",
          "Settings /admin/settings",
        ],
      ],
    ]);
  });
});

describe("findActiveNavHref", () => {
  it("picks the most specific matching item", () => {
    expect(findActiveNavHref("/admin/dashboard")).toBe("/admin/dashboard");
    expect(findActiveNavHref("/admin/products")).toBe("/admin/products");
    expect(findActiveNavHref("/admin/products/new")).toBe("/admin/products/new");
    expect(findActiveNavHref("/admin/products/categories")).toBe("/admin/products/categories");
    expect(findActiveNavHref("/admin/products/3f1c2d9e/edit")).toBe("/admin/products");
    expect(findActiveNavHref("/admin/inventory/adjustments")).toBe("/admin/inventory/adjustments");
    expect(findActiveNavHref("/admin/orders/abc")).toBe("/admin/orders");
    expect(findActiveNavHref("/admin/settings/")).toBe("/admin/settings");
    expect(findActiveNavHref("/admin/home-banners")).toBe("/admin/home-banners");
  });

  it("matches whole path segments only", () => {
    expect(findActiveNavHref("/admin/productsx")).toBeNull();
    expect(findActiveNavHref("/admin")).toBeNull();
    expect(findActiveNavHref("/login")).toBeNull();
  });
});

describe("deriveBreadcrumbs", () => {
  it("labels known admin paths; the last crumb is the current page", () => {
    expect(deriveBreadcrumbs("/admin/dashboard")).toEqual([{ label: "Dashboard" }]);
    expect(deriveBreadcrumbs("/admin/products/new")).toEqual([
      { label: "Products", href: "/admin/products" },
      { label: "Add product" },
    ]);
    expect(deriveBreadcrumbs("/admin/inventory/movements?variantId=1")).toEqual([
      { label: "Inventory", href: "/admin/inventory" },
      { label: "Movement history" },
    ]);
  });

  it("uses Details/Edit for dynamic segments", () => {
    expect(deriveBreadcrumbs("/admin/orders/3f1c2d9e-1111-4a2b-9c3d-123456789abc")).toEqual([
      { label: "Orders", href: "/admin/orders" },
      { label: "Details" },
    ]);
    expect(deriveBreadcrumbs("/admin/products/3f1c2d9e-1111-4a2b-9c3d-123456789abc/edit")).toEqual([
      { label: "Products", href: "/admin/products" },
      { label: "Details", href: "/admin/products/3f1c2d9e-1111-4a2b-9c3d-123456789abc" },
      { label: "Edit" },
    ]);
    expect(deriveBreadcrumbs("/admin/orders/abc/return-requests")).toEqual([
      { label: "Orders", href: "/admin/orders" },
      { label: "Abc", href: "/admin/orders/abc" },
      { label: "Return requests" },
    ]);
  });

  it("returns nothing outside the admin area", () => {
    expect(deriveBreadcrumbs("/login")).toEqual([]);
    expect(deriveBreadcrumbs("/admin")).toEqual([]);
    // Malformed percent-encoding must not throw.
    expect(deriveBreadcrumbs("/admin/%ZZ")).toEqual([{ label: "%ZZ" }]);
  });
});
