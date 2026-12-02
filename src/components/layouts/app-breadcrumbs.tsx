"use client";

import { usePathname } from "next/navigation";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";

import { useBreadcrumbOverride } from "./breadcrumbs-provider";
import { deriveBreadcrumbs } from "./nav-config";

/** Header breadcrumbs: the current page's override, or a trail derived from the URL. */
export function AppBreadcrumbs() {
  const pathname = usePathname();
  const override = useBreadcrumbOverride();
  return <Breadcrumbs items={override ?? deriveBreadcrumbs(pathname)} />;
}
