import "server-only";

import { Prisma, type ProductStatus, type VariantStatus } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { pageMeta, pageToSkipTake, type Paginated } from "@/lib/api/pagination";
import { endOfZonedDayExclusive, startOfZonedDay } from "@/lib/datetime";
import { db, type Db, withTransaction } from "@/lib/db";
import { type AppError, BusinessRuleError, InsufficientStockError, NotFoundError } from "@/lib/errors";
import { type IdempotencyContext, type IdempotentResult, runIdempotent } from "@/lib/idempotency";
import { containsLikePattern } from "@/lib/like-pattern";
import { getStorage } from "@/lib/storage";
import { idSchema } from "@/lib/validation/common";
import { recordAudit } from "@/modules/audit/audit.service";
import { getSettings } from "@/modules/settings/settings.service";

import { applyStockAdjustment, type InventoryBalances, lockInventoryRows } from "./inventory.core";
import { ON_SALE, ON_SHELF } from "./inventory.scope";
import {
  effectiveLowStockThreshold,
  isAdjustmentAllowedWhenArchived,
  isLowStock,
  isOutOfStock,
  MAX_LOW_STOCK_THRESHOLD,
  planStockAdjustment,
  type StockAdjustmentCheck,
  type StockAdjustmentPlan,
  stockValuation,
} from "./inventory.rules";
import type {
  InventoryListQuery,
  InventoryMovementsQuery,
  InventorySort,
  StockAdjustmentData,
} from "./inventory.schemas";
import type {
  InventoryItemDto,
  InventoryMovementDto,
  InventoryRowDto,
  InventorySummaryDto,
  StockAdjustmentResultDto,
} from "./inventory.types";

/**
 * Inventory management: admin stock adjustments, low-stock thresholds, stock lists, valuation and the
 * movement ledger. Every stock change goes through inventory.core.ts (row lock → validation → one
 * immutable movement). See docs/lifecycles.md §2 and docs/api.md "Inventory".
 */

/** Idempotency scope of POST /inventory/{variantId}/adjustments. */
export const INVENTORY_ADJUST_IDEMPOTENCY_SCOPE = "inventory.adjust";

/** Movements shown on the inventory item detail. */
export const RECENT_MOVEMENTS_LIMIT = 20;

// ───────────── Row queries (raw SQL: one round trip incl. thumbnail and total count) ─────────────

interface RawInventoryRow {
  inventory_id: string;
  variant_id: string;
  product_id: string;
  product_name: string;
  product_code: string;
  product_status: ProductStatus;
  variant_name: string;
  is_default: boolean;
  sku: string;
  variant_status: VariantStatus;
  variant_sort_order: number;
  category_id: string;
  category_name: string;
  physical_quantity: number;
  reserved_quantity: number;
  available_quantity: number;
  damaged_quantity: number;
  low_stock_threshold: number | null;
  unit_cost: number;
  last_counted_at: Date | string | null;
  updated_at: Date | string;
  total_count: bigint | number;
  thumbnail_key: string | null;
  storage_key: string | null;
}

const INVENTORY_FROM = Prisma.sql`
  FROM inventory i
  JOIN product_variants v ON v.id = i.variant_id
  JOIN products p ON p.id = i.product_id
  JOIN categories c ON c.id = p.category_id`;

/** ORDER BY over the `base` columns below (used by the page CTE and the outer query alike). */
const INVENTORY_ORDER_BY: Record<InventorySort, Prisma.Sql> = {
  available_asc: Prisma.sql`available_quantity ASC, lower(product_name) ASC, variant_sort_order ASC, variant_id ASC`,
  available_desc: Prisma.sql`available_quantity DESC, lower(product_name) ASC, variant_sort_order ASC, variant_id ASC`,
  name_asc: Prisma.sql`lower(product_name) ASC, product_name ASC, variant_sort_order ASC, lower(variant_name) ASC, variant_id ASC`,
  updated_desc: Prisma.sql`updated_at DESC, variant_id ASC`,
};

/**
 * Page of variant-level stock rows. The total is computed with COUNT(*) OVER () before LIMIT, and
 * the thumbnail lookup runs only for the rows of the page (variant image → product image → any image).
 */
