"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { BrandMark } from "@/components/shared/brand-mark";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { ROUTES } from "@/config/constants";

import { findActiveNavHref, NAV_GROUPS } from "./nav-config";

const ITEM_CLASS =
  "h-9 gap-2.5 text-sidebar-foreground/85 [&>svg]:text-muted-foreground data-active:bg-primary/10 data-active:font-medium data-active:text-primary data-active:[&>svg]:text-primary hover:[&>svg]:text-sidebar-accent-foreground";

/** Collapsible admin navigation (icon rail on desktop, sheet on mobile). */
export function AppSidebar() {
  const pathname = usePathname();
  const { shopName, logoUrl } = useBusinessSettings();
  const { isMobile, setOpenMobile } = useSidebar();
  const idPrefix = React.useId();
  const activeHref = findActiveNavHref(pathname);

  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader className="pb-1">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip={shopName} className="hover:bg-sidebar-accent/70">
              <Link href={ROUTES.dashboard} onClick={closeOnMobile}>
                <BrandMark shopName={shopName} logoUrl={logoUrl} />
                <span className="grid min-w-0 flex-1 text-left leading-tight">
                  <span className="truncate font-semibold text-foreground">{shopName}</span>
                  <span className="truncate text-xs text-muted-foreground">Shop admin</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <nav aria-label="Main navigation" className="flex flex-col">
          {NAV_GROUPS.map((group) => {
            const labelId = `${idPrefix}-${group.id}`;
            return (
              <SidebarGroup key={group.id} className="py-1">
                {group.label ? (
                  <SidebarGroupLabel id={labelId} className="text-xs font-semibold text-muted-foreground">
                    {group.label}
                  </SidebarGroupLabel>
                ) : null}
                <SidebarGroupContent>
                  <SidebarMenu aria-labelledby={group.label ? labelId : undefined} className="gap-0.5">
                    {group.items.map((item) => {
                      const isActive = item.href === activeHref;
                      const Icon = item.icon;
                      return (
                        <SidebarMenuItem key={item.href}>
                          <SidebarMenuButton asChild isActive={isActive} tooltip={item.title} className={ITEM_CLASS}>
                            <Link href={item.href} aria-current={isActive ? "page" : undefined} onClick={closeOnMobile}>
                              <Icon />
                              <span>{item.title}</span>
                            </Link>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            );
          })}
        </nav>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}
