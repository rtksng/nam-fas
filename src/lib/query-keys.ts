/**
 * TanStack Query keys shared by every admin page (client-safe). Mutations invalidate by these keys so
 * panels on the same page stay consistent (e.g. a shipment marked delivered refreshes the order and
 * its payments).
 */
export const queryKeys = {
  dashboard: (range: { from?: string; to?: string }) => ["dashboard", range] as const,
  settings: () => ["settings"] as const,
  session: () => ["session"] as const,
  twoFactor: () => ["auth", "two-factor"] as const,

  categories: {
    all: () => ["categories"] as const,
    list: (params: Record<string, unknown>) => ["categories", "list", params] as const,
    detail: (id: string) => ["categories", "detail", id] as const,
  },
  products: {
    all: () => ["products"] as const,
    list: (params: Record<string, unknown>) => ["products", "list", params] as const,
    detail: (id: string) => ["products", "detail", id] as const,
    variantSearch: (search: string) => ["products", "variant-search", search] as const,
  },
  inventory: {
    all: () => ["inventory"] as const,
    list: (params: Record<string, unknown>) => ["inventory", "list", params] as const,
    summary: () => ["inventory", "summary"] as const,
    item: (variantId: string) => ["inventory", "item", variantId] as const,
    movements: (params: Record<string, unknown>) => ["inventory", "movements", params] as const,
  },
  customers: {
    all: () => ["customers"] as const,
    list: (params: Record<string, unknown>) => ["customers", "list", params] as const,
    detail: (id: string) => ["customers", "detail", id] as const,
    orders: (id: string, params: Record<string, unknown>) => ["customers", "orders", id, params] as const,
  },
  orders: {
    all: () => ["orders"] as const,
    list: (params: Record<string, unknown>) => ["orders", "list", params] as const,
    detail: (id: string) => ["orders", "detail", id] as const,
    quote: (payload: unknown) => ["orders", "quote", payload] as const,
  },
  payments: {
    forOrder: (orderId: string) => ["payments", "order", orderId] as const,
    codSettlements: (params: Record<string, unknown>) => ["payments", "cod-settlements", params] as const,
    razorpay: () => ["payments", "razorpay"] as const,
    reconciliations: () => ["payments", "razorpay", "reconciliations"] as const,
  },
  shipping: {
    providers: () => ["shipping", "providers"] as const,
    forOrder: (orderId: string) => ["shipping", "order", orderId] as const,
    detail: (shipmentId: string) => ["shipping", "detail", shipmentId] as const,
  },
  returnRequests: {
    forOrder: (orderId: string) => ["return-requests", "order", orderId] as const,
  },
  invoices: {
    list: (query: Record<string, unknown>) => ["invoices", "list", query] as const,
    forOrder: (orderId: string) => ["invoices", "order", orderId] as const,
    detail: (id: string) => ["invoices", "detail", id] as const,
  },
  homeBanners: {
    all: () => ["home-banners"] as const,
  },
  emails: {
    all: () => ["emails"] as const,
    list: (params: Record<string, unknown>) => ["emails", "list", params] as const,
    settings: () => ["emails", "settings"] as const,
    preview: (target: { type?: string; messageId?: string }) => ["emails", "preview", target] as const,
  },
} as const;

/** Everything that can change when an order's fulfilment or money state changes. */
export function orderRelatedKeys(orderId: string) {
  return [
    queryKeys.orders.detail(orderId),
    queryKeys.orders.all(),
    queryKeys.payments.forOrder(orderId),
    queryKeys.shipping.forOrder(orderId),
    queryKeys.invoices.forOrder(orderId),
    queryKeys.returnRequests.forOrder(orderId),
    queryKeys.inventory.all(),
    // Order actions queue customer emails (the order page lists them).
    ["emails", "list"] as const,
    ["dashboard"] as const,
  ];
}