function inventoryRowsSql(where: Prisma.Sql, orderBy: Prisma.Sql, take: number, skip: number): Prisma.Sql {
  return Prisma.sql`
    WITH base AS (
      SELECT
        i.id AS inventory_id,
        i.variant_id,
        i.product_id,
        p.name AS product_name,
        p.product_code,
        p.status::text AS product_status,
        v.name AS variant_name,
        v.is_default,
        v.sku,
        v.status::text AS variant_status,
        v.sort_order AS variant_sort_order,
        c.id AS category_id,
        c.name AS category_name,
        i.physical_quantity,
        i.reserved_quantity,
        i.available_quantity,
        i.damaged_quantity,
        i.low_stock_threshold,
        COALESCE(v.cost_price, p.cost_price) AS unit_cost,
        i.last_counted_at,
        i.updated_at
      ${INVENTORY_FROM}
      ${where}
    ),
    page AS (
      SELECT base.*, COUNT(*) OVER () AS total_count
      FROM base
      ORDER BY ${orderBy}
      LIMIT ${take} OFFSET ${skip}
    )
    SELECT page.*, img.thumbnail_key, img.storage_key
    FROM page
    LEFT JOIN LATERAL (
      SELECT pi.thumbnail_key, pi.storage_key
      FROM product_images pi
      WHERE pi.product_id = page.product_id
      ORDER BY
        CASE WHEN pi.variant_id = page.variant_id THEN 0 WHEN pi.variant_id IS NULL THEN 1 ELSE 2 END,
        pi.sort_order,
        pi.id
      LIMIT 1
    ) img ON TRUE
    ORDER BY ${orderBy}`;
}

function whereSql(conditions: Prisma.Sql[]): Prisma.Sql {
  return conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.empty;
}

function listConditions(query: InventoryListQuery, defaultThreshold: number): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [];
  if (!query.includeArchived) conditions.push(Prisma.sql`p.status <> 'ARCHIVED' AND v.status <> 'ARCHIVED'`);
  if (query.categoryId) conditions.push(Prisma.sql`p.category_id = ${query.categoryId}::uuid`);
  if (query.search) {
    const pattern = containsLikePattern(query.search);
    conditions.push(Prisma.sql`(
      p.name ILIKE ${pattern} OR p.product_code ILIKE ${pattern} OR p.sku ILIKE ${pattern}
      OR v.sku ILIKE ${pattern} OR (NOT v.is_default AND v.name ILIKE ${pattern})
    )`);
  }
  switch (query.stock) {
    case "in_stock":
      conditions.push(Prisma.sql`i.available_quantity > 0`);
      break;
    // Low and out of stock: items on sale only, exactly what the cards and the dashboard count.
    case "low_stock":
      conditions.push(
        Prisma.sql`${ON_SALE} AND i.available_quantity > 0 AND i.available_quantity <= COALESCE(i.low_stock_threshold, ${defaultThreshold}::int)`,
      );
      break;
    case "out_of_stock":
      conditions.push(Prisma.sql`${ON_SALE} AND i.available_quantity = 0`);
      break;
    case "damaged":
      conditions.push(Prisma.sql`i.damaged_quantity > 0`);
      break;
    case "all":
      break;
  }
  return conditions;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function publicImageUrl(key: string | null): string | null {
  if (!key) return null;
  try {
    return getStorage().publicUrl(key);
  } catch {
    return null;
  }
}

function toInventoryRowDto(row: RawInventoryRow, defaultThreshold: number): InventoryRowDto {
  const physical = Number(row.physical_quantity);
  const reserved = Number(row.reserved_quantity);
  const available = Number(row.available_quantity);
  const damaged = Number(row.damaged_quantity);
  const threshold = row.low_stock_threshold === null ? null : Number(row.low_stock_threshold);
  const effectiveThreshold = effectiveLowStockThreshold(threshold, defaultThreshold);
  const unitCost = Number(row.unit_cost);
  return {
    inventoryId: row.inventory_id,
    variantId: row.variant_id,
    productId: row.product_id,
    productName: row.product_name,
    productCode: row.product_code,
    variantName: row.is_default ? null : row.variant_name,
    sku: row.sku,
    categoryId: row.category_id,
    categoryName: row.category_name,
    productStatus: row.product_status,
    variantStatus: row.variant_status,
    isArchived: row.product_status === "ARCHIVED" || row.variant_status === "ARCHIVED",
    physical,
    reserved,
    available,
    damaged,
    threshold,
    effectiveThreshold,
    isLowStock: isLowStock(available, effectiveThreshold),
    isOutOfStock: isOutOfStock(available),
    unitCost,
    valuation: stockValuation(physical, unitCost),
    lastCountedAt: row.last_counted_at === null ? null : toIso(row.last_counted_at),
    updatedAt: toIso(row.updated_at),
    thumbnailUrl: publicImageUrl(row.thumbnail_key ?? row.storage_key),
  };
}

