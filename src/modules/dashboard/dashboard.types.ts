/**
 * DTOs returned by GET /api/v1/dashboard (dashboard.service.ts). Plain JSON: money is integer paise,
 * dates are business-local "YYYY-MM-DD" strings, timestamps are ISO-8601 (UTC) strings.
 * The doc comments are the authoritative metric definitions (the UI shows them as tooltips).
 * Types only — safe to import from client components.
 */
import type { OrderStatus, PaymentStatus } from "@/generated/prisma/enums";

/** The reporting period every "in the period" metric refers to. */
export interface DashboardRange {
  /** First day of the period (business-local date, inclusive). */
  from: string;
  /** Last day of the period (business-local date, inclusive). */
  to: string;
  /** IANA time zone from the business settings used to interpret `from`/`to` and to group days. */
  timeZone: string;
}

/** Catalogue size right now (ignores the date range). */
export interface DashboardCatalog {
  /** Products that are not archived (draft, active and inactive). */
  totalProducts: number;
  /** Products with status ACTIVE. */
  activeProducts: number;
}

/**
 * Stock position right now (ignores the date range). Scope: every ACTIVE SKU of a product that is
 * not archived — a SKU is one product variant, including the internal default variant of a product
 * sold without variants. Inactive and archived SKUs are left out. Same scope and definitions as
 * GET /inventory/summary, so the dashboard and the inventory page always agree.
 */
export interface DashboardInventory {
  /** Number of SKUs in scope. */
  skuCount: number;
  /** Sellable units on hand (physical stock, including reserved units; damaged units excluded). */
  totalUnits: number;
  /** Units that can still be sold: physical − reserved. */
  availableUnits: number;
  /** Units held for confirmed or packed orders that have not been handed over yet. */
  reservedUnits: number;
  /** Damaged units still on hand; never sellable and not part of `totalUnits`. */
  damagedUnits: number;
  /**
   * "Low-stock items": number of SKUs (not products, not units) with some stock left but no more than
   * their threshold: 0 < available ≤ threshold, where threshold is the SKU's own low-stock threshold or,
   * when it has none, the default from the business settings.
   */
  lowStockSkuCount: number;
  /** "Out-of-stock items": number of SKUs (not products, not units) with nothing left to sell (available = 0). */
  outOfStockSkuCount: number;
  /**
   * Inventory valuation at cost: Σ physical units × the SKU's cost price (the variant's own cost price,
   * otherwise the product's). Damaged units are not valued.
   */
  valuation: number;
}

/**
 * Orders placed in the period (by the business-local date of `placedAt`), counted by their current
 * status. `total` is the sum of the seven status counts.
 */
export interface DashboardOrderCounts {
  total: number;
  pending: number;
  confirmed: number;
  packed: number;
  shipped: number;
  delivered: number;
  cancelled: number;
  returned: number;
}

export interface DashboardCustomers {
  /** All customers ever recorded (ignores the date range). */
  total: number;
  /** Customers created in the period. */
  newInRange: number;
}

/**
 * Money figures, kept deliberately separate: revenue (`totalSales`) is what was sold, `paymentsReceived`
 * is what actually reached the business, `codCollectedByCourier` is cash still held by couriers until
 * they remit it, `refunds` is money paid back, the two `pending…` figures are open balances, and
 * `grossProfit` is a margin before expenses — not net profit.
 * "Sales-status orders" are orders with status CONFIRMED, PACKED, SHIPPED or DELIVERED.
 */
