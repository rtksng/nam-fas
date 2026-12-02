/**
 * Admin navigation (project.md §19) and URL → breadcrumb derivation. Pure and client-safe.
 */
import {
  Boxes,
  FileText,
  GalleryHorizontalEnd,
  History,
  LayoutDashboard,
  Mail,
  Package,
  PackagePlus,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  SquarePlus,
  Tags,
  Users,
  type LucideIcon,
} from "lucide-react";

import type { BreadcrumbEntry } from "@/components/shared/breadcrumbs";
import { ROUTES } from "@/config/constants";

export interface NavItem {
  title: string;
  href: string;
  icon: LucideIcon;
}

export interface NavGroup {
  id: string;
  /** Section heading; groups without a label render as plain items. */
  label?: string;
  items: readonly NavItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  { id: "overview", items: [{ title: "Dashboard", href: ROUTES.dashboard, icon: LayoutDashboard }] },
  {
    id: "products",
    label: "Products",
    items: [
      { title: "All products", href: ROUTES.products, icon: Package },
      { title: "Add product", href: ROUTES.productNew, icon: PackagePlus },
      { title: "Categories", href: ROUTES.categories, icon: Tags },
    ],
  },
  {
    id: "inventory",
    label: "Inventory",
    items: [
      { title: "Stock overview", href: ROUTES.inventory, icon: Boxes },
      { title: "Stock adjustments", href: ROUTES.inventoryAdjustments, icon: SlidersHorizontal },
      { title: "Movement history", href: ROUTES.inventoryMovements, icon: History },
    ],
  },
  {
    id: "orders",
    label: "Orders",
    items: [
      { title: "All orders", href: ROUTES.orders, icon: ShoppingBag },
      { title: "Create order", href: ROUTES.orderNew, icon: SquarePlus },
      { title: "Invoices", href: ROUTES.invoices, icon: FileText },
    ],
  },
  {
    id: "business",
    items: [
      { title: "Customers", href: ROUTES.customers, icon: Users },
      { title: "Customer emails", href: ROUTES.emails, icon: Mail },
      { title: "Home page banners", href: ROUTES.homeBanners, icon: GalleryHorizontalEnd },
      { title: "Settings", href: ROUTES.settings, icon: Settings },
    ],
  },
];

export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

function normalizePath(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? "";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * The navigation href for a pathname: the longest item href that equals the path or is a parent
 * segment of it (/admin/products/123 → "All products", /admin/products/new → "Add product").
 */
export function findActiveNavHref(pathname: string, items: readonly NavItem[] = NAV_ITEMS): string | null {
  const path = normalizePath(pathname);
  let best: string | null = null;
  for (const item of items) {
    const matches = path === item.href || path.startsWith(`${item.href}/`);
    if (matches && (best === null || item.href.length > best.length)) best = item.href;
  }
  return best;
}

/** Breadcrumb labels for known admin paths. */
const PATH_LABELS: Record<string, string> = {
  [ROUTES.dashboard]: "Dashboard",
  [ROUTES.products]: "Products",
  [ROUTES.productNew]: "Add product",
  [ROUTES.categories]: "Categories",
  [ROUTES.inventory]: "Inventory",
  [ROUTES.inventoryAdjustments]: "Stock adjustments",
  [ROUTES.inventoryMovements]: "Movement history",
  [ROUTES.orders]: "Orders",
  [ROUTES.orderNew]: "Create order",
  [ROUTES.invoices]: "Invoices",
  [ROUTES.customers]: "Customers",
  [ROUTES.emails]: "Customer emails",
  [ROUTES.homeBanners]: "Home page banners",
  [ROUTES.settings]: "Settings",
};

const SEGMENT_LABELS: Record<string, string> = { new: "New", edit: "Edit" };

const ID_LIKE = /\d|^[0-9a-f]{8}-/i;

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function segmentLabel(segment: string): string {
  const known = SEGMENT_LABELS[segment];
  if (known) return known;
  if (ID_LIKE.test(segment)) return "Details";
  const words = safeDecode(segment).replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Details";
}

/**
 * Default header breadcrumbs for an admin URL (pages can override them, see `PageHeader`):
 * /admin/products/new → Products › Add product; /admin/orders/<id> → Orders › Details.
 * The last crumb is the current page (no link).
 */
export function deriveBreadcrumbs(pathname: string): BreadcrumbEntry[] {
  const segments = normalizePath(pathname).split("/").filter(Boolean);
  if (segments[0] !== "admin" || segments.length < 2) return [];
  const crumbs: BreadcrumbEntry[] = [];
  let path = "";
  segments.forEach((segment, index) => {
    path += `/${segment}`;
    if (index === 0) return;
    crumbs.push({ label: PATH_LABELS[path] ?? segmentLabel(segment), href: path });
  });
  const last = crumbs[crumbs.length - 1];
  if (last) crumbs[crumbs.length - 1] = { label: last.label };
  return crumbs;
}
