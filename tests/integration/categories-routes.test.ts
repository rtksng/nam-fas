import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getCategoryRoute, PATCH as patchCategoryRoute } from "@/app/api/v1/categories/[id]/route";
import { POST as archiveRoute } from "@/app/api/v1/categories/[id]/archive/route";
import { GET as listRoute, POST as createRoute } from "@/app/api/v1/categories/route";
import { db } from "@/lib/db";

import { installTemporaryCategoryStorage, storeUploadedImage } from "../helpers/categories-storage";
import { createTestAdmin } from "../helpers/context";
import { makeProduct } from "../helpers/factories";

const session = vi.hoisted(() => ({ admin: null as { id: string; name: string; email: string } | null }));

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => session.admin,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

installTemporaryCategoryStorage();

const ORIGIN = "http://localhost:3000";

function request(
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): NextRequest {
  const url = new URL(path, ORIGIN);
  const headers: Record<string, string> = { origin: ORIGIN, ...options.headers };
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  return Object.assign(new Request(url, init), { nextUrl: url }) as unknown as NextRequest;
}

const routeContext = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

async function json(response: Response) {
  return (await response.json()) as {
    data?: Record<string, unknown> & { id?: string };
    meta?: unknown;
    error?: Record<string, unknown>;
  };
}

async function createViaApi(body: unknown) {
  const response = await createRoute(request("POST", "/api/v1/categories", { body }), routeContext());
  return { response, body: await json(response) };
}

beforeEach(async () => {
  const admin = await createTestAdmin();
  session.admin = { id: admin.id, name: admin.name, email: admin.email };
});

describe("/api/v1/categories", () => {
  it("creates a category (201) and lists it with pagination metadata", async () => {
    const imageKey = await storeUploadedImage();
    const created = await createViaApi({ name: "Silk Sarees", description: "Pure silk", imageKey, displayOrder: 1 });
    expect(created.response.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: "Silk Sarees",
      slug: "silk-sarees",
      status: "ACTIVE",
      imageUrl: `/media/${imageKey}`,
      productCount: 0,
    });

    const response = await listRoute(
      request("GET", "/api/v1/categories?page=1&pageSize=10&search=silk"),
      routeContext(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await json(response);
    expect(body.meta).toEqual({ page: 1, pageSize: 10, total: 1, totalPages: 1 });
    expect((body.data as unknown as { slug: string }[]).map((row) => row.slug)).toEqual(["silk-sarees"]);
  });

  it("returns validation errors with field issues", async () => {
    const { response, body } = await createViaApi({ name: "", slug: "Bad Slug", status: "ARCHIVED" });
    expect(response.status).toBe(400);
    expect(body.error).toMatchObject({ code: "VALIDATION_ERROR" });
    const paths = ((body.error?.details as { issues: { path: string }[] }).issues ?? []).map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(["name", "slug", "status"]));

    const invalidImage = await createViaApi({ name: "Linen", imageKey: "products/2026/11/x.webp" });
    expect(invalidImage.response.status).toBe(400);
    expect(invalidImage.body.error?.details).toEqual({
      issues: [
        {
          path: "imageKey",
          message: "This image was not uploaded as a category image. Please upload the image again.",
        },
      ],
    });

    const badQuery = await listRoute(request("GET", "/api/v1/categories?status=deleted"), routeContext());
    expect(badQuery.status).toBe(400);
  });

  it("returns 409 for a duplicate slug", async () => {
    await createViaApi({ name: "Bridal Sarees", slug: "bridal" });
    const { response, body } = await createViaApi({ name: "Wedding Sarees", slug: "bridal" });
    expect(response.status).toBe(409);
    expect(body.error).toMatchObject({
      code: "CONFLICT",
      message: 'The web address name "bridal" is already used by the category "Bridal Sarees". Choose a different one.',
    });
    expect(typeof body.error?.requestId).toBe("string");
  });

  it("requires an authenticated admin and a same-origin request", async () => {
    session.admin = null;
    const anonymous = await listRoute(request("GET", "/api/v1/categories"), routeContext());
    expect(anonymous.status).toBe(401);

    const admin = await db.admin.findFirstOrThrow();
    session.admin = { id: admin.id, name: admin.name, email: admin.email };
    const crossSite = await createRoute(
      request("POST", "/api/v1/categories", { body: { name: "Evil" }, headers: { origin: "https://evil.example" } }),
      routeContext(),
    );
    expect(crossSite.status).toBe(403);
    expect(await db.category.count()).toBe(0);
  });
});

