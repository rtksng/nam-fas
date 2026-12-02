import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { twoFactorSetupSchema } from "@/modules/auth/auth.schemas";
import { startTwoFactorSetup, TWO_FACTOR_ROUTE_RATE_LIMIT } from "@/modules/auth/two-factor.service";

/** Set-up, step 1 (password): a new secret for the authenticator app, as a QR code address and a key. */
export const POST = apiHandler(
  { body: twoFactorSetupSchema, rateLimit: TWO_FACTOR_ROUTE_RATE_LIMIT },
  async ({ admin, body, ctx }) => ok(await startTwoFactorSetup(admin!.id, body, ctx)),
);