/** One variant's stock row (archived items included), or null when the variant has no inventory. */
async function fetchInventoryRow(
  client: Db,
  variantId: string,
  defaultThreshold: number,
): Promise<InventoryRowDto | null> {
  const rows = await client.$queryRaw<RawInventoryRow[]>(
    inventoryRowsSql(Prisma.sql`WHERE i.variant_id = ${variantId}::uuid`, INVENTORY_ORDER_BY.name_asc, 1, 0),
  );
  const row = rows[0];
  return row ? toInventoryRowDto(row, defaultThreshold) : null;
}

async function requireInventoryRow(client: Db, variantId: string, defaultThreshold: number): Promise<InventoryRowDto> {
  const row = await fetchInventoryRow(client, variantId, defaultThreshold);
  if (!row) throw new NotFoundError("Inventory item");
  return row;
}

/** Malformed ids can never match a row; report them as not found instead of failing in SQL. */
function assertVariantId(variantId: string): void {
  if (!idSchema.safeParse(variantId).success) throw new NotFoundError("Inventory item");
}

function itemName(row: Pick<InventoryRowDto, "productName" | "variantName">): string {
  return row.variantName ? `${row.productName} (${row.variantName})` : row.productName;
}

// ───────────── Movement ledger (Prisma: selected fields + batched relation reads) ─────────────

const MOVEMENT_FIELDS = {
  id: true,
  inventoryId: true,
  productId: true,
  variantId: true,
  type: true,
  quantity: true,
  stockDelta: true,
  stockBefore: true,
  stockAfter: true,
  reservedDelta: true,
  reservedBefore: true,
  reservedAfter: true,
  damagedDelta: true,
  damagedBefore: true,
  damagedAfter: true,
  reason: true,
  orderId: true,
  orderItemId: true,
  referenceKey: true,
  adminId: true,
  createdAt: true,
} satisfies Prisma.InventoryMovementSelect;

/** Ledger fields plus the labels shown with them (relations are read outside transactions only). */
const MOVEMENT_SELECT = {
  ...MOVEMENT_FIELDS,
  product: { select: { name: true, productCode: true } },
  variant: { select: { name: true, sku: true, isDefault: true } },
  order: { select: { orderNumber: true } },
} satisfies Prisma.InventoryMovementSelect;

type MovementFields = Prisma.InventoryMovementGetPayload<{ select: typeof MOVEMENT_FIELDS }>;
type MovementRow = Prisma.InventoryMovementGetPayload<{ select: typeof MOVEMENT_SELECT }>;

interface MovementLabels {
  productName: string;
  productCode: string;
  variantName: string | null;
  sku: string;
  orderNumber: string | null;
}

