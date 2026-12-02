import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { twoFactorDisableSchema } from "@/modules/auth/auth.schemas";
import { disableTwoFactor, TWO_FACTOR_ROUTE_RATE_LIMIT } from "@/modules/auth/two-factor.service";

/** Turns two-step sign-in off (password and an app or recovery code); other devices are signed out. */
export const POST = apiHandler(
  { body: twoFactorDisableSchema, rateLimit: TWO_FACTOR_ROUTE_RATE_LIMIT },
  async ({ admin, body, ctx }) => {
    await disableTwoFactor(admin!.id, admin!.sessionId, body, ctx);
    return ok({ ok: true });
  },
);
