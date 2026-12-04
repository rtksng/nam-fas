import type * as React from "react";

import { SettingsProvider, type BusinessSettings } from "@/components/providers/settings-provider";
import { Separator } from "@/components/ui/separator";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import type { AdminPrincipal } from "@/lib/auth/current-admin";

import { AppBreadcrumbs } from "./app-breadcrumbs";
import { AppSidebar } from "./app-sidebar";
import { BreadcrumbsProvider } from "./breadcrumbs-provider";
import { UserMenu } from "./user-menu";

/** Cookie written by the shadcn sidebar (must match SIDEBAR_COOKIE_NAME in components/ui/sidebar.tsx). */
export const SIDEBAR_STATE_COOKIE = "sidebar_state";

export interface AdminShellProps {
  admin: AdminPrincipal;
  settings: BusinessSettings;
  /** Desktop sidebar expanded (from the sidebar cookie); default true. */
  defaultSidebarOpen?: boolean;
  signOutAction: (formData: FormData) => void | Promise<void>;
  children: React.ReactNode;
}

/**
 * Authenticated admin frame: settings context, collapsible sidebar, sticky header (sidebar toggle,
 * breadcrumbs, account menu) and the main content column.
 */
export function AdminShell({ admin, settings, defaultSidebarOpen = true, signOutAction, children }: AdminShellProps) {
  return (
    <SettingsProvider initialSettings={settings}>
      <BreadcrumbsProvider>
        <SidebarProvider defaultOpen={defaultSidebarOpen}>
          <a
            href="#main-content"
            className="sr-only rounded-md bg-background px-3 py-2 text-sm font-medium shadow-md ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
          >
            Skip to main content
          </a>
          <AppSidebar />
          <div
            data-slot="sidebar-inset"
            className="relative flex min-h-svh w-full min-w-0 flex-1 flex-col bg-background md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:min-h-[calc(100svh-1rem)] md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:ring-1 md:peer-data-[variant=inset]:ring-foreground/5 md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2"
          >
            <header className="sticky top-0 z-20 flex min-h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-3 py-2 backdrop-blur-sm md:rounded-t-xl md:px-4">
              <SidebarTrigger className="-ml-1 size-8" />
              <Separator orientation="vertical" className="mx-1 data-vertical:h-5 data-vertical:self-center" />
              <AppBreadcrumbs />
              {/* Never squeezed by a long breadcrumb (the breadcrumb wraps instead). */}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <UserMenu name={admin.name} email={admin.email} signOutAction={signOutAction} />
              </div>
            </header>
            <main id="main-content" tabIndex={-1} className="flex flex-1 flex-col outline-none">
              <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 md:px-6 lg:px-8">
                {children}
              </div>
            </main>
          </div>
        </SidebarProvider>
      </BreadcrumbsProvider>
    </SettingsProvider>
  );
}
