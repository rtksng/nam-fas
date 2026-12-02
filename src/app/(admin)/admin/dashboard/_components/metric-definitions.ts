/**
 * Tooltip texts for the dashboard figures. The wording follows the authoritative metric definitions in
 * src/modules/dashboard/dashboard.types.ts (keep both in sync when a definition changes).
 */
export const METRIC_DEFINITIONS = {
  totalSales:
    "Revenue booked in the period: the grand total of confirmed, packed, shipped and delivered orders placed in the period. Grand totals include GST, are after product and order discounts, and include the shipping and cash on delivery fees charged to the customer. Pending, cancelled and returned orders are excluded, and so are items customers returned (once the return is received). Refunds are reported separately. This is not money received.",
  orderCountForSales:
    "Number of orders included in total sales: confirmed, packed, shipped or delivered orders placed in the period.",
  averageOrderValue:
    "Total sales ÷ the number of orders included in it, rounded to the nearest paisa (₹0 when there were no sales).",
  grossProfit:
    "Gross profit on goods sold in the period — NOT net profit. Line totals after discounts, minus the GST included in them, minus the cost recorded when each order was placed. Items customers returned (once the return is received) are left out. Shipping charged to customers, courier costs, refunds and all other business expenses are excluded. Can be negative.",
  paymentsReceived:
    "Money that actually reached the business in the period (before refunds): successful UPI, bank-transfer, cash and other non-COD payments by payment date, plus COD money remitted by couriers (after their deductions) by settlement date — for any order. Failed and voided payments, and COD cash still held by couriers, are excluded. A courier remittance paid in several instalments counts each instalment on its own date.",
  codCollectedByCourier:
    "COD cash couriers collected from customers in the period (by collection date). Not yet money in the bank: it counts as a payment received only once the courier remits it.",
  refunds:
    "Money paid back to customers in the period (by refund date, for any order). It is not deducted from total sales, payments received or gross profit.",
  pendingPayments:
    "Right now (ignores the date range): what customers still owe on confirmed, packed, shipped and delivered orders — grand total minus the amount paid. Refunds do not add to it, and COD cash collected by a courier counts as paid (see pending COD settlements). Pending, cancelled and returned orders are excluded.",
  pendingCodSettlements:
    "Right now (ignores the date range): COD cash couriers have collected but not yet paid to you — collected minus settled minus courier deductions, over settlements that are not fully settled.",
  totalProducts: "Products that are not archived (draft, active and inactive).",
  activeProducts: "Products with status Active.",
  totalUnits:
    "Sellable units on hand right now: physical stock, including units reserved for orders; damaged units are not included. Counts every SKU (product variant) that is not archived, paused ones included.",
  availableUnits: "Units that can still be sold: units on hand minus units reserved for confirmed or packed orders.",
  lowStockSkuCount:
    "Number of SKUs on sale (an active product and variant; paused ones need no restocking) with some stock left but no more than their low-stock threshold — the SKU's own threshold or, when it has none, the default from Settings.",
  outOfStockSkuCount:
    "Number of SKUs on sale (an active product and variant) with nothing left to sell (0 available). Paused ones are left out.",
  valuation:
    "Inventory value at cost: units on hand × the SKU's cost price (the variant's own cost price, otherwise the product's), for every SKU that is not archived, paused ones included (they are still on your shelf). Damaged units are not valued.",
  totalCustomers: "All customers ever recorded (ignores the date range).",
  newCustomers: "Customers added in the period.",
  orderStatus:
    "Orders placed in the period (by order date), counted by their current status. Select a status to see those orders.",
  salesSeries:
    "For each day: the confirmed, packed, shipped and delivered orders placed that day and their grand total (same definition as total sales). Days without sales show zero.",
  bestSellers:
    "Top products by units sold in confirmed, packed, shipped and delivered orders placed in the period (all variants together), less units returned. Revenue is the GST-inclusive line total after discounts, without shipping.",
  lowStock:
    "SKUs on sale with no more units available than their low-stock threshold, lowest first. Available = units on hand minus units reserved for orders.",
  recentOrders: "The 8 most recently placed orders, whatever their status and date.",
} as const;
