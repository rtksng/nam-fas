import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";

import { auth } from "./index";

export interface AdminPrincipal {
  id: string;
  name: string;
  email: string;
  /** This browser's admin_sessions row (to sign out the *other* devices). Always set for real sessions. */
  sessionId?: string;
}

/**
 * The authenticated admin for this request, or null. `auth()` runs the jwt callback, which
 * re-validates the server-side session row and session version against the database.
 */
export const getCurrentAdmin = cache(async (): Promise<AdminPrincipal | null> => {
  const session = await auth();
  const user = session?.user;
  if (!session || !user?.id) return null;
  return { id: user.id, name: user.name ?? "", email: user.email ?? "", sessionId: session.sessionId };
});

/** For server components/layouts: redirects to the login page when not authenticated. */
export async function requireAdminPage(callbackPath?: string): Promise<AdminPrincipal> {
  const admin = await getCurrentAdmin();
  if (!admin) {
    const target =
      callbackPath && callbackPath.startsWith("/admin") ? `?callbackUrl=${encodeURIComponent(callbackPath)}` : "";
    redirect(`/login${target}`);
  }
  return admin;
}
