import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { getTwoFactorStatus } from "@/modules/auth/two-factor.service";

/** Whether two-step sign-in is on, and how many recovery codes are left. */
export const GET = apiHandler({}, async ({ admin }) => ok(await getTwoFactorStatus(admin!.id)));
