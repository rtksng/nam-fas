import { notFound } from "next/navigation";

import { requireAdminPage } from "@/lib/auth/current-admin";

/**
 * Unknown /admin/* URLs: render the admin not-found page inside the shell (Next.js would otherwise use
 * the root not-found page). Real routes always take precedence over this catch-all.
 */
export default async function AdminMissingPage(): Promise<never> {
  await requireAdminPage();
  notFound();
}