/** Newest first; UUIDv7 ids break ties between movements written in the same millisecond. */
const MOVEMENT_ORDER_BY = [
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.InventoryMovementOrderByWithRelationInput[];

function movementLabels(row: MovementRow): MovementLabels {
  return {
    productName: row.product.name,
    productCode: row.product.productCode,
    variantName: row.variant.isDefault ? null : row.variant.name,
    sku: row.variant.sku,
    orderNumber: row.order?.orderNumber ?? null,
  };
}

function toMovementDto(row: MovementFields, labels: MovementLabels): InventoryMovementDto {
  return {
    id: row.id,
    inventoryId: row.inventoryId,
    productId: row.productId,
    variantId: row.variantId,
    productName: labels.productName,
    productCode: labels.productCode,
    variantName: labels.variantName,
    sku: labels.sku,
    type: row.type,
    quantity: row.quantity,
    stockDelta: row.stockDelta,
    stockBefore: row.stockBefore,
    stockAfter: row.stockAfter,
    reservedDelta: row.reservedDelta,
    reservedBefore: row.reservedBefore,
    reservedAfter: row.reservedAfter,
    damagedDelta: row.damagedDelta,
    damagedBefore: row.damagedBefore,
    damagedAfter: row.damagedAfter,
    availableBefore: row.stockBefore - row.reservedBefore,
    availableAfter: row.stockAfter - row.reservedAfter,
    reason: row.reason,
    orderId: row.orderId,
    orderItemId: row.orderItemId,
    orderNumber: labels.orderNumber,
    referenceKey: row.referenceKey,
    adminId: row.adminId,
    actor: row.adminId ? "admin" : "system",
    createdAt: row.createdAt.toISOString(),
  };
}

// ───────────── Adjustments ─────────────

function adjustmentRejection(check: Extract<StockAdjustmentCheck, { ok: false }>, row: InventoryRowDto): AppError {
  if (check.problem === "invalid_quantity" || check.problem === "too_large")
    return new BusinessRuleError(check.message);
  return new InsufficientStockError(
    [
      {
        variantId: row.variantId,
        sku: row.sku,
        name: itemName(row),
        requested: check.requested,
        available: check.available,
      },
    ],
    check.message,
  );
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function adjustmentSummary(adjustment: StockAdjustmentData, sku: string, plan: StockAdjustmentPlan): string {
  switch (adjustment.kind) {
    case "replenish":
      return `Replenished ${adjustment.quantity} unit(s) of ${sku}`;
    case "adjust":
      return `Adjusted stock of ${sku} by ${signed(adjustment.delta)} unit(s)`;
    case "damage":
      return `Marked ${adjustment.quantity} unit(s) of ${sku} as damaged`;
    case "write_off_damaged":
      return `Wrote off ${adjustment.quantity} damaged unit(s) of ${sku}`;
    case "reconcile":
      return plan.stockDelta === 0
        ? `Stock count of ${sku} matched the records (${adjustment.countedQuantity} unit(s))`
        : `Stock count of ${sku}: ${adjustment.countedQuantity} unit(s) (${signed(plan.stockDelta)})`;
  }
}

/**
 * Applies an admin stock adjustment (replenish, manual ±adjustment, mark damaged, write off damaged
 * stock, or physical-count reconciliation) in one transaction: idempotency key (scope
 * "inventory.adjust") → inventory row lock → re-checks (archived items, available/damaged/reserved
 * units) → inventory.core movement → audit `inventory.adjusted`.
 *
 * Archived products/variants accept only `reconcile` and `write_off_damaged`. A reconciliation whose
 * count equals the recorded stock writes no movement (`countMatched: true`); only the last-counted
 * time is updated.
 *
 * @throws NotFoundError when the variant has no inventory record
 * @throws InsufficientStockError (409) when the result would be negative or below the reserved units
 * @throws BusinessRuleError (422) for archived items
 * @throws IdempotencyKeyReusedError (422) when the key was used for a different request
 */
export async function adjustStock(
  variantId: string,
  adjustment: StockAdjustmentData,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<StockAdjustmentResultDto>> {
  assertVariantId(variantId);
  const { defaultLowStockThreshold } = await getSettings();

  return withTransaction((tx) =>
    runIdempotent(tx, opts.idempotency, async () => {
      // Lock first, then read: every check below sees the committed, current state of this item.
      const locked = (await lockInventoryRows(tx, [variantId])).get(variantId);
      if (!locked) throw new NotFoundError("Inventory item");
      const current = await requireInventoryRow(tx, variantId, defaultLowStockThreshold);

      if (current.isArchived && !isAdjustmentAllowedWhenArchived(adjustment.kind)) {
        throw new BusinessRuleError(
          "This item is archived. Only physical stock counts and write-offs of damaged stock are allowed until it is restored.",
        );
      }

      const balances: InventoryBalances = {
        physical: locked.physical,
        reserved: locked.reserved,
        available: locked.available,
        damaged: locked.damaged,
      };
      const check = planStockAdjustment(balances, adjustment);
      if (!check.ok) throw adjustmentRejection(check, current);
      const { plan } = check;

      const movement = await applyStockAdjustment(tx, variantId, adjustment, ctx.adminId);
      const inventory = await requireInventoryRow(tx, variantId, defaultLowStockThreshold);
      // Scalar read only: relation loading inside an interactive transaction issues concurrent
      // queries on its single connection. Admin adjustments never reference an order.
      const movementRow = movement
        ? await tx.inventoryMovement.findUniqueOrThrow({ where: { id: movement.movementId }, select: MOVEMENT_FIELDS })
        : null;

      await recordAudit(tx, ctx, {
        action: "inventory.adjusted",
        entityType: "inventory",
        entityId: current.inventoryId,
        summary: adjustmentSummary(adjustment, current.sku, plan),
        changes: {
          kind: adjustment.kind,
          variantId,
          sku: current.sku,
          movementId: movement?.movementId ?? null,
          movementType: plan.movementType,
          quantity: plan.quantity,
          ...(adjustment.kind === "adjust" && { delta: adjustment.delta }),
          ...(adjustment.kind === "reconcile" && { countedQuantity: adjustment.countedQuantity }),
          stockDelta: plan.stockDelta,
          damagedDelta: plan.damagedDelta,
          reason: adjustment.reason ?? null,
          before: movement?.before ?? balances,
          after: movement?.after ?? balances,
        },
      });

      return {
        inventory,
        movement: movementRow
          ? toMovementDto(movementRow, {
              productName: inventory.productName,
              productCode: inventory.productCode,
              variantName: inventory.variantName,
              sku: inventory.sku,
              orderNumber: null,
            })
          : null,
        countMatched: movement === null,
        note: movement
          ? null
          : `The counted quantity matches the recorded stock (${inventory.physical} unit(s)); no stock movement was needed.`,
      };
    }),
  );
}

/**
 * Sets the variant's low-stock threshold (`null` = use the business default) and audits
 * `inventory.threshold_changed`. Setting the current value again is a no-op.
 */
export async function setLowStockThreshold(
  variantId: string,
  value: number | null,
  ctx: ServiceContext,
): Promise<InventoryRowDto> {
  assertVariantId(variantId);
  if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > MAX_LOW_STOCK_THRESHOLD)) {
    throw new BusinessRuleError(
      `The low-stock threshold must be a whole number between 0 and ${MAX_LOW_STOCK_THRESHOLD}.`,
    );
  }
  const { defaultLowStockThreshold } = await getSettings();

  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; low_stock_threshold: number | null }[]>`
      SELECT id, low_stock_threshold FROM inventory WHERE variant_id = ${variantId}::uuid FOR UPDATE`;
    const locked = rows[0];
    if (!locked) throw new NotFoundError("Inventory item");
    const previous = locked.low_stock_threshold === null ? null : Number(locked.low_stock_threshold);
    if (previous === value) return requireInventoryRow(tx, variantId, defaultLowStockThreshold);

    await tx.inventory.update({ where: { id: locked.id }, data: { lowStockThreshold: value } });
    const row = await requireInventoryRow(tx, variantId, defaultLowStockThreshold);
    await recordAudit(tx, ctx, {
      action: "inventory.threshold_changed",
      entityType: "inventory",
      entityId: locked.id,
      summary:
        value === null
          ? `Low-stock threshold of ${row.sku} reset to the default (${defaultLowStockThreshold})`
          : `Low-stock threshold of ${row.sku} set to ${value}`,
      changes: { lowStockThreshold: { from: previous, to: value } },
    });
    return row;
  });
}

