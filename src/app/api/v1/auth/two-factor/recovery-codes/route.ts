import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { recoveryCodesRegenerateSchema } from "@/modules/auth/auth.schemas";
import { regenerateRecoveryCodes, TWO_FACTOR_ROUTE_RATE_LIMIT } from "@/modules/auth/two-factor.service";

/** New recovery codes (after an app or recovery code), returned once; the old ones stop working. */
export const POST = apiHandler(
  { body: recoveryCodesRegenerateSchema, rateLimit: TWO_FACTOR_ROUTE_RATE_LIMIT },
  async ({ admin, body, ctx }) => ok(await regenerateRecoveryCodes(admin!.id, body, ctx)),
);
