import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { endOfZonedDayExclusive, startOfZonedDay } from "@/lib/datetime";
import { type Tx, withTransaction } from "@/lib/db";
import { ValidationError } from "@/lib/errors";
import { ON_SALE, ON_SHELF } from "@/modules/inventory/inventory.scope";
import { type OrderStatusValue, SALES_STATUSES } from "@/modules/orders/orders.rules";
import { getSettings } from "@/modules/settings/settings.service";

import {
  DASHBOARD_BEST_SELLERS_LIMIT,
  DASHBOARD_LOW_STOCK_LIMIT,
  DASHBOARD_RECENT_ORDERS_LIMIT,
  type DashboardPeriod,
  type DashboardQuery,
  type OrderStatusAggregate,
  resolveDashboardPeriod,
  rollUpOrders,
  toPostgresTimeZone,
} from "./dashboard.rules";
import type {
  DashboardBestSeller,
  DashboardData,
  DashboardInventory,
  DashboardLowStockItem,
  DashboardRecentOrder,
  DashboardSalesPoint,
} from "./dashboard.types";

/**
 * Dashboard metrics (project.md §5; definitions in dashboard.types.ts). Read-only: every figure is
 * aggregated in PostgreSQL from the business records, inside one REPEATABLE READ, READ ONLY
 * transaction so that all panels describe the same snapshot (e.g. the sales chart always adds up to
 * the sales total).
 */

/** The period as UTC instants plus what the SQL needs to group by business-local day. */
interface ReportWindow extends DashboardPeriod {
  /** Start of `from` in the business time zone (inclusive). */
  start: Date;
  /** Start of the day after `to` in the business time zone (exclusive). */
  end: Date;
  /** Business time zone spelled for PostgreSQL `AT TIME ZONE` (see toPostgresTimeZone). */
  sqlTimeZone: string;
}

type SqlNumber = bigint | number | null;

/** bigint / int aggregates → JS number (paise and counts stay far below 2^53). */
function toNumber(value: SqlNumber | undefined): number {
  return Number(value ?? 0);
}

/** `o.status IN (…)` list of the statuses that count as sales (CONFIRMED, PACKED, SHIPPED, DELIVERED). */
const SALES_STATUS_LIST = Prisma.join(SALES_STATUSES.map((status) => Prisma.sql`${status}::"OrderStatus"`));

/** `column` falls inside the period: [start of `from`, start of the day after `to`) in the business time zone. */
function inWindow(column: Prisma.Sql, window: ReportWindow): Prisma.Sql {
  return Prisma.sql`${column} >= ${window.start.toISOString()}::timestamptz AND ${column} < ${window.end.toISOString()}::timestamptz`;
}

const PLACED_AT = Prisma.sql`o.placed_at`;

/**
 * `FROM … WHERE <scope>` of the stock positions the dashboard counts: everything on the shelf for the
 * unit totals and the value, items on sale for the low and out-of-stock figures (inventory.scope.ts) —
 * the same scopes as inventory.service `getInventorySummary`, so both pages agree.
 */
const STOCK_ON_SHELF = Prisma.sql`
  FROM inventory i
  JOIN product_variants v ON v.id = i.variant_id
  JOIN products p ON p.id = i.product_id
  WHERE ${ON_SHELF}`;

/**
 * Units customers returned, per order item, from received returns only (the owner's choice, 30 Nov
 * 2026: returned items no longer count as sold). A unit's value is its share of the line (line totals
 * already include the line's share of an order discount); profit likewise, net of GST and cost.
 * Only returns of orders placed in the period are read (a return belongs to its order's period), so a
 * month's dashboard never goes through every return ever made.
 */
function returnedPerItem(window: ReportWindow): Prisma.Sql {
  return Prisma.sql`
  SELECT ri.order_item_id, sum(ri.quantity)::int AS quantity
  FROM order_returns r
  JOIN order_return_items ri ON ri.return_id = r.id
  WHERE r.status = 'RECEIVED'
    AND r.order_id IN (SELECT o.id FROM orders o WHERE ${inWindow(PLACED_AT, window)})
  GROUP BY ri.order_item_id`;
}