// ───────────── Queries ─────────────

/**
 * Variant-level stock rows with search (product name/code/SKU, variant SKU/name), category, stock
 * filter and sort. Archived products/variants are excluded unless `includeArchived`.
 */
export async function listInventory(query: InventoryListQuery): Promise<Paginated<InventoryRowDto>> {
  const { defaultLowStockThreshold } = await getSettings();
  const where = whereSql(listConditions(query, defaultLowStockThreshold));
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);

  const rows = await db.$queryRaw<RawInventoryRow[]>(
    inventoryRowsSql(where, INVENTORY_ORDER_BY[query.sort], take, skip),
  );
  let total = rows[0] ? Number(rows[0].total_count) : 0;
  if (rows.length === 0 && skip > 0) {
    // A page past the end returns no rows (and so no window count): count separately.
    const counted = await db.$queryRaw<{ count: number }[]>`SELECT COUNT(*)::int AS count ${INVENTORY_FROM} ${where}`;
    total = Number(counted[0]?.count ?? 0);
  }

  return {
    data: rows.map((row) => toInventoryRowDto(row, defaultLowStockThreshold)),
    meta: pageMeta(query.page, query.pageSize, total),
  };
}

interface RawSummaryRow {
  variant_count: number;
  total_physical: bigint | number;
  total_available: bigint | number;
  total_reserved: bigint | number;
  total_damaged: bigint | number;
  low_stock_count: number;
  out_of_stock_count: number;
  valuation: bigint | number;
}

