import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { dateRangeQuerySchema } from "@/lib/validation/common";
import { getDashboard } from "@/modules/dashboard/dashboard.service";

/** GET /api/v1/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD — business metrics for a period (default: last 30 days). */
export const GET = apiHandler({ query: dateRangeQuerySchema }, async ({ query }) => ok(await getDashboard(query)));