/**
 * An order's gross profit before returns: its lines net of GST and cost. The database keeps the order's
 * totals equal to the sums over its lines (trigger check_order_totals: items_subtotal, order discount,
 * tax_total and total_cost), so this is Σ(line_total − tax_amount − unit_cost × quantity) without reading
 * the lines.
 */
const ORDER_GROSS_PROFIT = Prisma.sql`(o.items_subtotal - o.order_discount_amount - o.tax_total - o.total_cost)::bigint`;

function effectiveThreshold(defaultThreshold: number): Prisma.Sql {
  return Prisma.sql`COALESCE(i.low_stock_threshold, ${defaultThreshold}::int)`;
}

// ───────────── Queries ─────────────

interface CatalogCustomersRow {
  total_products: SqlNumber;
  active_products: SqlNumber;
  total_customers: SqlNumber;
  new_customers: SqlNumber;
}

async function loadCatalogAndCustomers(tx: Tx, window: ReportWindow) {
  const rows = await tx.$queryRaw<CatalogCustomersRow[]>`
    SELECT
      (SELECT count(*) FROM products p WHERE p.status <> 'ARCHIVED')::int AS total_products,
      (SELECT count(*) FROM products p WHERE p.status = 'ACTIVE')::int AS active_products,
      (SELECT count(*) FROM customers c)::int AS total_customers,
      (SELECT count(*) FROM customers c WHERE ${inWindow(Prisma.sql`c.created_at`, window)})::int AS new_customers`;
  const row = rows[0];
  return {
    catalog: { totalProducts: toNumber(row?.total_products), activeProducts: toNumber(row?.active_products) },
    customers: { total: toNumber(row?.total_customers), newInRange: toNumber(row?.new_customers) },
  };
}

interface InventoryRow {
  sku_count: SqlNumber;
  total_units: SqlNumber;
  available_units: SqlNumber;
  reserved_units: SqlNumber;
  damaged_units: SqlNumber;
  low_stock_sku_count: SqlNumber;
  out_of_stock_sku_count: SqlNumber;
  valuation: SqlNumber;
}

async function loadInventory(tx: Tx, defaultThreshold: number): Promise<DashboardInventory> {
  const rows = await tx.$queryRaw<InventoryRow[]>`
    SELECT
      count(*)::int AS sku_count,
      COALESCE(sum(i.physical_quantity), 0)::bigint AS total_units,
      COALESCE(sum(i.available_quantity), 0)::bigint AS available_units,
      COALESCE(sum(i.reserved_quantity), 0)::bigint AS reserved_units,
      COALESCE(sum(i.damaged_quantity), 0)::bigint AS damaged_units,
      (count(*) FILTER (
        WHERE ${ON_SALE} AND i.available_quantity > 0 AND i.available_quantity <= ${effectiveThreshold(defaultThreshold)}
      ))::int AS low_stock_sku_count,
      (count(*) FILTER (WHERE ${ON_SALE} AND i.available_quantity = 0))::int AS out_of_stock_sku_count,
      COALESCE(sum(i.physical_quantity::bigint * COALESCE(v.cost_price, p.cost_price)), 0)::bigint AS valuation
    ${STOCK_ON_SHELF}`;
  const row = rows[0];
  return {
    skuCount: toNumber(row?.sku_count),
    totalUnits: toNumber(row?.total_units),
    availableUnits: toNumber(row?.available_units),
    reservedUnits: toNumber(row?.reserved_units),
    damagedUnits: toNumber(row?.damaged_units),
    lowStockSkuCount: toNumber(row?.low_stock_sku_count),
    outOfStockSkuCount: toNumber(row?.out_of_stock_sku_count),
    valuation: toNumber(row?.valuation),
  };
}

interface OrderAggregateRow {
  status: OrderStatusValue;
  order_count: SqlNumber;
  grand_total: SqlNumber;
  gross_profit: SqlNumber;
}

