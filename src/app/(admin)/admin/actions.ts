"use server";

import { signOut } from "@/lib/auth";

/**
 * Signs the administrator out: Auth.js clears the session cookie and its signOut event revokes the
 * server-side session row; then the browser is redirected to the login page.
 */
export async function logoutAction(): Promise<void> {
  await signOut({ redirectTo: "/login" });
}
