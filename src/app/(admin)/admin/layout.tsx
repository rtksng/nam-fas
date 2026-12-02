import { cookies } from "next/headers";

import { AdminShell, SIDEBAR_STATE_COOKIE } from "@/components/layouts/admin-shell";
import { requireAdminPage } from "@/lib/auth/current-admin";
import { getSettings } from "@/modules/settings/settings.service";

import { logoutAction } from "./actions";

/**
 * Authenticated admin frame. The session is verified against the database (revoked/expired sessions
 * are sent to the login page); pages still call `requireAdminPage()` themselves.
 */
export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const admin = await requireAdminPage();
  const [settings, cookieStore] = await Promise.all([getSettings(), cookies()]);
  const sidebarOpen = cookieStore.get(SIDEBAR_STATE_COOKIE)?.value !== "false";

  return (
    <AdminShell admin={admin} settings={settings} defaultSidebarOpen={sidebarOpen} signOutAction={logoutAction}>
      {children}
    </AdminShell>
  );
}