/**
 * Orders placed in the period grouped by current status, with Σ grand total and line-level gross profit,
 * both without the items of received returns.
 * Website orders still waiting for their online payment, or cancelled for not being paid in time, are not
 * orders yet: left out (as from the working list).
 */
async function loadOrderAggregates(tx: Tx, window: ReportWindow): Promise<OrderStatusAggregate[]> {
  // Profit comes from each order's own totals (ORDER_GROSS_PROFIT); only the lines of returned items are
  // read, to take their share back out.
  const rows = await tx.$queryRaw<OrderAggregateRow[]>`
    WITH period_orders AS (
      SELECT o.id, o.status, o.grand_total, ${ORDER_GROSS_PROFIT} AS gross_profit
      FROM orders o
      WHERE ${inWindow(PLACED_AT, window)}
        AND o.status <> 'AWAITING_PAYMENT' AND o.payment_expired_at IS NULL
    ),
    returned AS (
      SELECT oi.order_id,
             sum(round(oi.line_total::numeric * rt.quantity / oi.quantity)) AS returned_value,
             sum(round(
               (oi.line_total - oi.tax_amount - oi.unit_cost::bigint * oi.quantity)::numeric * rt.quantity / oi.quantity
             )) AS returned_profit
      FROM (${returnedPerItem(window)}) rt
      JOIN order_items oi ON oi.id = rt.order_item_id
      GROUP BY oi.order_id
    )
    SELECT po.status::text AS status,
           count(*)::int AS order_count,
           COALESCE(sum(po.grand_total - COALESCE(rv.returned_value, 0)), 0)::bigint AS grand_total,
           COALESCE(sum(po.gross_profit - COALESCE(rv.returned_profit, 0)), 0)::bigint AS gross_profit
    FROM period_orders po
    LEFT JOIN returned rv ON rv.order_id = po.id
    GROUP BY po.status`;
  return rows.map((row) => ({
    status: row.status,
    count: toNumber(row.order_count),
    grandTotal: toNumber(row.grand_total),
    grossProfit: toNumber(row.gross_profit),
  }));
}

interface CashRow {
  non_cod_payments: SqlNumber;
  cod_remitted: SqlNumber;
  cod_collected: SqlNumber;
  refunds: SqlNumber;
  pending_payments: SqlNumber;
  pending_cod: SqlNumber;
}

/**
 * Cash movements in the period (by their own dates) and the all-time open balances. The open balances
 * read only orders with money still due (partial index orders_balance_due_idx) and unsettled COD.
 */
async function loadCashFigures(tx: Tx, window: ReportWindow) {
  const rows = await tx.$queryRaw<CashRow[]>`
    SELECT
      (SELECT COALESCE(sum(pm.amount), 0) FROM payments pm
        WHERE pm.status = 'SUCCEEDED' AND pm.method <> 'COD'
          AND ${inWindow(Prisma.sql`pm.paid_at`, window)})::bigint AS non_cod_payments,
      (SELECT COALESCE(sum(cr.amount), 0) FROM cod_remittances cr
        WHERE ${inWindow(Prisma.sql`cr.remitted_at`, window)})::bigint AS cod_remitted,
      (SELECT COALESCE(sum(pm.amount), 0) FROM payments pm
        WHERE pm.status = 'SUCCEEDED' AND pm.method = 'COD'
          AND ${inWindow(Prisma.sql`pm.paid_at`, window)})::bigint AS cod_collected,
      (SELECT COALESCE(sum(r.amount), 0) FROM refunds r
        WHERE ${inWindow(Prisma.sql`r.refunded_at`, window)})::bigint AS refunds,
      (SELECT COALESCE(sum(o.grand_total - o.amount_paid), 0) FROM orders o
        WHERE o.status IN (${SALES_STATUS_LIST}) AND o.amount_paid < o.grand_total)::bigint AS pending_payments,
      (SELECT COALESCE(sum(cs.collected_amount - cs.settled_amount - cs.deduction_amount), 0) FROM cod_settlements cs
        WHERE cs.status IN ('PENDING', 'PARTIALLY_SETTLED'))::bigint AS pending_cod`;
  const row = rows[0];
  return {
    paymentsReceived: toNumber(row?.non_cod_payments) + toNumber(row?.cod_remitted),
    codCollectedByCourier: toNumber(row?.cod_collected),
    refunds: toNumber(row?.refunds),
    pendingPayments: toNumber(row?.pending_payments),
    pendingCodSettlements: toNumber(row?.pending_cod),
  };
}

