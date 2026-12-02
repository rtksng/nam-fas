import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { getInventorySummary } from "@/modules/inventory/inventory.service";

/** Stock totals, low/out-of-stock counts and valuation. */
export const GET = apiHandler({}, async () => ok(await getInventorySummary()));
