import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { BusinessRuleError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { createVariantSchema } from "@/modules/products/products.schemas";
import { archiveVariant, createVariant as createVariantService, getProduct } from "@/modules/products/products.service";

import { adminContext } from "../helpers/context";
import { makeCategory, makeOrder } from "../helpers/factories";
import { auditEntries, productCommands, productInput, settle } from "../helpers/products-fixtures";

let ctx: ServiceContext;
let categoryId: string;
const { create, update, createVariant, updateVariant, list } = productCommands(() => ctx);

beforeEach(async () => {
  ctx = await adminContext();
  categoryId = (await makeCategory({ name: "Silk Sarees" })).id;
});

function issuesOf(error: unknown) {
  return ((error as ValidationError).details as { issues: { path: string; message: string }[] }).issues;
}

async function variantNamed(productId: string, name: string) {
  const variant = (await getProduct(productId)).variants.find((candidate) => candidate.name === name);
  if (!variant) throw new Error(`No variant named ${name}`);
  return variant;
}

describe("createVariant", () => {
  it("converts the internal default variant on the first named variant, keeping its stock and history", async () => {
    const product = await create(productInput(categoryId, { sku: "PAT-001", status: "ACTIVE", openingStock: 7 }));
    const defaultVariantId = product.variants[0]!.id;
    const inventoryId = (await db.inventory.findUniqueOrThrow({ where: { variantId: defaultVariantId } })).id;
    // A confirmed order reserves units of the default variant before the conversion.
    const order = await makeOrder({ lines: [{ variantId: defaultVariantId, quantity: 2 }], status: "CONFIRMED" });

    const blue = await createVariant(product.id, {
      name: "Blue",
      sku: "pat-001-blu",
      color: "Blue",
      defaultVariantName: "Red",
      openingStock: 3,
      lowStockThreshold: 1,
    });
    expect(blue).toMatchObject({
      productId: product.id,
      sku: "PAT-001-BLU",
      name: "Blue",
      isDefault: false,
      color: "Blue",
      pattern: null,
      costPrice: null,
      sellingPrice: null,
      status: "ACTIVE",
      sortOrder: 1,
      archivedAt: null,
      pricing: { costPrice: 80_000, mrp: 200_000, sellingPrice: 150_000, discountPerUnit: 0, finalPrice: 150_000 },
      inventory: {
        physical: 3,
        reserved: 0,
        available: 3,
        damaged: 0,
        lowStockThreshold: 1,
        effectiveLowStockThreshold: 1,
        stockLevel: "in_stock",
      },
    });
    const blueMovements = await db.inventoryMovement.findMany({ where: { variantId: blue.id } });
    expect(blueMovements).toMatchObject([{ type: "OPENING_STOCK", quantity: 3, stockAfter: 3, adminId: ctx.adminId }]);

    // Same row, same SKU, stock and ledger; now a regular variant named "Red".
    const converted = await db.productVariant.findUniqueOrThrow({
      where: { id: defaultVariantId },
      include: { inventory: true },
    });
    expect(converted).toMatchObject({
      isDefault: false,
      defaultForProductId: null,
      name: "Red",
      sku: "PAT-001",
      status: "ACTIVE",
    });
    expect(converted.inventory).toMatchObject({
      id: inventoryId,
      physicalQuantity: 7,
      reservedQuantity: 2,
      availableQuantity: 5,
    });
    const ledger = await db.inventoryMovement.findMany({
      where: { variantId: defaultVariantId },
      orderBy: { createdAt: "asc" },
    });
    expect(ledger.map((movement) => movement.type)).toEqual(["OPENING_STOCK", "ORDER_RESERVATION"]);
    const orderItem = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    expect(orderItem.variantId).toBe(defaultVariantId);

    const detail = await getProduct(product.id);
    expect(detail.hasVariants).toBe(true);
    expect(detail.status).toBe("ACTIVE");
    expect(detail.variants.map((variant) => [variant.name, variant.isDefault])).toEqual([
      ["Red", false],
      ["Blue", false],
    ]);
    expect(detail.stock).toEqual({ physical: 10, available: 8, reserved: 2, damaged: 0 });

    const conversionAudit = await auditEntries(defaultVariantId);
    expect(conversionAudit).toHaveLength(1);
    expect(conversionAudit[0]).toMatchObject({
      action: "variant.updated",
      entityType: "variant",
      summary: 'Converted the default variant of PRD-00001 into variant "Red"',
      changes: { isDefault: { from: true, to: false }, name: { from: "Default", to: "Red" } },
    });
    expect((await auditEntries(blue.id))[0]).toMatchObject({
      action: "variant.created",
      summary: 'Added variant "Blue" (SKU PAT-001-BLU) to PRD-00001',
    });

    // Later variants need no name for the old stock.
    const green = await createVariant(product.id, { name: "Green", sku: "PAT-001-GRN", status: "INACTIVE" });
    expect(green).toMatchObject({ sortOrder: 2, status: "INACTIVE" });
    expect(await db.inventoryMovement.count({ where: { variantId: green.id } })).toBe(0);
  });

  it("requires a distinct name for the existing stock and unique variant names", async () => {
    const product = await create(productInput(categoryId));

    const missing = await settle(createVariant(product.id, { name: "Blue", sku: "NM-BLU" }));
    expect(missing).toBeInstanceOf(ValidationError);
    expect(issuesOf(missing)).toEqual([
      {
        path: "defaultVariantName",
        message:
          "This product's existing stock has no variant name yet. Enter a name for it (e.g. its colour) to add variants.",
      },
    ]);
    const sameNameMessage = "Use a different name for the existing stock than for the new variant.";
    const schemaCheck = createVariantSchema.safeParse({ name: "Blue", sku: "NM-BLU", defaultVariantName: " blue " });
    expect(schemaCheck.error!.issues).toEqual([
      expect.objectContaining({ path: ["defaultVariantName"], message: sameNameMessage }),
    ]);
    const parsed = createVariantSchema.parse({ name: "Blue", sku: "NM-BLU" });
    const sameName = await settle(createVariantService(product.id, { ...parsed, defaultVariantName: "BLUE" }, ctx));
    expect(issuesOf(sameName)).toEqual([{ path: "defaultVariantName", message: sameNameMessage }]);

    const blue = await createVariant(product.id, { name: "Blue", sku: "NM-BLU", defaultVariantName: "Red" });
    for (const name of ["blue", " RED "]) {
      const duplicate = await settle(createVariant(product.id, { name, sku: "NM-DUP" }));
      expect(duplicate).toBeInstanceOf(ConflictError);
      expect((duplicate as ConflictError).message).toBe(
        `A variant named "${name.trim()}" already exists for this product.`,
      );
    }
    const renamed = await settle(updateVariant(product.id, blue.id, { name: "RED" }));
    expect(renamed).toBeInstanceOf(ConflictError);
    // "_" and "%" are ordinary characters in names (no LIKE wildcard matching).
    const redGold = await createVariant(product.id, { name: "Red Gold", sku: "NM-RGD" });
    expect((await updateVariant(product.id, blue.id, { name: "Red_Gold" })).name).toBe("Red_Gold");
    expect((await updateVariant(product.id, redGold.id, { name: "100% Silk" })).name).toBe("100% Silk");
    expect(await settle(updateVariant(product.id, redGold.id, { name: "red_gold" }))).toBeInstanceOf(ConflictError);
    await updateVariant(product.id, blue.id, { name: "Blue" });

    // Archived variants free their name.
    await archiveVariant(product.id, blue.id, ctx);
    const newBlue = await createVariant(product.id, { name: "Blue", sku: "NM-BLU-2" });
    expect(newBlue.name).toBe("Blue");
  });

  it("validates price overrides against the product's MRP and discount", async () => {
    const product = await create(
      productInput(categoryId, {
        pricing: {
          costPrice: 80_000,
          mrp: 200_000,
          sellingPrice: 150_000,
          discountType: "FIXED",
          discountValue: 50_000,
        },
      }),
    );
    const base = { name: "Zari Gold", sku: "OV-GOLD", defaultVariantName: "Plain" };

    const aboveMrp = await settle(createVariant(product.id, { ...base, sellingPrice: 210_000 }));
    expect(issuesOf(aboveMrp)).toEqual([
      { path: "sellingPrice", message: "Variant selling price cannot exceed the product MRP." },
    ]);
    const belowDiscount = await settle(createVariant(product.id, { ...base, sellingPrice: 50_000 }));
    expect(issuesOf(belowDiscount)).toEqual([
      { path: "sellingPrice", message: "The product's fixed discount must be less than the variant's selling price." },
    ]);
    expect(createVariantSchema.safeParse({ ...base, costPrice: -1 }).error!.issues[0]!.message).toBe(
      "Cost price cannot be negative.",
    );
    const negativeCost = await settle(
      createVariantService(product.id, { ...createVariantSchema.parse(base), costPrice: -1 }, ctx),
    );
    expect(issuesOf(negativeCost)).toEqual([{ path: "costPrice", message: "Variant cost price cannot be negative." }]);
    expect(await db.productVariant.count({ where: { productId: product.id } })).toBe(1);

    const gold = await createVariant(product.id, { ...base, sellingPrice: 180_000, costPrice: 95_000 });
    expect(gold).toMatchObject({
      costPrice: 95_000,
      sellingPrice: 180_000,
      pricing: { costPrice: 95_000, mrp: 200_000, sellingPrice: 180_000, discountPerUnit: 50_000, finalPrice: 130_000 },
    });

    const tooLow = await settle(updateVariant(product.id, gold.id, { sellingPrice: 40_000 }));
    expect(tooLow).toBeInstanceOf(ValidationError);
    const inherited = await updateVariant(product.id, gold.id, { sellingPrice: null, costPrice: null });
    expect(inherited).toMatchObject({
      costPrice: null,
      sellingPrice: null,
      pricing: { costPrice: 80_000, sellingPrice: 150_000, discountPerUnit: 50_000, finalPrice: 100_000 },
    });

    // A percentage discount applies to the override with the same half-up rounding.
    const percentage = await create(
      productInput(categoryId, {
        pricing: {
          costPrice: 50_000,
          mrp: 120_000,
          sellingPrice: 110_000,
          discountType: "PERCENTAGE",
          discountValue: 3333,
        },
      }),
    );
    const variant = await createVariant(percentage.id, {
      name: "Silver",
      sku: "PCT-SLV",
      sellingPrice: 99_999,
      defaultVariantName: "Plain",
    });
    expect(variant.pricing).toMatchObject({ sellingPrice: 99_999, discountPerUnit: 33_330, finalPrice: 66_669 });
  });

  it("returns 404 for unknown products", async () => {
    const error = await settle(createVariant("0190f2a5-7f3c-7d4e-8a1b-2c3d4e5f6a7b", { name: "Blue", sku: "NF-BLU" }));
    expect(error).toBeInstanceOf(NotFoundError);
  });
});

describe("updateVariant", () => {
  it("edits named variants and audits the changes; the internal default variant is edited through the product", async () => {
    const product = await create(productInput(categoryId));
    const other = await create(productInput(categoryId));
    const onDefault = await settle(updateVariant(product.id, product.variants[0]!.id, { name: "Red" }));
    expect(onDefault).toBeInstanceOf(BusinessRuleError);
    expect((onDefault as BusinessRuleError).message).toBe(
      "This is the product's internal default variant. Edit the product instead, or add a named variant first.",
    );

    const blue = await createVariant(product.id, {
      name: "Blue",
      sku: "UV-BLU",
      design: "Buta",
      defaultVariantName: "Red",
    });
    const updated = await updateVariant(product.id, blue.id, {
      name: "Navy Blue",
      sku: "uv-nvy",
      color: "Navy",
      pattern: "Checks",
      design: "",
      costPrice: 70_000,
      sellingPrice: 160_000,
    });
    expect(updated).toMatchObject({
      name: "Navy Blue",
      sku: "UV-NVY",
      color: "Navy",
      pattern: "Checks",
      design: null,
      costPrice: 70_000,
      sellingPrice: 160_000,
      pricing: { costPrice: 70_000, sellingPrice: 160_000, finalPrice: 160_000 },
    });
    let audit = await auditEntries(blue.id);
    expect(audit.at(-1)).toMatchObject({
      action: "variant.updated",
      summary: 'Updated variant "Navy Blue" of PRD-00001: name, sku, color, pattern, design, costPrice, sellingPrice',
      changes: {
        name: { from: "Blue", to: "Navy Blue" },
        sku: { from: "UV-BLU", to: "UV-NVY" },
        design: { from: "Buta", to: null },
        sellingPrice: { from: null, to: 160_000 },
      },
    });

    // Re-sending the current values writes nothing.
    await updateVariant(product.id, blue.id, { name: "Navy Blue", sellingPrice: 160_000 });
    audit = await auditEntries(blue.id);
    expect(audit).toHaveLength(2);

    // The variant must belong to the product in the path.
    await expect(updateVariant(other.id, blue.id, { name: "X" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("keeps at least one ACTIVE variant on an ACTIVE product", async () => {
    const product = await create(productInput(categoryId, { status: "ACTIVE" }));
    const blue = await createVariant(product.id, { name: "Blue", sku: "KA-BLU", defaultVariantName: "Red" });
    const red = await variantNamed(product.id, "Red");
    expect((await updateVariant(product.id, red.id, { status: "INACTIVE" })).status).toBe("INACTIVE");

    const last = await settle(updateVariant(product.id, blue.id, { status: "INACTIVE" }));
    expect(last).toBeInstanceOf(BusinessRuleError);
    expect((last as BusinessRuleError).message).toBe(
      "An active product needs at least one active variant. Activate another variant or deactivate the product first.",
    );
    await update(product.id, { status: "INACTIVE" });
    expect((await updateVariant(product.id, blue.id, { status: "INACTIVE" })).status).toBe("INACTIVE");
  });

  it("re-validates price overrides and the name when an archived variant is restored", async () => {
    const product = await create(productInput(categoryId));
    const gold = await createVariant(product.id, {
      name: "Gold",
      sku: "RS-GOLD",
      sellingPrice: 190_000,
      defaultVariantName: "Red",
    });
    await archiveVariant(product.id, gold.id, ctx);
    // Archived variants are not checked when the product's pricing changes…
    await update(product.id, { pricing: { mrp: 170_000 } });

    // …so restoring one checks its stale override against the current MRP.
    const stale = await settle(updateVariant(product.id, gold.id, { status: "ACTIVE" }));
    expect(stale).toBeInstanceOf(ValidationError);
    expect(issuesOf(stale)).toEqual([
      { path: "sellingPrice", message: "Variant selling price cannot exceed the product MRP." },
    ]);
    expect((await db.productVariant.findUniqueOrThrow({ where: { id: gold.id } })).status).toBe("ARCHIVED");

    // Its name may have been reused meanwhile.
    await createVariant(product.id, { name: "gold", sku: "RS-GOLD-2" });
    const clash = await settle(updateVariant(product.id, gold.id, { status: "ACTIVE", sellingPrice: 160_000 }));
    expect(clash).toBeInstanceOf(ConflictError);
    expect((clash as ConflictError).message).toBe('A variant named "Gold" already exists for this product.');

    const restored = await updateVariant(product.id, gold.id, {
      status: "INACTIVE",
      name: "Old Gold",
      sellingPrice: 160_000,
    });
    expect(restored).toMatchObject({ status: "INACTIVE", archivedAt: null, name: "Old Gold", sellingPrice: 160_000 });
    expect((await auditEntries(gold.id)).at(-1)!.summary).toBe(
      'Restored variant "Old Gold" of PRD-00001: name, sellingPrice, status',
    );
  });
});

describe("archiveVariant", () => {
  it("refuses the internal default variant, reserved stock and the last active variant of an ACTIVE product", async () => {
    const product = await create(productInput(categoryId, { status: "ACTIVE", openingStock: 5 }));
    const onDefault = await settle(archiveVariant(product.id, product.variants[0]!.id, ctx));
    expect(onDefault).toBeInstanceOf(BusinessRuleError);
    expect((onDefault as BusinessRuleError).message).toBe(
      "The product's internal default variant cannot be archived. Archive the product instead.",
    );

    const blue = await createVariant(product.id, {
      name: "Blue",
      sku: "AV-BLU",
      defaultVariantName: "Red",
      openingStock: 4,
    });
    const red = await variantNamed(product.id, "Red");
    await makeOrder({ lines: [{ variantId: blue.id, quantity: 2 }], status: "CONFIRMED" });

    const reserved = await settle(archiveVariant(product.id, blue.id, ctx));
    expect(reserved).toBeInstanceOf(BusinessRuleError);
    expect((reserved as BusinessRuleError).message).toBe(
      "2 unit(s) of this variant are reserved for confirmed orders. Ship or cancel those orders before archiving it.",
    );

    const archived = await archiveVariant(product.id, red.id, ctx);
    expect(archived).toMatchObject({ status: "ARCHIVED", name: "Red" });
    expect(archived.archivedAt).not.toBeNull();
    const again = await archiveVariant(product.id, red.id, ctx);
    expect(again.archivedAt).toBe(archived.archivedAt);
    const audit = await auditEntries(red.id);
    expect(audit.map((entry) => entry.action)).toEqual(["variant.updated", "variant.archived"]);
    expect(audit[1]).toMatchObject({
      summary: `Archived variant "Red" (SKU ${red.sku}) of PRD-00001`,
      changes: { status: { from: "ACTIVE", to: "ARCHIVED" } },
    });

    const lastActive = await settle(archiveVariant(product.id, blue.id, ctx));
    expect(lastActive).toBeInstanceOf(BusinessRuleError);
    expect((lastActive as BusinessRuleError).message).toBe(
      "This is the last active variant of an active product. Activate another variant or deactivate the product first.",
    );

    // Archived variants are listed last and excluded from the stock totals and variant counts.
    const detail = await getProduct(product.id);
    expect(detail.variants.map((variant) => variant.name)).toEqual(["Blue", "Red"]);
    expect(detail.stock).toEqual({ physical: 4, available: 2, reserved: 2, damaged: 0 });
    const [row] = (await list()).data;
    expect(row).toMatchObject({ variantCount: 1, stock: { physical: 4, available: 2, reserved: 2 } });
  });

  it("allows archiving the last active variant of a product that is not ACTIVE", async () => {
    const product = await create(productInput(categoryId));
    const blue = await createVariant(product.id, { name: "Blue", sku: "DR-BLU", defaultVariantName: "Red" });
    const red = await variantNamed(product.id, "Red");
    await archiveVariant(product.id, red.id, ctx);
    expect((await archiveVariant(product.id, blue.id, ctx)).status).toBe("ARCHIVED");
    const detail = await getProduct(product.id);
    expect(detail.variants.every((variant) => variant.status === "ARCHIVED")).toBe(true);
    // Without an active variant the product cannot be activated.
    await expect(update(product.id, { status: "ACTIVE" })).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(archiveVariant(product.id, "0190f2a5-7f3c-7d4e-8a1b-2c3d4e5f6a7b", ctx)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
