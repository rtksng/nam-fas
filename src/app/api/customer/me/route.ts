import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { updateMyProfileSchema } from "@/modules/customer-accounts/customer-accounts.schemas";
import { getMyProfile, updateMyProfile } from "@/modules/customer-accounts/customer-accounts.service";

/** The signed-in customer's name, email and contact phone. */
export const GET = apiHandler({ auth: "customer" }, async ({ customer }) => ok(await getMyProfile(customer!)));

/**
 * Saves the name and contact phone (both the first time: that completes the profile). The email changes
 * through `/api/customer/auth/email-otp/request-email-change` (a code to the new address).
 */
export const PATCH = apiHandler(
  {
    auth: "customer",
    body: updateMyProfileSchema,
    rateLimit: { limit: 20, windowSeconds: 60, store: "db", bucket: "customer-profile" },
  },
  async ({ customer, body, ctx }) => ok(await updateMyProfile(customer!, body, ctx)),
);
