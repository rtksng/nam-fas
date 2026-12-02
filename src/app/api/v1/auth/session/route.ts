import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { getAdminProfile } from "@/modules/auth/auth.service";

export const GET = apiHandler({}, async ({ admin }) => {
  const profile = await getAdminProfile(admin!.id);
  return ok(profile);
});