describe("/api/v1/categories/{id}", () => {
  it("gets, updates, archives and restores a category", async () => {
    const { body: createdBody } = await createViaApi({ name: "Cotton Sarees" });
    const id = createdBody.data!.id!;

    const fetched = await getCategoryRoute(request("GET", `/api/v1/categories/${id}`), routeContext({ id }));
    expect(fetched.status).toBe(200);
    expect((await json(fetched)).data).toMatchObject({ id, slug: "cotton-sarees", activeProductCount: 0 });

    const patched = await patchCategoryRoute(
      request("PATCH", `/api/v1/categories/${id}`, { body: { name: "Handloom Cotton", status: "INACTIVE" } }),
      routeContext({ id }),
    );
    expect(patched.status).toBe(200);
    // A rename keeps the web address name.
    expect((await json(patched)).data).toMatchObject({
      name: "Handloom Cotton",
      slug: "cotton-sarees",
      status: "INACTIVE",
    });

    const archiveViaPatch = await patchCategoryRoute(
      request("PATCH", `/api/v1/categories/${id}`, { body: { status: "ARCHIVED" } }),
      routeContext({ id }),
    );
    expect(archiveViaPatch.status).toBe(400);

    const archived = await archiveRoute(request("POST", `/api/v1/categories/${id}/archive`), routeContext({ id }));
    expect(archived.status).toBe(200);
    expect((await json(archived)).data).toMatchObject({ status: "ARCHIVED" });

    const listed = await json(await listRoute(request("GET", "/api/v1/categories"), routeContext()));
    expect(listed.data).toEqual([]);
    const archivedList = await json(
      await listRoute(request("GET", "/api/v1/categories?status=ARCHIVED"), routeContext()),
    );
    expect((archivedList.data as unknown as { id: string }[]).map((row) => row.id)).toEqual([id]);

    const restored = await patchCategoryRoute(
      request("PATCH", `/api/v1/categories/${id}`, { body: { status: "ACTIVE" } }),
      routeContext({ id }),
    );
    expect((await json(restored)).data).toMatchObject({ status: "ACTIVE", archivedAt: null });
  });

  it("returns 409 when archiving a category with active products", async () => {
    const { body: createdBody } = await createViaApi({ name: "Kanjivaram Sarees" });
    const id = createdBody.data!.id!;
    await makeProduct({ categoryId: id, status: "ACTIVE" });

    const response = await archiveRoute(request("POST", `/api/v1/categories/${id}/archive`), routeContext({ id }));
    expect(response.status).toBe(409);
    expect((await json(response)).error).toMatchObject({
      code: "CONFLICT",
      message:
        "This category has 1 active product. Move it to another category or deactivate it before archiving the category.",
      details: { activeProductCount: 1 },
    });
  });

  it("returns 404 for unknown ids and 400 for malformed ids", async () => {
    const unknown = randomUUID();
    const missing = await getCategoryRoute(
      request("GET", `/api/v1/categories/${unknown}`),
      routeContext({ id: unknown }),
    );
    expect(missing.status).toBe(404);
    expect((await json(missing)).error).toMatchObject({ code: "NOT_FOUND", message: "Category not found." });

    const archiveMissing = await archiveRoute(
      request("POST", `/api/v1/categories/${unknown}/archive`),
      routeContext({ id: unknown }),
    );
    expect(archiveMissing.status).toBe(404);

    const malformed = await patchCategoryRoute(
      request("PATCH", "/api/v1/categories/abc", { body: { name: "X" } }),
      routeContext({ id: "abc" }),
    );
    expect(malformed.status).toBe(400);
  });
});
