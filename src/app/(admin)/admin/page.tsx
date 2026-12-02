import { redirect } from "next/navigation";

import { ROUTES } from "@/config/constants";

/** `/admin` itself has no page: send the admin to the dashboard. */
export default function AdminIndexPage(): never {
  redirect(ROUTES.dashboard);
}
