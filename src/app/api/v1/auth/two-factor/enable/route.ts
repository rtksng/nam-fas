import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { twoFactorEnableSchema } from "@/modules/auth/auth.schemas";
import { enableTwoFactor, TWO_FACTOR_ROUTE_RATE_LIMIT } from "@/modules/auth/two-factor.service";

/** Set-up, step 2 (first app code): turns two-step sign-in on and returns the recovery codes, once. */
export const POST = apiHandler(
  { body: twoFactorEnableSchema, rateLimit: TWO_FACTOR_ROUTE_RATE_LIMIT },
  async ({ admin, body, ctx }) => ok(await enableTwoFactor(admin!.id, admin!.sessionId, body, ctx)),
);
