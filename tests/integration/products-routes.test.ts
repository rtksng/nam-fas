import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as archiveRoute } from "@/app/api/v1/products/[id]/archive/route";
import {
  DELETE as deleteImageRoute,
  PATCH as patchImageRoute,
} from "@/app/api/v1/products/[id]/images/[imageId]/route";
import { PUT as reorderImagesRoute } from "@/app/api/v1/products/[id]/images/order/route";
import { POST as addImageRoute } from "@/app/api/v1/products/[id]/images/route";
import { GET as getProductRoute, PATCH as patchProductRoute } from "@/app/api/v1/products/[id]/route";
import { POST as archiveVariantRoute } from "@/app/api/v1/products/[id]/variants/[variantId]/archive/route";
import { PATCH as patchVariantRoute } from "@/app/api/v1/products/[id]/variants/[variantId]/route";
import { POST as createVariantRoute } from "@/app/api/v1/products/[id]/variants/route";
import { GET as listRoute, POST as createRoute } from "@/app/api/v1/products/route";
import { GET as sellableRoute } from "@/app/api/v1/products/variants/route";
import { db } from "@/lib/db";
import type {
  DeletedProductImageDto,
  ProductDetailDto,
  ProductImageDto,
  ProductListItemDto,
  ProductVariantDto,
  SellableVariantDto,
} from "@/modules/products/products.types";

import { createTestAdmin } from "../helpers/context";
import { makeCategory } from "../helpers/factories";
import { installTemporaryProductStorage, productInput, uploadProductImage } from "../helpers/products-fixtures";

const session = vi.hoisted(() => ({ admin: null as { id: string; name: string; email: string } | null }));

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => session.admin,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

installTemporaryProductStorage();

const ORIGIN = "http://localhost:3000";

interface ErrorBody {
  code: string;
  message: string;
  details?: { issues?: { path: string; message: string }[] } & Record<string, unknown>;
  requestId: string;
}