export interface DashboardFinance {
  /**
   * Revenue booked in the period: Σ grand total of sales-status orders placed in the period. Grand
   * totals include GST, are after product and order discounts, and include the shipping and COD fees
   * charged to the customer. PENDING, CANCELLED and RETURNED orders are excluded, and so are the items of
   * received returns (their share of each line). Refunds are reported separately. This is not money
   * received.
   */
  totalSales: number;
  /** Number of orders included in `totalSales`. */
  orderCountForSales: number;
  /** totalSales ÷ orderCountForSales, rounded to the nearest paisa (0 when there were no sales). */
  averageOrderValue: number;
  /**
   * Money that actually reached the business in the period (cash basis, before refunds): Σ successful
   * UPI, bank-transfer, cash and other non-COD payments by payment date, plus Σ COD money remitted by
   * couriers (settled amount, after courier deductions) by settlement date — for any order, whatever its
   * date or status. Failed and voided payments, and COD cash a courier has collected but not yet
   * remitted, are excluded. Each COD remittance (instalment) is dated on its own day (cod_remittances).
   */
  paymentsReceived: number;
  /**
   * COD cash couriers collected from customers in the period (Σ successful COD payments by collection
   * date). Not yet money in the bank: it is counted in `paymentsReceived` only once the courier remits it.
   */
  codCollectedByCourier: number;
  /**
   * Money paid back to customers in the period (Σ refunds by refund date, for any order). Not deducted
   * from `totalSales`, `paymentsReceived` or `grossProfit`.
   */
  refunds: number;
  /**
   * Snapshot right now (ignores the date range): what customers still owe on sales-status orders,
   * Σ max(grand total − amount paid, 0). Refunds do not add to it, and COD cash collected by a courier
   * counts as paid (see `pendingCodSettlements`). Pending, cancelled and returned orders are excluded.
   */
  pendingPayments: number;
  /**
   * Snapshot right now (ignores the date range): COD cash couriers collected but have not remitted yet,
   * Σ (collected − settled − deductions) over COD settlements that are not fully settled.
   */
  pendingCodSettlements: number;
  /**
   * Gross profit on goods sold in the period — NOT net profit: over the lines of sales-status orders
   * placed in the period, Σ (line total after discounts − GST included in it) − Σ (unit cost recorded
   * at order time × quantity), without the units of received returns. Shipping charged to customers,
   * courier costs, refunds and all other business expenses are excluded. Can be negative.
   */
  grossProfit: number;
}

/** One business-local day of the sales chart. */
export interface DashboardSalesPoint {
  /** Business-local date "YYYY-MM-DD". */
  date: string;
  /** Sales-status orders placed on this day (the orders counted in `sales`). */
  orders: number;
  /** Σ grand total of those orders (same definition as `finance.totalSales`). */
  sales: number;
}

/** Number of orders placed in the period with a given current status. */
export interface DashboardStatusCount {
  status: OrderStatus;
  count: number;
}

/** A recently placed order (any status). */
export interface DashboardRecentOrder {
  id: string;
  orderNumber: string;
  /** Customer name as recorded on the order. */
  customerName: string;
  grandTotal: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  /** ISO-8601 timestamp. */
  placedAt: string;
}

/** A SKU that is low on stock or out of stock (same scope as `DashboardInventory`). */
export interface DashboardLowStockItem {
  variantId: string;
  productId: string;
  productName: string;
  /** NULL for the internal default variant of a product sold without variants. */
  variantName: string | null;
  sku: string;
  /** Units that can still be sold (physical − reserved); 0 = out of stock. */
  available: number;
  /** Effective low-stock threshold: the SKU's own threshold, otherwise the business default. */
  threshold: number;
}

/** A product ranked by units sold in the period. */
export interface DashboardBestSeller {
  productId: string;
  /** Current product name. */
  productName: string;
  /** Units sold in sales-status orders placed in the period (all of the product's variants). */
  units: number;
  /** Σ line totals of those units: GST-inclusive, after product and order discounts, excluding shipping. */
  revenue: number;
}

/** GET /api/v1/dashboard response (`data`). */
export interface DashboardData {
  range: DashboardRange;
  catalog: DashboardCatalog;
  inventory: DashboardInventory;
  orders: DashboardOrderCounts;
  customers: DashboardCustomers;
  finance: DashboardFinance;
  /** One entry per business-local day of the period, oldest first; days without sales have zeros. */
  salesSeries: DashboardSalesPoint[];
  /** Orders placed in the period for every order status (zero counts included), in lifecycle order. */
  statusBreakdown: DashboardStatusCount[];
  /** The 8 most recently placed orders overall (any status, ignores the date range), newest first. */
  recentOrders: DashboardRecentOrder[];
  /** Up to 10 low-stock or out-of-stock SKUs, lowest available first (then product name, then SKU). */
  lowStock: DashboardLowStockItem[];
  /** Top 5 products by units sold in the period (ties: higher revenue first, then product name). */
  bestSellers: DashboardBestSeller[];
}
