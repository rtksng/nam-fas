/**
 * Client-safe application constants (no secrets). Shared by UI, validation schemas and services.
 */

export const APP_NAME = "Saree Shop Admin";

export const CURRENCY = "INR" as const;
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/** Money limits in paise. */
export const MONEY_LIMITS = {
  /** ₹10,00,000 per unit. */
  maxUnitPrice: 100_000_000,
  /** ₹2,00,00,000 per order / payment. */
  maxOrderTotal: 2_000_000_000,
  /** ₹1,00,000 shipping charge. */
  maxShippingCharge: 10_000_000,
  /** ₹500 cash on delivery fee (a shop rule, and on each COD order). */
  maxCodFee: 50_000,
} as const;

export const QUANTITY_LIMITS = {
  maxOrderLineQuantity: 1_000,
  maxStockAdjustment: 100_000,
  maxOrderLines: 100,
} as const;

export const PAGINATION = {
  defaultPageSize: 20,
  maxPageSize: 100,
} as const;

/**
 * The admin is signed out this long after signing in, however active (the owner's choice, 30 Nov
 * 2026: sign in once each working day, as OWASP ASVS level 2 asks). SESSION_MAX_AGE_HOURS is the limit
 * without use.
 */
export const ADMIN_SESSION_MAX_HOURS = 12;

export const UPLOAD_LIMITS = {
  maxImageBytes: 8 * 1024 * 1024,
  maxImageDimension: 8_000,
  minImageDimension: 100,
  outputMaxDimension: 2_000,
  thumbnailDimension: 400,
  maxImagesPerProduct: 20,
} as const;

export const PASSWORD_POLICY = {
  minLength: 12,
  maxLength: 128,
} as const;

export const IDEMPOTENCY = {
  headerName: "idempotency-key",
  replayHeaderName: "idempotent-replayed",
  retentionHours: 24,
} as const;

/** Sidebar / breadcrumb routes. */
export const ROUTES = {
  login: "/login",
  dashboard: "/admin/dashboard",
  products: "/admin/products",
  productNew: "/admin/products/new",
  categories: "/admin/products/categories",
  inventory: "/admin/inventory",
  inventoryAdjustments: "/admin/inventory/adjustments",
  inventoryMovements: "/admin/inventory/movements",
  orders: "/admin/orders",
  orderNew: "/admin/orders/new",
  invoices: "/admin/orders/invoices",
  customers: "/admin/customers",
  emails: "/admin/emails",
  homeBanners: "/admin/home-banners",
  settings: "/admin/settings",
} as const;