function request(method: string, path: string, body?: unknown): NextRequest {
  return new NextRequest(new URL(path, ORIGIN), {
    method,
    headers: { origin: ORIGIN, ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const routeContext = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

async function dataOf<T>(response: Response): Promise<T> {
  return ((await response.json()) as { data: T }).data;
}

async function errorOf(response: Response): Promise<ErrorBody> {
  return ((await response.json()) as { error: ErrorBody }).error;
}

let categoryId: string;

beforeEach(async () => {
  const admin = await createTestAdmin();
  session.admin = { id: admin.id, name: admin.name, email: admin.email };
  categoryId = (await makeCategory({ name: "Silk Sarees" })).id;
});

async function createViaApi(overrides: Parameters<typeof productInput>[1] = {}) {
  const response = await createRoute(
    request("POST", "/api/v1/products", productInput(categoryId, overrides)),
    routeContext(),
  );
  expect(response.status).toBe(201);
  return dataOf<ProductDetailDto>(response);
}

describe("/api/v1/products", () => {
  it("requires an authenticated admin", async () => {
    session.admin = null;
    const responses = [
      await listRoute(request("GET", "/api/v1/products"), routeContext()),
      await createRoute(request("POST", "/api/v1/products", productInput(categoryId)), routeContext()),
      await sellableRoute(request("GET", "/api/v1/products/variants"), routeContext()),
      await getProductRoute(request("GET", `/api/v1/products/${randomUUID()}`), routeContext({ id: randomUUID() })),
    ];
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect((await errorOf(response)).code).toBe("UNAUTHENTICATED");
    }
    expect(await db.product.count()).toBe(0);
  });

  it("returns a 400 validation envelope with field issues", async () => {
    const response = await createRoute(
      request("POST", "/api/v1/products", {
        name: " ",
        sku: "x",
        categoryId: "not-a-category",
        pricing: { costPrice: 100, mrp: 1_000, sellingPrice: 2_000 },
        openingStock: -1,
      }),
      routeContext(),
    );
    expect(response.status).toBe(400);
    const error = await errorOf(response);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toBe("Invalid request body.");
    expect(error.requestId).toEqual(expect.any(String));
    expect(error.details!.issues).toEqual(
      expect.arrayContaining([
        { path: "name", message: "Product name is required." },
        { path: "sku", message: "SKU must be at least 2 characters." },
        { path: "categoryId", message: "Choose a category." },
        { path: "pricing.sellingPrice", message: "Selling price cannot exceed the MRP." },
        { path: "openingStock", message: "Opening stock cannot be negative." },
      ]),
    );

    const badQuery = await listRoute(
      request("GET", "/api/v1/products?status=SOLD&stock=plenty&pageSize=500"),
      routeContext(),
    );
    expect(badQuery.status).toBe(400);
    expect((await errorOf(badQuery)).details!.issues!.map((issue) => issue.path).sort()).toEqual([
      "pageSize",
      "status",
      "stock",
    ]);
    const badParams = await getProductRoute(request("GET", "/api/v1/products/abc"), routeContext({ id: "abc" }));
    expect(badParams.status).toBe(400);
    expect((await errorOf(badParams)).details!.issues).toEqual([{ path: "id", message: "Invalid id." }]);
    const badLimit = await sellableRoute(request("GET", "/api/v1/products/variants?limit=50"), routeContext());
    expect(badLimit.status).toBe(400);

    // Service-level validation uses the same envelope.
    const product = await createViaApi();
    const switchKind = await patchProductRoute(
      request("PATCH", `/api/v1/products/${product.id}`, { pricing: { discountType: "PERCENTAGE" } }),
      routeContext({ id: product.id }),
    );
    expect(switchKind.status).toBe(400);
    expect((await errorOf(switchKind)).details!.issues).toEqual([
      { path: "pricing.discountValue", message: "Enter the discount value for the new discount type." },
    ]);
  });

  it("creates (201), reads, lists and updates a product", async () => {
    const created = await createViaApi({
      name: "Gadwal Silk Saree",
      sku: "gdw-001",
      status: "ACTIVE",
      openingStock: 5,
      pricing: {
        costPrice: 90_000,
        mrp: 250_000,
        sellingPrice: 200_000,
        discountType: "PERCENTAGE",
        discountValue: 1250,
      },
    });
    expect(created).toMatchObject({
      productCode: "PRD-00001",
      sku: "GDW-001",
      slug: "gadwal-silk-saree",
      pricing: { discountAmount: 25_000, finalPrice: 175_000 },
      stock: { physical: 5, available: 5 },
    });

    const fetched = await getProductRoute(
      request("GET", `/api/v1/products/${created.id}`),
      routeContext({ id: created.id }),
    );
    expect(fetched.status).toBe(200);
    expect(await dataOf<ProductDetailDto>(fetched)).toEqual(created);

    const listed = await listRoute(
      request("GET", "/api/v1/products?search=gdw&stock=in_stock&sort=price_desc"),
      routeContext(),
    );
    expect(listed.status).toBe(200);
    const page = (await listed.json()) as { data: ProductListItemDto[]; meta: unknown };
    expect(page.meta).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
    expect(page.data[0]).toMatchObject({ id: created.id, finalPrice: 175_000, stock: { available: 5 } });

    const patched = await patchProductRoute(
      request("PATCH", `/api/v1/products/${created.id}`, {
        name: "Gadwal Silk Saree (Temple)",
        pricing: { discountType: "FIXED", discountValue: 30_000 },
      }),
      routeContext({ id: created.id }),
    );
    expect(patched.status).toBe(200);
    expect(await dataOf<ProductDetailDto>(patched)).toMatchObject({
      name: "Gadwal Silk Saree (Temple)",
      pricing: { discountType: "FIXED", discountValue: 30_000, finalPrice: 170_000 },
    });
    const audit = await db.auditLog.findMany({
      where: { entityId: created.id },
      select: { action: true, adminId: true },
    });
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      "product.created",
      "product.price_changed",
      "product.updated",
    ]);
    expect(audit.every((entry) => entry.adminId === session.admin!.id)).toBe(true);
  });

  it("archives a product and restores it through PATCH", async () => {
    const product = await createViaApi({ status: "ACTIVE" });
    const archived = await archiveRoute(
      request("POST", `/api/v1/products/${product.id}/archive`),
      routeContext({ id: product.id }),
    );
    expect(archived.status).toBe(200);
    expect(await dataOf<ProductDetailDto>(archived)).toMatchObject({
      status: "ARCHIVED",
      archivedAt: expect.any(String),
    });

    const listed = await listRoute(request("GET", "/api/v1/products"), routeContext());
    expect(((await listed.json()) as { meta: { total: number } }).meta.total).toBe(0);

    const restored = await patchProductRoute(
      request("PATCH", `/api/v1/products/${product.id}`, { status: "ACTIVE" }),
      routeContext({ id: product.id }),
    );
    expect(restored.status).toBe(200);
    expect(await dataOf<ProductDetailDto>(restored)).toMatchObject({ status: "ACTIVE", archivedAt: null });
  });

  it("maps conflicts (409), missing records (404) and business rules (422) to the error envelope", async () => {
    const product = await createViaApi({ sku: "DUP-001" });
    const duplicate = await createRoute(
      request("POST", "/api/v1/products", productInput(categoryId, { sku: "dup-001" })),
      routeContext(),
    );
    expect(duplicate.status).toBe(409);
    const conflict = await errorOf(duplicate);
    expect(conflict).toMatchObject({
      code: "CONFLICT",
      message: 'The SKU "DUP-001" is already used by product PRD-00001. Choose a different SKU.',
      details: {
        issues: [
          { path: "sku", message: 'The SKU "DUP-001" is already used by product PRD-00001. Choose a different SKU.' },
        ],
      },
    });

    const missingId = randomUUID();
    const missing = await getProductRoute(
      request("GET", `/api/v1/products/${missingId}`),
      routeContext({ id: missingId }),
    );
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toMatchObject({ code: "NOT_FOUND", message: "Product not found." });

    const defaultVariant = product.variants[0]!;
    const archiveDefault = await archiveVariantRoute(
      request("POST", `/api/v1/products/${product.id}/variants/${defaultVariant.id}/archive`),
      routeContext({ id: product.id, variantId: defaultVariant.id }),
    );
    expect(archiveDefault.status).toBe(422);
    expect((await errorOf(archiveDefault)).code).toBe("BUSINESS_RULE_VIOLATION");
  });
});

describe("/api/v1/products/{id}/variants", () => {
  it("adds (201), edits and archives variants", async () => {
    const product = await createViaApi({ sku: "VAR-001", openingStock: 2 });
    const createdResponse = await createVariantRoute(
      request("POST", `/api/v1/products/${product.id}/variants`, {
        name: "Mustard",
        sku: "var-001-mst",
        sellingPrice: 160_000,
        openingStock: 3,
        defaultVariantName: "Magenta",
      }),
      routeContext({ id: product.id }),
    );
    expect(createdResponse.status).toBe(201);
    const mustard = await dataOf<ProductVariantDto>(createdResponse);
    expect(mustard).toMatchObject({ name: "Mustard", sku: "VAR-001-MST", inventory: { physical: 3 } });

    const zeroPrice = await createVariantRoute(
      request("POST", `/api/v1/products/${product.id}/variants`, { name: "Teal", sku: "VAR-001-TEL", sellingPrice: 0 }),
      routeContext({ id: product.id }),
    );
    expect(zeroPrice.status).toBe(400);
    expect((await errorOf(zeroPrice)).details!.issues).toEqual([
      { path: "sellingPrice", message: "Selling price must be greater than zero." },
    ]);

    const patched = await patchVariantRoute(
      request("PATCH", `/api/v1/products/${product.id}/variants/${mustard.id}`, {
        color: "Mustard yellow",
        sellingPrice: null,
      }),
      routeContext({ id: product.id, variantId: mustard.id }),
    );
    expect(patched.status).toBe(200);
    expect(await dataOf<ProductVariantDto>(patched)).toMatchObject({ color: "Mustard yellow", sellingPrice: null });

    const archived = await archiveVariantRoute(
      request("POST", `/api/v1/products/${product.id}/variants/${mustard.id}/archive`),
      routeContext({ id: product.id, variantId: mustard.id }),
    );
    expect(archived.status).toBe(200);
    expect(await dataOf<ProductVariantDto>(archived)).toMatchObject({ status: "ARCHIVED" });
  });
});

describe("/api/v1/products/variants", () => {
  it("returns sellable variants of ACTIVE and INACTIVE products only", async () => {
    const active = await createViaApi({ name: "Bandhani Saree", sku: "BDH-001", status: "ACTIVE", openingStock: 4 });
    await createViaApi({ name: "Bandhani Draft", sku: "BDH-002" });
    const response = await sellableRoute(
      request("GET", "/api/v1/products/variants?search=bandhani&limit=5"),
      routeContext(),
    );
    expect(response.status).toBe(200);
    const rows = await dataOf<SellableVariantDto[]>(response);
    expect(rows).toEqual([
      {
        productId: active.id,
        variantId: active.variants[0]!.id,
        productCode: "PRD-00001",
        productName: "Bandhani Saree",
        productStatus: "ACTIVE",
        variantName: null,
        sku: "BDH-001",
        hsnCode: null,
        pricing: {
          costPrice: 80_000,
          mrp: 200_000,
          sellingPrice: 150_000,
          discountPerUnit: 0,
          finalPrice: 150_000,
          taxRateBps: 0,
        },
        available: 4,
        thumbnailUrl: null,
      },
    ]);
  });
});

describe("/api/v1/products/{id}/images", () => {
  it("adds (201), reorders, updates and deletes images", async () => {
    const product = await createViaApi();
    const [first, second] = [await uploadProductImage(), await uploadProductImage()];
    const add = async (key: string) => {
      const response = await addImageRoute(
        request("POST", `/api/v1/products/${product.id}/images`, { key, altText: "Saree photo" }),
        routeContext({ id: product.id }),
      );
      expect(response.status).toBe(201);
      return dataOf<ProductImageDto>(response);
    };
    const a = await add(first.key);
    const b = await add(second.key);

    const badKey = await addImageRoute(
      request("POST", `/api/v1/products/${product.id}/images`, { key: "categories/2026/11/x.webp" }),
      routeContext({ id: product.id }),
    );
    expect(badKey.status).toBe(400);
    expect((await errorOf(badKey)).details!.issues![0]!.path).toBe("key");

    const reordered = await reorderImagesRoute(
      request("PUT", `/api/v1/products/${product.id}/images/order`, { imageIds: [b.id, a.id] }),
      routeContext({ id: product.id }),
    );
    expect(reordered.status).toBe(200);
    expect((await dataOf<ProductImageDto[]>(reordered)).map((image) => [image.id, image.isPrimary])).toEqual([
      [b.id, true],
      [a.id, false],
    ]);
    const partial = await reorderImagesRoute(
      request("PUT", `/api/v1/products/${product.id}/images/order`, { imageIds: [b.id] }),
      routeContext({ id: product.id }),
    );
    expect(partial.status).toBe(400);

    const patched = await patchImageRoute(
      request("PATCH", `/api/v1/products/${product.id}/images/${a.id}`, { altText: "Pallu detail" }),
      routeContext({ id: product.id, imageId: a.id }),
    );
    expect(patched.status).toBe(200);
    expect(await dataOf<ProductImageDto>(patched)).toMatchObject({ id: a.id, altText: "Pallu detail" });

    const deleted = await deleteImageRoute(
      request("DELETE", `/api/v1/products/${product.id}/images/${a.id}`),
      routeContext({ id: product.id, imageId: a.id }),
    );
    expect(deleted.status).toBe(200);
    expect(await dataOf<DeletedProductImageDto>(deleted)).toEqual({ id: a.id, deleted: true });
    expect(await db.productImage.count()).toBe(1);
  });
});