interface SalesPointRow {
  date: string;
  orders: SqlNumber;
  sales: SqlNumber;
}

/**
 * One row per business-local day of the period (generate_series), joined with the sales-status orders
 * grouped by the business-local date of placed_at (AT TIME ZONE) — days without sales are zero-filled.
 */
async function loadSalesSeries(tx: Tx, window: ReportWindow): Promise<DashboardSalesPoint[]> {
  const rows = await tx.$queryRaw<SalesPointRow[]>`
    SELECT to_char(d.day::timestamp, 'YYYY-MM-DD') AS date,
           COALESCE(s.orders, 0)::int AS orders,
           COALESCE(s.sales, 0)::bigint AS sales
    FROM (
      SELECT ${window.from}::date + g.n AS day
      FROM generate_series(0, ${window.days - 1}::int) AS g(n)
    ) AS d
    LEFT JOIN (
      SELECT (o.placed_at AT TIME ZONE ${window.sqlTimeZone}::text)::date AS day,
             count(*) AS orders,
             sum(o.grand_total - COALESCE(ret.returned_value, 0)) AS sales
      FROM orders o
      LEFT JOIN (
        SELECT oi.order_id, sum(round(oi.line_total::numeric * rt.quantity / oi.quantity)) AS returned_value
        FROM (${returnedPerItem(window)}) rt
        JOIN order_items oi ON oi.id = rt.order_item_id
        GROUP BY oi.order_id
      ) ret ON ret.order_id = o.id
      WHERE ${inWindow(PLACED_AT, window)} AND o.status IN (${SALES_STATUS_LIST})
      GROUP BY 1
    ) AS s ON s.day = d.day
    ORDER BY d.day`;
  return rows.map((row) => ({ date: row.date, orders: toNumber(row.orders), sales: toNumber(row.sales) }));
}

async function loadRecentOrders(tx: Tx): Promise<DashboardRecentOrder[]> {
  const orders = await tx.order.findMany({
    where: { NOT: [{ status: "AWAITING_PAYMENT" }, { paymentExpiredAt: { not: null } }] },
    orderBy: [{ placedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    take: DASHBOARD_RECENT_ORDERS_LIMIT,
    select: {
      id: true,
      orderNumber: true,
      customerName: true,
      grandTotal: true,
      status: true,
      paymentStatus: true,
      placedAt: true,
    },
  });
  return orders.map((order) => ({ ...order, placedAt: order.placedAt.toISOString() }));
}

interface LowStockRow {
  variant_id: string;
  product_id: string;
  product_name: string;
  variant_name: string | null;
  sku: string;
  available: SqlNumber;
  threshold: SqlNumber;
}

async function loadLowStock(tx: Tx, defaultThreshold: number): Promise<DashboardLowStockItem[]> {
  const threshold = effectiveThreshold(defaultThreshold);
  const rows = await tx.$queryRaw<LowStockRow[]>`
    SELECT i.variant_id, i.product_id, p.name AS product_name,
           CASE WHEN v.is_default THEN NULL ELSE v.name END AS variant_name,
           v.sku, i.available_quantity AS available, ${threshold} AS threshold
    ${STOCK_ON_SHELF}
      AND ${ON_SALE}
      AND (i.available_quantity = 0 OR i.available_quantity <= ${threshold})
    ORDER BY i.available_quantity ASC, p.name ASC, v.sku ASC
    LIMIT ${DASHBOARD_LOW_STOCK_LIMIT}`;
  return rows.map((row) => ({
    variantId: row.variant_id,
    productId: row.product_id,
    productName: row.product_name,
    variantName: row.variant_name,
    sku: row.sku,
    available: toNumber(row.available),
    threshold: toNumber(row.threshold),
  }));
}

interface BestSellerRow {
  product_id: string;
  product_name: string;
  units: SqlNumber;
  revenue: SqlNumber;
}

async function loadBestSellers(tx: Tx, window: ReportWindow): Promise<DashboardBestSeller[]> {
  const rows = await tx.$queryRaw<BestSellerRow[]>`
    SELECT oi.product_id, p.name AS product_name,
           sum(oi.quantity - COALESCE(rt.quantity, 0))::bigint AS units,
           sum(CASE WHEN rt.quantity IS NULL THEN oi.line_total
                    ELSE oi.line_total - round(oi.line_total::numeric * rt.quantity / oi.quantity) END)::bigint AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    JOIN products p ON p.id = oi.product_id
    LEFT JOIN (${returnedPerItem(window)}) rt ON rt.order_item_id = oi.id
    WHERE ${inWindow(PLACED_AT, window)} AND o.status IN (${SALES_STATUS_LIST})
    GROUP BY oi.product_id, p.name
    HAVING sum(oi.quantity - COALESCE(rt.quantity, 0)) > 0
    ORDER BY units DESC, revenue DESC, p.name ASC, oi.product_id ASC
    LIMIT ${DASHBOARD_BEST_SELLERS_LIMIT}`;
  return rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name,
    units: toNumber(row.units),
    revenue: toNumber(row.revenue),
  }));
}

