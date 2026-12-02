import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { changePasswordSchema } from "@/modules/auth/auth.schemas";
import { changePassword } from "@/modules/auth/auth.service";

/** Changes the password and revokes every session (the client must sign in again). */
export const POST = apiHandler(
  { body: changePasswordSchema, rateLimit: { limit: 10, windowSeconds: 900, store: "db", bucket: "change-password" } },
  async ({ admin, body, ctx }) => {
    await changePassword(admin!.id, body, ctx);
    return ok({ ok: true, reauthenticate: true });
  },
);