/**
 * Stock totals and valuation (Σ physical × effective unit cost) over everything on the shelf (not
 * archived, paused items included); the low/out-of-stock counts over items on sale only
 * (inventory.scope.ts).
 */
export async function getInventorySummary(): Promise<InventorySummaryDto> {
  const { defaultLowStockThreshold } = await getSettings();
  const rows = await db.$queryRaw<RawSummaryRow[]>`
    SELECT
      COUNT(*)::int AS variant_count,
      COALESCE(SUM(i.physical_quantity), 0)::bigint AS total_physical,
      COALESCE(SUM(i.available_quantity), 0)::bigint AS total_available,
      COALESCE(SUM(i.reserved_quantity), 0)::bigint AS total_reserved,
      COALESCE(SUM(i.damaged_quantity), 0)::bigint AS total_damaged,
      (COUNT(*) FILTER (
        WHERE ${ON_SALE} AND i.available_quantity > 0
          AND i.available_quantity <= COALESCE(i.low_stock_threshold, ${defaultLowStockThreshold}::int)
      ))::int AS low_stock_count,
      (COUNT(*) FILTER (WHERE ${ON_SALE} AND i.available_quantity = 0))::int AS out_of_stock_count,
      COALESCE(SUM(i.physical_quantity::bigint * COALESCE(v.cost_price, p.cost_price)), 0)::bigint AS valuation
    FROM inventory i
    JOIN product_variants v ON v.id = i.variant_id
    JOIN products p ON p.id = i.product_id
    WHERE ${ON_SHELF}`;
  const row = rows[0];
  return {
    variantCount: Number(row?.variant_count ?? 0),
    totalPhysical: Number(row?.total_physical ?? 0),
    totalAvailable: Number(row?.total_available ?? 0),
    totalReserved: Number(row?.total_reserved ?? 0),
    totalDamaged: Number(row?.total_damaged ?? 0),
    lowStockCount: Number(row?.low_stock_count ?? 0),
    outOfStockCount: Number(row?.out_of_stock_count ?? 0),
    valuation: Number(row?.valuation ?? 0),
    defaultLowStockThreshold,
  };
}

/** One variant's stock row (archived items included) with its last 20 movements, newest first. */
export async function getInventoryItem(variantId: string): Promise<InventoryItemDto> {
  assertVariantId(variantId);
  const { defaultLowStockThreshold } = await getSettings();
  const [row, movements] = await Promise.all([
    fetchInventoryRow(db, variantId, defaultLowStockThreshold),
    db.inventoryMovement.findMany({
      where: { variantId },
      orderBy: MOVEMENT_ORDER_BY,
      take: RECENT_MOVEMENTS_LIMIT,
      select: MOVEMENT_SELECT,
    }),
  ]);
  if (!row) throw new NotFoundError("Inventory item");
  return { ...row, movements: movements.map((movement) => toMovementDto(movement, movementLabels(movement))) };
}

/**
 * Movement ledger, newest first, filtered by variant, product, order, type and business-local date
 * range (`from`/`to` inclusive, converted with the time zone from settings).
 */
export async function listMovements(query: InventoryMovementsQuery): Promise<Paginated<InventoryMovementDto>> {
  const where: Prisma.InventoryMovementWhereInput = {};
  if (query.variantId) where.variantId = query.variantId;
  if (query.productId) where.productId = query.productId;
  if (query.orderId) where.orderId = query.orderId;
  if (query.type) where.type = query.type;
  if (query.from || query.to) {
    const { timeZone } = await getSettings();
    where.createdAt = {
      ...(query.from ? { gte: startOfZonedDay(query.from, timeZone) } : {}),
      ...(query.to ? { lt: endOfZonedDayExclusive(query.to, timeZone) } : {}),
    };
  }
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);

  const [rows, total] = await Promise.all([
    db.inventoryMovement.findMany({ where, orderBy: MOVEMENT_ORDER_BY, skip, take, select: MOVEMENT_SELECT }),
    db.inventoryMovement.count({ where }),
  ]);
  return {
    data: rows.map((row) => toMovementDto(row, movementLabels(row))),
    meta: pageMeta(query.page, query.pageSize, total),
  };
}