// ───────────── Public API ─────────────

/**
 * GET /api/v1/dashboard. `query.from`/`query.to` are inclusive business-local "YYYY-MM-DD" dates
 * (settings.timeZone): `to` defaults to today and `from` to the 30-day period ending on `to`; periods
 * longer than 366 days (or ending before they start) are rejected with a ValidationError.
 * `options.now` is the instant that defines "today" (defaults to the current time).
 */
export async function getDashboard(query: DashboardQuery = {}, options: { now?: Date } = {}): Promise<DashboardData> {
  const settings = await getSettings();
  const { timeZone, defaultLowStockThreshold } = settings;
  const resolved = resolveDashboardPeriod(query, timeZone, options.now ?? new Date());
  if (!resolved.ok) throw new ValidationError(resolved.issue.message, [resolved.issue]);
  const { period } = resolved;
  const window: ReportWindow = {
    ...period,
    start: startOfZonedDay(period.from, timeZone),
    end: endOfZonedDayExclusive(period.to, timeZone),
    sqlTimeZone: toPostgresTimeZone(timeZone),
  };

  // REPEATABLE READ: one snapshot for every query below. READ ONLY: this module never writes.
  return withTransaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const { catalog, customers } = await loadCatalogAndCustomers(tx, window);
      const inventory = await loadInventory(tx, defaultLowStockThreshold);
      const rollup = rollUpOrders(await loadOrderAggregates(tx, window));
      const cash = await loadCashFigures(tx, window);
      const salesSeries = await loadSalesSeries(tx, window);
      const recentOrders = await loadRecentOrders(tx);
      const lowStock = await loadLowStock(tx, defaultLowStockThreshold);
      const bestSellers = await loadBestSellers(tx, window);

      return {
        range: { from: period.from, to: period.to, timeZone },
        catalog,
        inventory,
        orders: rollup.orders,
        customers,
        finance: {
          totalSales: rollup.totalSales,
          orderCountForSales: rollup.orderCountForSales,
          averageOrderValue: rollup.averageOrderValue,
          paymentsReceived: cash.paymentsReceived,
          codCollectedByCourier: cash.codCollectedByCourier,
          refunds: cash.refunds,
          pendingPayments: cash.pendingPayments,
          pendingCodSettlements: cash.pendingCodSettlements,
          grossProfit: rollup.grossProfit,
        },
        salesSeries,
        statusBreakdown: rollup.statusBreakdown,
        recentOrders,
        lowStock,
        bestSellers,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
